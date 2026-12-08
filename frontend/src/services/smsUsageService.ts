// /frontend/src/services/smsUsageService.ts
// FTM, tuile « Consommation des SMS » (fiche de travail du 07/12/2026, version 3).
// Lecture réservée à l'administrateur : un seul appel à la fonction du serveur
// sms_usage_summary() (migration 092), qui calcule tous les chiffres de l'écran
// (SMS de connexion seulement), le jour étant compté à l'heure du Maroc.

import { supabase } from '../lib/supabaseClient';

export type SmsUsageSummary = {
  credit: {
    sms_remaining: number | null;
    balance_mad: number | null;
    unit_price_mad: number | null;
    ok_at: string | null;
    checked_at: string | null;
    level: number;
    last_error: string | null;
  } | null;
  settings: { mode: number; alert_threshold: number; critical_threshold: number };
  usage: {
    sent_today: number;
    sent_7d: number;
    sent_30d: number;
    failed_30d: number;
    resends_30d: number;
    cost_adasms_30d: number;
    fallback_sent_30d: number;
    fallback_segments_30d: number;
    fallback_failed_30d: number;
  };
  last_error: { at: string; provider: string; code: string | null; message: string | null } | null;
  computed_at: string;
};

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function getSmsUsageSummary(): Promise<{ summary?: SmsUsageSummary; error?: string }> {
  const { data, error } = await supabase.rpc('sms_usage_summary');
  if (error) return { error: error.message };
  const d = (data ?? {}) as Record<string, any>;
  const c = d.credit as Record<string, any> | null;
  const u = (d.usage ?? {}) as Record<string, any>;
  const s = (d.settings ?? {}) as Record<string, any>;
  return {
    summary: {
      credit: c
        ? {
            sms_remaining: numOrNull(c.sms_remaining),
            balance_mad: numOrNull(c.balance_mad),
            unit_price_mad: numOrNull(c.unit_price_mad),
            ok_at: c.ok_at ?? null,
            checked_at: c.checked_at ?? null,
            level: num(c.level),
            last_error: c.last_error ?? null,
          }
        : null,
      settings: { mode: num(s.mode), alert_threshold: num(s.alert_threshold), critical_threshold: num(s.critical_threshold) },
      usage: {
        sent_today: num(u.sent_today),
        sent_7d: num(u.sent_7d),
        sent_30d: num(u.sent_30d),
        failed_30d: num(u.failed_30d),
        resends_30d: num(u.resends_30d),
        cost_adasms_30d: num(u.cost_adasms_30d),
        fallback_sent_30d: num(u.fallback_sent_30d),
        fallback_segments_30d: num(u.fallback_segments_30d),
        fallback_failed_30d: num(u.fallback_failed_30d),
      },
      last_error: d.last_error ?? null,
      computed_at: d.computed_at ?? new Date().toISOString(),
    },
  };
}
