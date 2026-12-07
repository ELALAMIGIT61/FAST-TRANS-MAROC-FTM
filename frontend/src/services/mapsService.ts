// /frontend/src/services/mapsService.ts
// FTM, étape « Cartes et adresses » — « Écrans du client : carte et adresses » (03/12/2026).
//
// Recherche d'adresse côté client :
//   - le choix « qui cherche » vient du serveur, selon la ville (address_lookup_mode_for_city) :
//       0 = téléphone seulement (gratuit), 1 = téléphone d'abord, puis Google, 2 = Google seulement ;
//   - le téléphone : service d'adresses d'Android (gratuit, sans notre clé) ;
//   - Google : uniquement par la fonction serveur maps-proxy (carnet, limites, comptage) ;
//   - les refus du serveur (freiné, bloqué, plafond, Google indisponible) sont traduits pour
//     l'écran ; la mission reste toujours possible (épingle placée à la main).
// Les trois réglages de la carte viennent de client_map_settings (migration 088).
// Carte de confirmation v5 (04/12/2026) : quartier et rue par le téléphone pendant le
// déplacement de l'épingle (gratuit) ; adresse courte du point à partir de l'adresse
// complète renvoyée par Google (formatted_address).

import * as Location from 'expo-location';
import { supabase } from '../lib/supabaseClient';
import { findCity, distanceKm } from '../constants/moroccoCities';

export type GeoPoint = { lat: number; lng: number };
export type LookupMode = 0 | 1 | 2;

// Un résultat à plus de 50 km du centre de la ville choisie est écarté :
// une autre rue du même nom, ailleurs (même règle que geocodingService).
const MAX_KM_FROM_CITY = 50;
const PROXY_TIMEOUT_MS = 10000;
const PHONE_TIMEOUT_MS = 6000;

export type MapSettings = {
  pinMoveRequeryM: number;
  pinRequeryMax: number;
  minPickupDropoffM: number;
};
export const DEFAULT_MAP_SETTINGS: MapSettings = { pinMoveRequeryM: 500, pinRequeryMax: 1, minPickupDropoffM: 200 };

// Refus traduits pour l'écran
export type MapNotice =
  | { kind: 'learned' }
  | { kind: 'secours' }
  | { kind: 'throttled'; until: Date | null }
  | { kind: 'blocked'; until: Date | null };

export type AddressResult = {
  point: GeoPoint | null;
  district: string | null;
  // adresse complète donnée par Google pour ce point (null si le téléphone a répondu)
  formatted: string | null;
  source: 'phone' | 'google' | 'cache' | null;
  notice: MapNotice | null;
};

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Réglages de la carte (migration 088) ; valeurs de départ si le serveur ne répond pas. */
export async function getMapSettings(): Promise<MapSettings> {
  try {
    const { data, error } = await supabase.rpc('client_map_settings');
    if (error || !data) return DEFAULT_MAP_SETTINGS;
    const d = data as Record<string, unknown>;
    return {
      pinMoveRequeryM: num(d.pin_move_requery_m, DEFAULT_MAP_SETTINGS.pinMoveRequeryM),
      pinRequeryMax: num(d.pin_requery_max_per_address, DEFAULT_MAP_SETTINGS.pinRequeryMax),
      minPickupDropoffM: num(d.pickup_dropoff_min_distance_m, DEFAULT_MAP_SETTINGS.minPickupDropoffM),
    };
  } catch {
    return DEFAULT_MAP_SETTINGS;
  }
}

/** Qui cherche l'adresse pour cette ville (réglage de l'administrateur). Par défaut : Google seulement. */
export async function lookupModeForCity(city: string): Promise<LookupMode> {
  try {
    const { data, error } = await supabase.rpc('address_lookup_mode_for_city', { p_city: city });
    const m = Number(data);
    if (!error && (m === 0 || m === 1 || m === 2)) return m;
  } catch {
    // secours ci-dessous
  }
  return 2;
}

/** Distance en mètres entre deux points. */
export function distanceM(a: GeoPoint, b: GeoPoint): number {
  return distanceKm(a, b) * 1000;
}

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

// ---------- Téléphone (gratuit)

// Une seule demande d'autorisation à la fois : des demandes simultanées (ouverture de la
// carte et premier arrêt) étaient refusées par Android sans afficher la fenêtre (essai du
// 04/12/2026 avec le réglage « Toujours demander »). Les appels suivants attendent la réponse.
let permissionAsk: Promise<boolean> | null = null;

async function askPermission(): Promise<boolean> {
  try {
    const current = await Location.getForegroundPermissionsAsync();
    if (current.granted) return true;
    // Pas de raccourci sur « canAskAgain » : avec le réglage Android « Toujours demander »,
    // il peut valoir false alors que la fenêtre peut s'afficher (essai du 04/12/2026).
    // Si le refus est définitif, Android répond aussitôt sans fenêtre.
    const res = await Location.requestForegroundPermissionsAsync();
    return res.granted;
  } catch {
    return false;
  }
}

async function phonePermission(): Promise<boolean> {
  if (!permissionAsk) {
    permissionAsk = askPermission().finally(() => {
      permissionAsk = null;
    });
  }
  return permissionAsk;
}

/**
 * Demande l'autorisation de position avant l'ouverture de la carte (au toucher de
 * « Confirmer le point »). Un refus n'empêche rien : la carte s'ouvre sans nom de quartier.
 */
export async function ensureLocationPermission(): Promise<boolean> {
  return phonePermission();
}

async function phoneFindAddress(address: string, city: string): Promise<GeoPoint | null> {
  if (!(await phonePermission())) return null;
  const center = findCity(city);
  const query = `${address}, ${city}, Maroc`;
  const lookup = (async () => {
    try {
      const results = await Location.geocodeAsync(query);
      for (const r of results ?? []) {
        const point = { lat: r.latitude, lng: r.longitude };
        if (!center || distanceKm(center, point) <= MAX_KM_FROM_CITY) return point;
      }
    } catch (err: unknown) {
      console.log('[FTM-DEBUG] Maps - Phone geocode error', { err: err instanceof Error ? err.message : String(err) });
    }
    return null;
  })();
  return withTimeout(lookup, PHONE_TIMEOUT_MS, null);
}

export type PhonePlace = { district: string | null; street: string | null };
const NO_PLACE: PhonePlace = { district: null, street: null };

/** Quartier et rue d'un point, par le téléphone (gratuit, aucun appel à Google). */
export async function phonePlaceAt(point: GeoPoint): Promise<PhonePlace> {
  if (!(await phonePermission())) return NO_PLACE;
  const lookup = (async (): Promise<PhonePlace> => {
    try {
      const results = await Location.reverseGeocodeAsync({ latitude: point.lat, longitude: point.lng });
      const r = results?.[0];
      if (!r) return NO_PLACE;
      const district = r.district?.trim() || null;
      const road = r.street?.trim() || null;
      const nb = r.streetNumber?.trim() || '';
      const street = road ? (nb ? `${nb} ${road}` : road) : null;
      return { district, street };
    } catch {
      return NO_PLACE;
    }
  })();
  return withTimeout(lookup, PHONE_TIMEOUT_MS, NO_PLACE);
}

async function phoneDistrictAt(point: GeoPoint): Promise<string | null> {
  return (await phonePlaceAt(point)).district;
}

// ---------- Adresse courte du point (cadre vert et remplacement de l'adresse écrite)

const fold = (v: string) =>
  v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();
const COUNTRY = new Set(['maroc', 'morocco', 'المغرب']);
const PLUS_CODE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\s*/i;
const NO_NAME = /^(route sans nom|rue sans nom|unnamed road)$/i;
const ADMIN = /^(prefecture|province|region|wilaya|commune)\b/;

/**
 * « 8 Bd Mohammed Zerktouni, Casablanca 20250, Maroc » + « Maârif » → « 8 Bd Mohammed Zerktouni, Maârif ».
 * Retire le pays, le code postal, la ville et les codes plus ; ajoute le quartier s'il manque.
 * Sans rue utilisable, renvoie null.
 */
export function shortAddress(formatted: string | null | undefined, city: string, district: string | null): string | null {
  if (!formatted) return null;
  const cityF = fold(city);
  const parts: string[] = [];
  for (const raw of formatted.split(',')) {
    const part = raw.trim().replace(PLUS_CODE, '').replace(/\b\d{5}\b/g, '').replace(/\s{2,}/g, ' ').trim();
    if (!part || NO_NAME.test(part)) continue;
    const f = fold(part);
    if (!f || COUNTRY.has(f) || f === cityF) continue;
    // « Casablanca-Settat », « Préfecture de Casablanca »… : partie administrative
    if ((cityF && f.startsWith(cityF + ' ')) || ADMIN.test(f)) continue;
    parts.push(part);
  }
  if (parts.length === 0) return null;
  const d = district ? fold(district) : '';
  // pas de rue : seulement le quartier
  if (d && fold(parts[0]) === d) return null;
  const at = d ? parts.findIndex((x) => fold(x) === d) : -1;
  if (at > 0 && at <= 2) return parts.slice(0, at + 1).join(', ');
  if (district) return `${parts[0]}, ${district}`;
  return parts.slice(0, 2).join(', ');
}

function recordPhoneLookup(): void {
  // simple compteur du jour, sans nom de compte (« Économies » du tableau de l'administrateur)
  supabase.rpc('record_phone_address_lookup').then(({ error }) => {
    if (error) console.log('[FTM-DEBUG] Maps - Phone lookup count error', { error: error.message });
  });
}

// ---------- Google, par maps-proxy

type ProxyAnswer = { ok: boolean; reason?: string; until?: string; source?: string; [k: string]: unknown };

async function callProxy(body: Record<string, unknown>): Promise<ProxyAnswer> {
  const call = (async (): Promise<ProxyAnswer> => {
    try {
      const { data, error } = await supabase.functions.invoke('maps-proxy', { body });
      if (error || !data) return { ok: false, reason: 'google_indisponible' };
      return data as ProxyAnswer;
    } catch {
      return { ok: false, reason: 'google_indisponible' };
    }
  })();
  return withTimeout(call, PROXY_TIMEOUT_MS, { ok: false, reason: 'google_indisponible' });
}

const parseUntil = (v: unknown): Date | null => {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Refus du serveur traduit pour l'écran (null si la réponse est bonne). */
export function noticeFromRefusal(answer: ProxyAnswer): MapNotice | null {
  if (answer.ok) return null;
  if (answer.reason === 'limite_horaire') return { kind: 'throttled', until: parseUntil(answer.until) };
  if (answer.reason === 'compte_bloque') return { kind: 'blocked', until: parseUntil(answer.until) };
  // introuvable, plafond du jour, Google indisponible… : message neutre du secours
  return { kind: 'secours' };
}

// ---------- Recherches utilisées par l'écran

/** Cherche le point d'une adresse tapée, selon le choix réglé pour la ville. */
export async function findAddress(address: string, city: string): Promise<AddressResult> {
  const mode = await lookupModeForCity(city);
  if (mode === 0 || mode === 1) {
    const point = await phoneFindAddress(address, city);
    if (point) {
      recordPhoneLookup();
      const district = await phoneDistrictAt(point);
      console.log('[FTM-DEBUG] Maps - Address found by phone', { city, mode });
      return { point, district, formatted: null, source: 'phone', notice: null };
    }
    if (mode === 0) return { point: null, district: null, formatted: null, source: null, notice: { kind: 'secours' } };
  }
  const answer = await callProxy({ action: 'geocode_address', address, city });
  const notice = noticeFromRefusal(answer);
  if (notice) {
    console.log('[FTM-DEBUG] Maps - Address not found by Google', { city, reason: answer.reason });
    return { point: null, district: null, formatted: null, source: null, notice };
  }
  const lat = answer.lat;
  const lng = answer.lng;
  const center = findCity(city);
  if (typeof lat !== 'number' || typeof lng !== 'number' ||
      (center && distanceKm(center, { lat, lng }) > MAX_KM_FROM_CITY)) {
    return { point: null, district: null, formatted: null, source: null, notice: { kind: 'secours' } };
  }
  console.log('[FTM-DEBUG] Maps - Address found by Google', { city, source: answer.source });
  return {
    point: { lat, lng },
    district: typeof answer.district === 'string' ? answer.district : null,
    formatted: typeof answer.formatted_address === 'string' ? answer.formatted_address : null,
    source: answer.source === 'cache' ? 'cache' : 'google',
    notice: null,
  };
}

/** Quartier d'un point (après déplacement de l'épingle), selon le choix réglé pour la ville. */
export type DistrictResult = { district: string | null; formatted: string | null; notice: MapNotice | null };

export async function findDistrict(point: GeoPoint, city: string): Promise<DistrictResult> {
  const mode = await lookupModeForCity(city);
  if (mode === 0 || mode === 1) {
    const district = await phoneDistrictAt(point);
    if (district) {
      recordPhoneLookup();
      return { district, formatted: null, notice: null };
    }
    if (mode === 0) return { district: null, formatted: null, notice: null };
  }
  const answer = await callProxy({ action: 'geocode_location', lat: point.lat, lng: point.lng });
  if (!answer.ok) {
    const notice = noticeFromRefusal(answer);
    // le secours neutre n'est pas montré pour un simple quartier introuvable
    return { district: null, formatted: null, notice: notice && notice.kind !== 'secours' ? notice : null };
  }
  return {
    district: typeof answer.district === 'string' ? answer.district : null,
    formatted: typeof answer.formatted_address === 'string' ? answer.formatted_address : null,
    notice: null,
  };
}

/** État de la carte de confirmation au toucher de « Confirmer ce point » (maquette v5). */
export type ConfirmState = {
  center: GeoPoint;
  city: string;
  // point où le quartier et l'adresse de Google ont été établis, et leurs valeurs
  searchedAt: GeoPoint;
  district: string | null;
  formatted: string | null;
  used: number;
  max: number;
  moveM: number;
  // dernière réponse du téléphone pendant le déplacement
  phoneAt: GeoPoint | null;
  phonePlace: PhonePlace;
};
export type ConfirmedPlace = { district: string | null; formatted: string | null; used: number; addressShort: string | null };

export const PHONE_STEP_M = 50;

/**
 * Quartier enregistré et adresse courte du point confirmé :
 *   - au-delà de « moveM » mètres, nouvelle recherche selon le réglage de la ville
 *     (si le nombre maxi n'est pas atteint ; sinon ni quartier ni adresse de Google) ;
 *   - sans quartier ou sans adresse de Google, ceux du téléphone (décision du 04/12/2026).
 */
export async function placeForConfirmedPin(st: ConfirmState): Promise<ConfirmedPlace> {
  let district = st.district;
  let formatted = st.formatted;
  let used = st.used;
  if (distanceM(st.center, st.searchedAt) > st.moveM) {
    if (used < st.max) {
      const res = await findDistrict(st.center, st.city);
      used += 1;
      district = res.district;
      formatted = res.formatted;
    } else {
      district = null;
      formatted = null;
    }
  }
  let phone = st.phonePlace;
  if (!district || !formatted) {
    if (!st.phoneAt || distanceM(st.center, st.phoneAt) >= PHONE_STEP_M) phone = await phonePlaceAt(st.center);
    if (!district) district = phone.district;
  }
  const addressShort =
    shortAddress(formatted, st.city, district) ??
    (phone.street ? (district ? `${phone.street}, ${district}` : phone.street) : null);
  return { district, formatted, used, addressShort };
}

/**
 * Distance par la route entre les deux points confirmés. Le résultat est rangé par le
 * serveur dans le carnet ; à la création de la mission, le serveur le reprend (migration 086).
 * Ne bloque jamais la création : sans réponse, la distance est à vol d'oiseau.
 */
export async function prepareRoadDistance(from: GeoPoint, to: GeoPoint): Promise<void> {
  const answer = await callProxy({ action: 'route', from, to });
  console.log('[FTM-DEBUG] Maps - Road distance', { ok: answer.ok, source: answer.source, reason: answer.reason });
}

/** Position actuelle du téléphone (bouton « ◎ » et « Ma position actuelle »), gratuite. */
export async function currentPosition(): Promise<GeoPoint | null> {
  if (!(await phonePermission())) return null;
  try {
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { lat: pos.coords.latitude, lng: pos.coords.longitude };
  } catch {
    return null;
  }
}

/** « 15:00 » ou « 04/12 à 14:20 », à l'heure du téléphone. */
export function formatUntil(d: Date | null, withDate: boolean): string {
  if (!d) return withDate ? 'demain' : 'la fin de l\'heure';
  const p = (n: number) => String(n).padStart(2, '0');
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return withDate ? `${p(d.getDate())}/${p(d.getMonth() + 1)} à ${time}` : time;
}
