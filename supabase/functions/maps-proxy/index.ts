import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handle, type Deps, type Service } from './core.ts';

/*
 * Edge Function : maps-proxy (etape « Cartes et adresses », fiche de travail v2 du 02/12/2026)
 * Seul intermediaire entre BiniBinak et Google pour les adresses et les trajets.
 * La logique est dans core.ts ; ce fichier relie core.ts a Supabase et au reseau.
 *
 * Demandes acceptees (POST, utilisateur connecte) :
 *   { "action": "geocode_address", "address": "12 rue ...", "city": "Agadir" }
 *   { "action": "geocode_location", "lat": 30.42, "lng": -9.59 }
 *   { "action": "route", "from": { "lat": .., "lng": .. }, "to": { "lat": .., "lng": .. } }
 * Reponse : { ok: true, source: "google" | "cache", ... } ou { ok: false, reason }.
 *
 * Cle : GOOGLE_MAPS_SERVER_KEY (GitHub Secrets, transmise par deploy_supabase.yml).
 * Si elle est absente, la fonction repond { ok: false, reason: "google_indisponible" }.
 */

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

function reply(status: number, payload: Record<string, unknown>) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

async function cacheDays(): Promise<number> {
  const { data } = await admin.from('app_settings').select('value').eq('key', 'google_cache_days').maybeSingle();
  const v = Number(data?.value ?? 30);
  return Math.min(Math.max(Number.isFinite(v) ? v : 30, 1), 30);
}

const deps: Deps = {
  googleKey: Deno.env.get('GOOGLE_MAPS_SERVER_KEY') || undefined,
  getUser: async (authHeader) => {
    if (!authHeader) return null;
    const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
    const { data } = await userClient.auth.getUser();
    return data?.user ? { id: data.user.id } : null;
  },
  getProfile: async (userId) => {
    const { data } = await admin.from('profiles').select('id, is_active').eq('user_id', userId).maybeSingle();
    return data ?? null;
  },
  cacheGet: async (key, service: Service) => {
    const since = new Date(Date.now() - (await cacheDays()) * 86400000).toISOString();
    const { data } = await admin.from('google_maps_cache').select('payload')
      .eq('cache_key', key).eq('service', service).gte('created_at', since).maybeSingle();
    return (data?.payload as Record<string, unknown> | undefined) ?? null;
  },
  cachePut: async (key, service, payload) => {
    const { error } = await admin.from('google_maps_cache')
      .upsert({ cache_key: key, service, payload, created_at: new Date().toISOString() }, { onConflict: 'cache_key' });
    if (error) console.error('[maps-proxy] carnet non enregistre', error.message);
  },
  recordCacheHit: async (profileId, service) => {
    const { error } = await admin.rpc('maps_record_cache_hit', { p_profile_id: profileId, p_service: service });
    if (error) console.error('[maps-proxy] comptage du carnet', error.message);
  },
  reserve: async (profileId, service) => {
    const { data, error } = await admin.rpc('maps_reserve_google_call', { p_profile_id: profileId, p_service: service });
    if (error) {
      console.error('[maps-proxy] controle des limites', error.message);
      return { allowed: false, reason: 'google_indisponible' };
    }
    return data as { allowed: boolean; reason?: string; until?: string };
  },
  fetch: (url, init) => fetch(url, init),
  log: (msg) => console.log(msg),
};

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return reply(405, { ok: false, reason: 'methode_refusee' });
  try {
    let input: unknown = null;
    try {
      input = await req.json();
    } catch {
      return reply(400, { ok: false, reason: 'demande_invalide' });
    }
    const result = await handle(deps, req.headers.get('Authorization') ?? '', input);
    return reply(result.status, result.body);
  } catch (e) {
    console.error('[maps-proxy] erreur', (e as Error).message);
    return reply(200, { ok: false, reason: 'google_indisponible' });
  }
});
