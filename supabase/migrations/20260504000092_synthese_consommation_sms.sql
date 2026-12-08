-- Migration 092 — Fonction de synthèse de la consommation des SMS (08/12/2026)
-- Fiche de travail « Tuile Consommation des SMS » (v3, validée le 08/12/2026).
-- Une seule fonction, en lecture seule, réservée à l'administrateur actif : elle renvoie
-- en une fois tous les chiffres de l'écran « Consommation des SMS » (SMS de connexion) :
-- crédit AdaSMS, seuils et mode d'envoi (Réglages), envois, échecs, codes redemandés,
-- coût AdaSMS, dernière erreur et secours (Twilio). Le jour est compté à l'heure du Maroc.
-- Le calcul est fait par le serveur : toujours juste, quel que soit le nombre de lignes.
-- Aucune table, aucun déclencheur, aucune donnée modifiés.
-- Droits donnés explicitement (réglage « Automatically expose new tables » désactivé).
-- Retour arrière : supabase/rollbacks/20260504000092_synthese_consommation_sms_rollback.sql

CREATE OR REPLACE FUNCTION public.sms_usage_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_today  timestamptz := (date_trunc('day', now() AT TIME ZONE 'Africa/Casablanca')) AT TIME ZONE 'Africa/Casablanca';
  v_7j     timestamptz := now() - interval '7 days';
  v_30j    timestamptz := now() - interval '30 days';
  v_credit jsonb;
  v_usage  jsonb;
  v_error  jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles p
                  WHERE p.user_id = auth.uid() AND p.role = 'admin' AND coalesce(p.is_active, true)) THEN
    RAISE EXCEPTION 'acces_refuse: réservé à l''administrateur' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
           'sms_remaining', c.sms_remaining, 'balance_mad', c.balance_mad,
           'unit_price_mad', c.unit_price_mad, 'ok_at', c.ok_at, 'checked_at', c.checked_at,
           'level', c.level, 'last_error', c.last_error)
    INTO v_credit
    FROM sms_credit_state c WHERE c.id = 1;

  SELECT jsonb_build_object(
           'sent_today',      count(*) FILTER (WHERE l.outcome = 'sent' AND l.created_at >= v_today),
           'sent_7d',         count(*) FILTER (WHERE l.outcome = 'sent' AND l.created_at >= v_7j),
           'sent_30d',        count(*) FILTER (WHERE l.outcome = 'sent'),
           'failed_30d',      count(*) FILTER (WHERE l.outcome = 'failed'),
           'resends_30d',     count(*) FILTER (WHERE l.send_number > 1 AND l.attempt = 1),
           'cost_adasms_30d', coalesce(sum(l.cost_mad) FILTER (WHERE l.provider = 'adasms' AND l.outcome = 'sent'), 0),
           'fallback_sent_30d',     count(*) FILTER (WHERE l.provider = 'twilio' AND l.outcome = 'sent'),
           'fallback_segments_30d', coalesce(sum(l.segments) FILTER (WHERE l.provider = 'twilio' AND l.outcome = 'sent'), 0),
           'fallback_failed_30d',   count(*) FILTER (WHERE l.provider = 'twilio' AND l.outcome = 'failed'))
    INTO v_usage
    FROM sms_send_log l
   WHERE l.created_at >= v_30j;

  SELECT jsonb_build_object('at', l.created_at, 'provider', l.provider,
                            'code', l.error_code, 'message', left(l.error_message, 120))
    INTO v_error
    FROM sms_send_log l
   WHERE l.created_at >= v_30j AND l.outcome = 'failed'
   ORDER BY l.created_at DESC
   LIMIT 1;

  RETURN jsonb_build_object(
    'credit', v_credit,
    'settings', jsonb_build_object(
      'mode',               public.app_setting_value('sms_mode', 0)::int,
      'alert_threshold',    public.app_setting_value('sms_credit_alert_threshold', 100)::int,
      'critical_threshold', public.app_setting_value('sms_credit_critical_threshold', 30)::int),
    'usage', v_usage,
    'last_error', v_error,
    'computed_at', now());
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.sms_usage_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sms_usage_summary() TO authenticated;
