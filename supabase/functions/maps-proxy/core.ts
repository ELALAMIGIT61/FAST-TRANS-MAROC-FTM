// /supabase/functions/maps-proxy/core.ts
// FTM, etape « Cartes et adresses » (fiche de travail version 2 du 02/12/2026).
//
// Logique de la fonction serveur maps-proxy, seul intermediaire entre BiniBinak
// et Google pour les adresses et les trajets. Elle seule detient la cle
// « BiniBinak serveur » (GOOGLE_MAPS_SERVER_KEY, rangee dans GitHub Secrets).
//
// A chaque demande, dans cet ordre :
//   1. utilisateur connecte, compte actif ;
//   2. carnet des reponses (30 jours au plus) : une reponse identique est reprise
//      sans appel a Google ni comptage dans les limites ;
//   3. limites (blocage, 30 appels par compte et par heure, plafond du jour) :
//      fonction SQL maps_reserve_google_call (migration 086), qui compte l'appel ;
//   4. appel a Google (service d'adresses v4, service de trajets de base, sans
//      trafic en temps reel : categorie Essentials) ;
//   5. reponse rangee dans le carnet ;
//   6. reponse reduite renvoyee a l'application (point, adresse, quartier, ville,
//      distance). En cas d'echec : { ok: false, reason }, et l'application passe
//      au fonctionnement de secours (epingle placee a la main, vol d'oiseau).
//
// Ce fichier ne depend ni de Supabase ni du reseau : tout passe par `deps`,
// ce qui permet de le tester avec un faux Google et une fausse base.

export type Service = 'geocode_address' | 'geocode_location' | 'routes';

export type Deps = {
  googleKey: string | undefined;
  // utilisateur connecte d'apres le jeton de l'application (null si absent ou invalide)
  getUser: (authHeader: string) => Promise<{ id: string } | null>;
  // profil de l'utilisateur
  getProfile: (userId: string) => Promise<{ id: string; is_active: boolean | null } | null>;
  cacheGet: (key: string, service: Service) => Promise<Record<string, unknown> | null>;
  cachePut: (key: string, service: Service, payload: Record<string, unknown>) => Promise<void>;
  recordCacheHit: (profileId: string, service: Service) => Promise<void>;
  reserve: (profileId: string, service: Service) => Promise<{ allowed: boolean; reason?: string; until?: string }>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  log?: (msg: string) => void;
};

export type Result = { status: number; body: Record<string, unknown> };

const GOOGLE_TIMEOUT_MS = 8000;
const MAX_ADDRESS_LENGTH = 300;
const MAX_CITY_LENGTH = 80;

const ok = (body: Record<string, unknown>): Result => ({ status: 200, body: { ok: true, ...body } });
// Les refus « normaux » (limite, Google indisponible) repondent 200 avec ok:false :
// l'application choisit alors le fonctionnement de secours.
const refuse = (reason: string, extra: Record<string, unknown> = {}): Result =>
  ({ status: 200, body: { ok: false, reason, ...extra } });
const error = (status: number, reason: string): Result => ({ status, body: { ok: false, reason } });

const isLat = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -90 && v <= 90;
const isLng = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -180 && v <= 180;

// Texte ramene a une forme stable pour le carnet (casse, accents, espaces)
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Cle du carnet pour un trajet : meme format que le declencheur
// set_mission_road_distance (migration 086), 5 decimales.
export function routeKey(from: { lat: number; lng: number }, to: { lat: number; lng: number }): string {
  return `routes:${from.lat.toFixed(5)},${from.lng.toFixed(5)};${to.lat.toFixed(5)},${to.lng.toFixed(5)}`;
}

async function callGoogle(deps: Deps, url: string, init: RequestInit): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GOOGLE_TIMEOUT_MS);
  try {
    const res = await deps.fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      deps.log?.(`[maps-proxy] Google a repondu ${res.status}`);
      return null;
    }
    return (await res.json()) as Record<string, unknown>;
  } catch (e) {
    deps.log?.(`[maps-proxy] Google injoignable : ${(e as Error).name}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type Component = { longText?: string; long_name?: string; types?: string[] };

function pickComponent(components: Component[] | undefined, types: string[]): string | null {
  if (!Array.isArray(components)) return null;
  for (const t of types) {
    const c = components.find((x) => Array.isArray(x.types) && x.types.includes(t));
    const text = c?.longText ?? c?.long_name;
    if (text) return text;
  }
  return null;
}

// Reponse de Google (v4) ramenee au strict necessaire pour l'application
export function reducePlace(data: Record<string, unknown> | null): Record<string, unknown> | null {
  const results = (data?.results as Record<string, unknown>[] | undefined) ?? [];
  const first = results[0];
  if (!first) return null;
  const loc = first.location as { latitude?: number; longitude?: number } | undefined;
  if (!loc || !isLat(loc.latitude) || !isLng(loc.longitude)) return null;
  const components = first.addressComponents as Component[] | undefined;
  return {
    lat: loc.latitude,
    lng: loc.longitude,
    formatted_address: typeof first.formattedAddress === 'string' ? first.formattedAddress : null,
    district: pickComponent(components, ['sublocality_level_1', 'sublocality', 'neighborhood']),
    city: pickComponent(components, ['locality', 'administrative_area_level_2']),
    place_id: typeof first.placeId === 'string' ? first.placeId : null,
  };
}

export async function handle(deps: Deps, authHeader: string, input: unknown): Promise<Result> {
  // 1. Utilisateur connecte, compte actif
  const user = await deps.getUser(authHeader);
  if (!user) return error(401, 'non_connecte');
  const profile = await deps.getProfile(user.id);
  if (!profile) return error(403, 'profil_introuvable');
  if (profile.is_active === false) return error(403, 'compte_suspendu');

  // Lecture et controle de la demande
  const req = (input ?? {}) as Record<string, unknown>;
  const action = req.action;
  let service: Service;
  let key: string;
  let url: string;
  let init: RequestInit;

  if (action === 'geocode_address') {
    const address = typeof req.address === 'string' ? req.address.trim() : '';
    const city = typeof req.city === 'string' ? req.city.trim() : '';
    if (!address || !city || address.length > MAX_ADDRESS_LENGTH || city.length > MAX_CITY_LENGTH) {
      return error(400, 'demande_invalide');
    }
    service = 'geocode_address';
    key = `geocode_address:${normalize(address)}|${normalize(city)}`;
    const query = `${address}, ${city}, Maroc`;
    url = 'https://geocode.googleapis.com/v4/geocode/address?' + new URLSearchParams({
      addressQuery: query, regionCode: 'MA', languageCode: 'fr',
    }).toString();
    init = { method: 'GET' };
  } else if (action === 'geocode_location') {
    if (!isLat(req.lat) || !isLng(req.lng)) return error(400, 'demande_invalide');
    service = 'geocode_location';
    // environ 11 m : deux points tres proches reprennent la meme reponse
    key = `geocode_location:${req.lat.toFixed(4)},${req.lng.toFixed(4)}`;
    url = `https://geocode.googleapis.com/v4/geocode/location/${req.lat},${req.lng}?` + new URLSearchParams({
      regionCode: 'MA', languageCode: 'fr',
    }).toString();
    init = { method: 'GET' };
  } else if (action === 'route') {
    const from = req.from as { lat?: unknown; lng?: unknown } | undefined;
    const to = req.to as { lat?: unknown; lng?: unknown } | undefined;
    if (!from || !to || !isLat(from.lat) || !isLng(from.lng) || !isLat(to.lat) || !isLng(to.lng)) {
      return error(400, 'demande_invalide');
    }
    service = 'routes';
    const a = { lat: from.lat, lng: from.lng };
    const b = { lat: to.lat, lng: to.lng };
    key = routeKey(a, b);
    url = 'https://routes.googleapis.com/directions/v2:computeRoutes';
    init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration' },
      body: JSON.stringify({
        // memes points que ceux du carnet (5 decimales), pour que le declencheur les retrouve
        origin: { location: { latLng: { latitude: Number(a.lat.toFixed(5)), longitude: Number(a.lng.toFixed(5)) } } },
        destination: { location: { latLng: { latitude: Number(b.lat.toFixed(5)), longitude: Number(b.lng.toFixed(5)) } } },
        travelMode: 'DRIVE',
        // sans trafic en temps reel : categorie Essentials
        routingPreference: 'TRAFFIC_UNAWARE',
      }),
    };
  } else {
    return error(400, 'action_inconnue');
  }

  // 2. Carnet des reponses
  const cached = await deps.cacheGet(key, service);
  if (cached) {
    await deps.recordCacheHit(profile.id, service);
    return ok({ source: 'cache', ...cached });
  }

  // Cle serveur absente : rien n'est compte, l'application passe au secours
  if (!deps.googleKey) return refuse('google_indisponible');

  // 3. Limites (l'appel autorise est compte tout de suite)
  const r = await deps.reserve(profile.id, service);
  if (!r.allowed) return refuse(r.reason ?? 'limite', r.until ? { until: r.until } : {});

  // 4. Appel a Google
  const headers = { ...(init.headers as Record<string, string> | undefined), 'X-Goog-Api-Key': deps.googleKey };
  const data = await callGoogle(deps, url, { ...init, headers });

  let payload: Record<string, unknown> | null = null;
  if (service === 'routes') {
    const route = ((data?.routes as Record<string, unknown>[] | undefined) ?? [])[0];
    const meters = route?.distanceMeters;
    if (typeof meters === 'number' && Number.isFinite(meters) && meters >= 0) {
      const dur = typeof route.duration === 'string' ? parseInt(route.duration, 10) : NaN;
      payload = { distance_m: meters, duration_s: Number.isFinite(dur) ? dur : null };
    }
  } else {
    payload = reducePlace(data);
  }
  if (!payload) return refuse(data ? 'introuvable' : 'google_indisponible');

  // 5. Carnet, puis 6. reponse
  await deps.cachePut(key, service, payload);
  return ok({ source: 'google', ...payload });
}
