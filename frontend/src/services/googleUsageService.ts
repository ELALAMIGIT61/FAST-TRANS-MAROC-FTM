// /frontend/src/services/googleUsageService.ts
// FTM, étape « Cartes et adresses » — « Écrans de l'administrateur : réglages et consommation Google ».
// Lectures réservées à l'administrateur (RLS de la migration 086) :
//   - totaux par jour et par service (sans nom de compte) ;
//   - blocages en cours (freiné = 'hour', bloqué = 'day') ;
//   - alertes du serveur non lues (notifications de type google_maps_alert) ;
//   - agglomérations et leur choix de recherche d'adresse.

import { supabase } from '../lib/supabaseClient';
import { getCurrentProfileId } from './pushNotificationService';

export type DailyTotal = {
  day: string; // AAAA-MM-JJ, heure du Maroc
  service: 'geocode_address' | 'geocode_location' | 'routes';
  google_calls: number;
  cache_hits: number;
  phone_lookups: number;
};

export type ActiveBlock = {
  id: string;
  profile_id: string;
  kind: 'hour' | 'day';
  starts_at: string;
  ends_at: string;
  full_name: string | null;
  role: string | null;
  phone_number: string | null;
};

export type LookupZone = { code: string; name: string; lookup_mode: number | null; sort_order: number };

/** Totaux des 40 derniers jours (assez pour le mois en cours et les 7 derniers jours). */
export async function getDailyTotals(): Promise<{ totals: DailyTotal[]; error?: string }> {
  const since = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from('google_maps_daily_totals')
    .select('day, service, google_calls, cache_hits, phone_lookups')
    .gte('day', since)
    .order('day', { ascending: false });
  if (error) return { totals: [], error: error.message };
  return { totals: (data ?? []) as DailyTotal[] };
}

/** Comptes freinés ou bloqués en ce moment (un seul blocage par compte : le plus fort). */
export async function getActiveBlocks(): Promise<{ blocks: ActiveBlock[]; error?: string }> {
  const { data, error } = await supabase
    .from('google_maps_blocks')
    .select('id, profile_id, kind, starts_at, ends_at, profiles!google_maps_blocks_profile_id_fkey ( full_name, role, phone_number )')
    .is('lifted_at', null)
    .gt('ends_at', new Date().toISOString())
    .order('ends_at', { ascending: false });
  if (error) return { blocks: [], error: error.message };
  const byProfile = new Map<string, ActiveBlock>();
  for (const row of (data ?? []) as Record<string, unknown>[]) {
    const p = (row.profiles ?? {}) as Record<string, unknown>;
    const b: ActiveBlock = {
      id: String(row.id),
      profile_id: String(row.profile_id),
      kind: row.kind === 'day' ? 'day' : 'hour',
      starts_at: String(row.starts_at),
      ends_at: String(row.ends_at),
      full_name: (p.full_name as string) ?? null,
      role: (p.role as string) ?? null,
      phone_number: (p.phone_number as string) ?? null,
    };
    const cur = byProfile.get(b.profile_id);
    if (!cur || (cur.kind === 'hour' && b.kind === 'day')) byProfile.set(b.profile_id, b);
  }
  return { blocks: Array.from(byProfile.values()) };
}

/** Lève les blocages en cours d'un compte (fonction serveur réservée à l'administrateur). */
export async function liftGoogleBlock(profileId: string): Promise<{ error?: string }> {
  const { error } = await supabase.rpc('admin_lift_google_block', { p_profile_id: profileId });
  return error ? { error: error.message } : {};
}

/**
 * Nombre d'alertes du serveur non lues dans la cloche de l'administrateur connecté.
 * L'administrateur peut lire toutes les notifications : on se limite à son propre compte.
 */
export async function countUnreadServerAlerts(): Promise<number> {
  const profileId = await getCurrentProfileId();
  if (!profileId) return 0;
  const { count, error } = await supabase
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('profile_id', profileId)
    .eq('type', 'google_maps_alert')
    .eq('is_read', false);
  return error ? 0 : count ?? 0;
}

/** Nombre de comptes bloqués 24 heures en ce moment (pour le tableau de bord). */
export async function countBlockedAccounts(): Promise<number> {
  const { blocks } = await getActiveBlocks();
  return blocks.filter((b) => b.kind === 'day').length;
}

export async function getLookupZones(): Promise<{ zones: LookupZone[]; error?: string }> {
  const { data, error } = await supabase
    .from('address_lookup_zones')
    .select('code, name, lookup_mode, sort_order')
    .order('sort_order');
  if (error) return { zones: [], error: error.message };
  return { zones: (data ?? []) as LookupZone[] };
}

/** Choix de recherche d'adresse d'une agglomération (null = comme le reste du Maroc). */
export async function setZoneLookupMode(code: string, mode: number | null): Promise<{ error?: string }> {
  const { error } = await supabase.from('address_lookup_zones').update({ lookup_mode: mode }).eq('code', code);
  return error ? { error: error.message } : {};
}
