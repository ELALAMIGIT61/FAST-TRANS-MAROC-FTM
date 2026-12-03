-- Migration 087 — Étape « Cartes et adresses », compléments décidés le 03/12/2026
-- 1. Réglage « Nombre maxi de recherches adresses par épingle » (pin_requery_max_per_address) :
--    0 à 3, départ 1 (une seule recherche, au toucher de « Confirmer ce point »).
-- 2. Notification au client bloqué pour les recherches Google (une seule fois, au moment du blocage),
--    en plus de l'alerte aux administrateurs. Rien pour le freinage (message sur la carte).
-- Reprend validate_app_setting et maps_reserve_google_call de la migration 086, complétés.
-- Retour arrière : supabase/rollbacks/20260504000087_cartes_adresses_complements_rollback.sql

-- 1. Réglage
INSERT INTO public.app_settings (key, value, description) VALUES
  ('pin_requery_max_per_address', 1, 'Nombre maxi de recherches adresses par épingle (0 à 3 ; 1 = une seule, à la confirmation)')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.validate_app_setting()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cat text;
  v_other numeric;
BEGIN
  IF NEW.value < 0 THEN
    RAISE EXCEPTION 'reglage_invalide: la valeur ne peut pas être négative' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'rating_window_days' AND NEW.value < 1 THEN
    RAISE EXCEPTION 'reglage_invalide: le délai pour noter doit être d''au moins 1 jour' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'rating_reminder_hours_first' AND NEW.value > 0 THEN
    SELECT s.value INTO v_other FROM app_settings s WHERE s.key = 'rating_reminder_hours_second';
    IF v_other IS NOT NULL AND v_other > 0 AND NEW.value >= v_other THEN
      RAISE EXCEPTION 'reglage_invalide: le 1er rappel (% h) doit venir avant le 2e (% h)',
        trim_scale(NEW.value), trim_scale(v_other) USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.key = 'rating_reminder_hours_second' AND NEW.value > 0 THEN
    SELECT s.value INTO v_other FROM app_settings s WHERE s.key = 'rating_reminder_hours_first';
    IF v_other IS NOT NULL AND v_other > 0 AND NEW.value <= v_other THEN
      RAISE EXCEPTION 'reglage_invalide: le 2e rappel (% h) doit venir après le 1er (% h)',
        trim_scale(NEW.value), trim_scale(v_other) USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.key = 'client_cancel_window_months' AND NEW.value < 1 THEN
    RAISE EXCEPTION 'reglage_invalide: la période doit être d''au moins 1 mois' USING ERRCODE = '22023';
  END IF;
  IF NEW.key LIKE 'commission\_amount\_%' THEN
    IF NEW.value < 1 THEN
      RAISE EXCEPTION 'reglage_invalide: la commission doit être d''au moins 1 DH' USING ERRCODE = '22023';
    END IF;
    v_cat := substr(NEW.key, length('commission_amount_') + 1);
    SELECT s.value INTO v_other FROM app_settings s WHERE s.key = 'min_balance_' || v_cat;
    IF v_other IS NOT NULL AND NEW.value > v_other THEN
      RAISE EXCEPTION 'reglage_invalide: la commission (% DH) ne peut pas dépasser le solde minimum de la catégorie (% DH)',
        trim_scale(NEW.value), trim_scale(v_other) USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.key LIKE 'min\_balance\_%' THEN
    v_cat := substr(NEW.key, length('min_balance_') + 1);
    SELECT s.value INTO v_other FROM app_settings s WHERE s.key = 'commission_amount_' || v_cat;
    IF v_other IS NOT NULL AND NEW.value < v_other THEN
      RAISE EXCEPTION 'reglage_invalide: le solde minimum (% DH) ne peut pas être inférieur à la commission de la catégorie (% DH)',
        trim_scale(NEW.value), trim_scale(v_other) USING ERRCODE = '22023';
    END IF;
  END IF;
  -- Migration 078 (B1) : reglages des adresses
  IF NEW.key = 'address_entry_mode' AND NEW.value NOT IN (0, 1, 2) THEN
    RAISE EXCEPTION 'reglage_invalide: mode de saisie : 0 (adresse tapée + épingle), 1 (mixte) ou 2 (suggestions)' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'saved_addresses_max' AND (NEW.value < 1 OR NEW.value > 20 OR NEW.value <> trunc(NEW.value)) THEN
    RAISE EXCEPTION 'reglage_invalide: le nombre d''adresses enregistrées doit être un entier de 1 à 20' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'saved_addresses_unused_months' AND NEW.value < 1 THEN
    RAISE EXCEPTION 'reglage_invalide: la durée doit être d''au moins 1 mois' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'learned_point_max_distance_m' AND NEW.value < 10 THEN
    RAISE EXCEPTION 'reglage_invalide: la distance doit être d''au moins 10 m' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'learned_point_max_age_minutes' AND NEW.value < 1 THEN
    RAISE EXCEPTION 'reglage_invalide: l''ancienneté doit être d''au moins 1 minute' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'google_data_retention_days' AND (NEW.value < 1 OR NEW.value > 30) THEN
    RAISE EXCEPTION 'reglage_invalide: les données Google doivent être effacées en 30 jours au plus (au moins 1 jour)' USING ERRCODE = '22023';
  END IF;
  -- Migration 079 (option B) : reglages des SMS de connexion
  IF NEW.key = 'sms_mode' AND NEW.value NOT IN (0, 1, 2) THEN
    RAISE EXCEPTION 'reglage_invalide: mode d''envoi : 0 (AdaSMS seul), 1 (AdaSMS + secours automatique) ou 2 (secours seul)' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'sms_breaker_failures' AND (NEW.value < 1 OR NEW.value > 20 OR NEW.value <> trunc(NEW.value)) THEN
    RAISE EXCEPTION 'reglage_invalide: le nombre d''échecs du disjoncteur doit être un entier de 1 à 20' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'sms_breaker_minutes' AND (NEW.value < 1 OR NEW.value > 1440) THEN
    RAISE EXCEPTION 'reglage_invalide: la durée du disjoncteur doit être de 1 à 1440 minutes' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'sms_timeout_primary_ms' AND (NEW.value < 500 OR NEW.value > 4500) THEN
    RAISE EXCEPTION 'reglage_invalide: le délai d''attente AdaSMS seul doit être de 500 à 4500 ms (Supabase abandonne à 5 s)' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'sms_timeout_with_fallback_ms' AND (NEW.value < 500 OR NEW.value > 3000) THEN
    RAISE EXCEPTION 'reglage_invalide: le délai d''attente avec secours doit être de 500 à 3000 ms (il faut laisser du temps au secours)' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'sms_resend_fallback_from' AND (NEW.value < 2 OR NEW.value > 10 OR NEW.value <> trunc(NEW.value)) THEN
    RAISE EXCEPTION 'reglage_invalide: le renvoi par le secours doit commencer entre le 2e et le 10e envoi' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'sms_resend_window_minutes' AND (NEW.value < 1 OR NEW.value > 120) THEN
    RAISE EXCEPTION 'reglage_invalide: la fenêtre de comptage des renvois doit être de 1 à 120 minutes' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'sms_log_retention_months' AND (NEW.value < 1 OR NEW.value > 24) THEN
    RAISE EXCEPTION 'reglage_invalide: la conservation du journal des SMS doit être de 1 à 24 mois' USING ERRCODE = '22023';
  END IF;
  -- Migration 082 (lot 2, B5) : alerte de credit SMS bas
  IF NEW.key = 'sms_credit_check_enabled' AND NEW.value NOT IN (0, 1) THEN
    RAISE EXCEPTION 'reglage_invalide: surveillance du crédit SMS : 1 (activée) ou 0 (arrêtée)' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'sms_credit_alert_threshold' THEN
    IF NEW.value < 1 OR NEW.value > 100000 OR NEW.value <> trunc(NEW.value) THEN
      RAISE EXCEPTION 'reglage_invalide: le seuil d''alerte doit être un nombre entier de SMS, de 1 à 100000' USING ERRCODE = '22023';
    END IF;
    SELECT s.value INTO v_other FROM app_settings s WHERE s.key = 'sms_credit_critical_threshold';
    IF v_other IS NOT NULL AND NEW.value <= v_other THEN
      RAISE EXCEPTION 'reglage_invalide: le seuil d''alerte (% SMS) doit être supérieur au seuil critique (% SMS)',
        trim_scale(NEW.value), trim_scale(v_other) USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.key = 'sms_credit_critical_threshold' THEN
    IF NEW.value > 100000 OR NEW.value <> trunc(NEW.value) THEN
      RAISE EXCEPTION 'reglage_invalide: le seuil critique doit être un nombre entier de SMS, de 0 à 100000' USING ERRCODE = '22023';
    END IF;
    SELECT s.value INTO v_other FROM app_settings s WHERE s.key = 'sms_credit_alert_threshold';
    IF v_other IS NOT NULL AND NEW.value >= v_other THEN
      RAISE EXCEPTION 'reglage_invalide: le seuil critique (% SMS) doit être inférieur au seuil d''alerte (% SMS)',
        trim_scale(NEW.value), trim_scale(v_other) USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.key = 'sms_credit_reminder_hours' AND (NEW.value < 1 OR NEW.value > 168) THEN
    RAISE EXCEPTION 'reglage_invalide: le rappel doit revenir toutes les 1 à 168 heures' USING ERRCODE = '22023';
  END IF;
  -- Migration 086 (etape « Cartes et adresses ») : reglages des appels a Google
  IF NEW.key = 'address_lookup_mode' AND NEW.value NOT IN (0, 1, 2) THEN
    RAISE EXCEPTION 'reglage_invalide: la recherche d''adresse vaut 0 (téléphone seulement), 1 (téléphone puis Google) ou 2 (Google seulement)' USING ERRCODE = '22023';
  END IF;
  IF NEW.key IN ('google_geocode_daily_cap', 'google_routes_daily_cap')
     AND (NEW.value > 10000 OR NEW.value <> trunc(NEW.value)) THEN
    RAISE EXCEPTION 'reglage_invalide: le plafond par jour doit être un nombre entier de 0 à 10 000' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'google_calls_per_user_hour' AND (NEW.value < 5 OR NEW.value > 500 OR NEW.value <> trunc(NEW.value)) THEN
    RAISE EXCEPTION 'reglage_invalide: la limite par compte et par heure doit être de 5 à 500 appels' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'google_overruns_before_block' AND (NEW.value < 1 OR NEW.value > 10 OR NEW.value <> trunc(NEW.value)) THEN
    RAISE EXCEPTION 'reglage_invalide: le nombre de dépassements avant blocage doit être de 1 à 10' USING ERRCODE = '22023';
  END IF;
  IF NEW.key IN ('google_alert_threshold_1', 'google_alert_threshold_2') AND (NEW.value < 10 OR NEW.value > 100) THEN
    RAISE EXCEPTION 'reglage_invalide: un seuil d''alerte doit être de 10 à 100 %%' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'google_alert_threshold_1' THEN
    SELECT value INTO v_other FROM app_settings WHERE key = 'google_alert_threshold_2';
    IF v_other IS NOT NULL AND NEW.value >= v_other THEN
      RAISE EXCEPTION 'reglage_invalide: le premier seuil d''alerte doit être inférieur au second' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.key = 'google_alert_threshold_2' THEN
    SELECT value INTO v_other FROM app_settings WHERE key = 'google_alert_threshold_1';
    IF v_other IS NOT NULL AND NEW.value <= v_other THEN
      RAISE EXCEPTION 'reglage_invalide: le second seuil d''alerte doit être supérieur au premier' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.key = 'google_cache_days' AND (NEW.value < 1 OR NEW.value > 30) THEN
    RAISE EXCEPTION 'reglage_invalide: le carnet des réponses de Google est gardé de 1 à 30 jours (règle de Google)' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'pin_move_requery_m' AND (NEW.value < 100 OR NEW.value > 5000) THEN
    RAISE EXCEPTION 'reglage_invalide: la distance de déplacement de l''épingle doit être de 100 à 5 000 m' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'pickup_dropoff_min_distance_m' AND NEW.value > 5000 THEN
    RAISE EXCEPTION 'reglage_invalide: la distance minimale entre chargement et livraison doit être de 0 à 5 000 m' USING ERRCODE = '22023';
  END IF;
  -- Migration 087 : nombre maxi de recherches d'adresse par epingle (0 a 3)
  IF NEW.key = 'pin_requery_max_per_address' AND (NEW.value > 3 OR NEW.value <> trunc(NEW.value)) THEN
    RAISE EXCEPTION 'reglage_invalide: le nombre maxi de recherches d''adresse par épingle doit être de 0 à 3' USING ERRCODE = '22023';
  END IF;
  IF NEW.key = 'google_usage_detail_days' AND (NEW.value < 30 OR NEW.value > 365 OR NEW.value <> trunc(NEW.value)) THEN
    RAISE EXCEPTION 'reglage_invalide: le détail des appels est gardé de 30 à 365 jours' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$function$;

-- 2. Réservation d'un appel à Google, avec notification au client bloqué
CREATE OR REPLACE FUNCTION public.maps_reserve_google_call(p_profile_id uuid, p_service text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_day        date := (now() AT TIME ZONE 'Africa/Casablanca')::date;
  v_block      google_maps_blocks%ROWTYPE;
  v_limit      integer := app_setting_value('google_calls_per_user_hour', 30)::integer;
  v_overruns   integer := app_setting_value('google_overruns_before_block', 3)::integer;
  v_t1         numeric := app_setting_value('google_alert_threshold_1', 70);
  v_t2         numeric := app_setting_value('google_alert_threshold_2', 90);
  v_family     text;
  v_cap        integer;
  v_used       integer;
  v_hour_calls integer;
  v_hour_end   timestamptz := date_trunc('hour', now()) + interval '1 hour';
  v_blocks_24h integer;
  v_name       text;
  v_pct        numeric;
  v_tot        google_maps_daily_totals%ROWTYPE;
BEGIN
  IF p_service NOT IN ('geocode_address', 'geocode_location', 'routes') THEN
    RAISE EXCEPTION 'service_inconnu' USING ERRCODE = '22023';
  END IF;
  v_family := CASE WHEN p_service = 'routes' THEN 'routes' ELSE 'geocode' END;
  v_cap := CASE WHEN v_family = 'routes' THEN app_setting_value('google_routes_daily_cap', 70)
                ELSE app_setting_value('google_geocode_daily_cap', 200) END::integer;

  -- 1. Blocage en cours
  IF p_profile_id IS NOT NULL THEN
    SELECT * INTO v_block FROM google_maps_blocks
     WHERE profile_id = p_profile_id AND lifted_at IS NULL AND ends_at > now()
     ORDER BY ends_at DESC LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('allowed', false,
        'reason', CASE WHEN v_block.kind = 'day' THEN 'compte_bloque' ELSE 'limite_horaire' END,
        'until', v_block.ends_at);
    END IF;

    -- 2. Limite par compte et par heure
    SELECT count(*) INTO v_hour_calls FROM google_maps_usage
     WHERE profile_id = p_profile_id AND source = 'google' AND created_at >= date_trunc('hour', now());
    IF v_hour_calls >= v_limit THEN
      INSERT INTO google_maps_blocks (profile_id, kind, ends_at) VALUES (p_profile_id, 'hour', v_hour_end);
      SELECT count(*) INTO v_blocks_24h FROM google_maps_blocks
       WHERE profile_id = p_profile_id AND kind = 'hour' AND starts_at > now() - interval '24 hours';
      SELECT coalesce(full_name, 'Compte inconnu') INTO v_name FROM profiles WHERE id = p_profile_id;
      IF v_blocks_24h >= v_overruns THEN
        INSERT INTO google_maps_blocks (profile_id, kind, ends_at) VALUES (p_profile_id, 'day', now() + interval '24 hours');
        -- Migration 087 : le client bloque est prevenu une fois, au moment du blocage (heure du Maroc)
        INSERT INTO notifications (profile_id, type, title, body, data, is_read)
        VALUES (p_profile_id, 'google_maps_client_block',
          'Recherche d''adresse suspendue jusqu''au '
            || to_char((now() + interval '24 hours') AT TIME ZONE 'Africa/Casablanca', 'DD/MM "à" HH24:MI'),
          'Trop de recherches répétées en 24 heures. Vous pouvez toujours créer vos missions en plaçant '
            || 'l''épingle vous-même. À éviter : relancer la même recherche. Pensez à « Mes adresses » '
            || 'pour vos lieux habituels.',
          jsonb_build_object('kind', 'client_blocked', 'until', now() + interval '24 hours'),
          false);
        PERFORM notify_admins_google_maps('blocked',
          '🔴 Compte bloqué pour les recherches Google',
          v_name || ' a dépassé ' || v_overruns || ' fois en 24 heures la limite de ' || v_limit
          || ' appels par heure. Ses recherches Google sont bloquées 24 heures ; il peut toujours placer '
          || 'l''épingle à la main. Vous pouvez le débloquer ou suspendre le compte.');
        RETURN jsonb_build_object('allowed', false, 'reason', 'compte_bloque', 'until', now() + interval '24 hours');
      END IF;
      PERFORM notify_admins_google_maps('throttled',
        '🟠 Compte freiné pour les recherches Google',
        v_name || ' a atteint la limite de ' || v_limit || ' appels à Google en une heure. '
        || 'Ses recherches Google sont freinées jusqu''à la fin de l''heure.');
      RETURN jsonb_build_object('allowed', false, 'reason', 'limite_horaire', 'until', v_hour_end);
    END IF;
  END IF;

  -- 3. Plafond du jour du serveur (adresses : les deux methodes ensemble)
  INSERT INTO google_maps_daily_totals (day, service) VALUES (v_day, p_service)
    ON CONFLICT (day, service) DO NOTHING;
  INSERT INTO google_maps_daily_totals (day, service)
    VALUES (v_day, CASE WHEN v_family = 'routes' THEN 'routes' ELSE 'geocode_address' END)
    ON CONFLICT (day, service) DO NOTHING;
  -- verrou de la ligne qui porte les alertes de la famille, pour eviter deux depassements simultanes
  SELECT * INTO v_tot FROM google_maps_daily_totals
   WHERE day = v_day AND service = CASE WHEN v_family = 'routes' THEN 'routes' ELSE 'geocode_address' END
   FOR UPDATE;
  SELECT coalesce(sum(google_calls), 0) INTO v_used FROM google_maps_daily_totals
   WHERE day = v_day AND (CASE WHEN service = 'routes' THEN 'routes' ELSE 'geocode' END) = v_family;
  IF v_used >= v_cap THEN
    IF v_tot.cap_reached_at IS NULL THEN
      UPDATE google_maps_daily_totals SET cap_reached_at = now() WHERE day = v_tot.day AND service = v_tot.service;
      PERFORM notify_admins_google_maps('cap_reached',
        '🔴 Plafond du jour atteint : ' || CASE WHEN v_family = 'routes' THEN 'trajets' ELSE 'adresses' END,
        'Le plafond de ' || v_cap || ' appels à Google pour aujourd''hui est atteint. '
        || CASE WHEN v_family = 'routes' THEN 'La distance est calculée à vol d''oiseau jusqu''à demain.'
                ELSE 'Les clients placent l''épingle à la main jusqu''à demain.' END);
    END IF;
    RETURN jsonb_build_object('allowed', false, 'reason', 'plafond_du_jour');
  END IF;

  -- 4. Appel autorise : comptage
  INSERT INTO google_maps_usage (profile_id, service, source) VALUES (p_profile_id, p_service, 'google');
  UPDATE google_maps_daily_totals SET google_calls = google_calls + 1 WHERE day = v_day AND service = p_service;
  v_used := v_used + 1;

  -- 5. Alertes de consommation (une fois par seuil, par jour et par famille)
  v_pct := CASE WHEN v_cap > 0 THEN round(100.0 * v_used / v_cap) ELSE 100 END;
  IF v_pct >= v_t2 AND v_tot.alert_2_at IS NULL THEN
    UPDATE google_maps_daily_totals SET alert_2_at = now(), alert_1_at = coalesce(alert_1_at, now())
     WHERE day = v_tot.day AND service = v_tot.service;
    PERFORM notify_admins_google_maps('threshold_2',
      '🔴 Consommation Google : ' || v_pct || ' % du plafond du jour',
      CASE WHEN v_family = 'routes' THEN 'Trajets' ELSE 'Adresses' END || ' : ' || v_used || ' appels sur '
      || v_cap || ' aujourd''hui.');
  ELSIF v_pct >= v_t1 AND v_tot.alert_1_at IS NULL THEN
    UPDATE google_maps_daily_totals SET alert_1_at = now() WHERE day = v_tot.day AND service = v_tot.service;
    PERFORM notify_admins_google_maps('threshold_1',
      '🟠 Consommation Google : ' || v_pct || ' % du plafond du jour',
      CASE WHEN v_family = 'routes' THEN 'Trajets' ELSE 'Adresses' END || ' : ' || v_used || ' appels sur '
      || v_cap || ' aujourd''hui.');
  END IF;

  RETURN jsonb_build_object('allowed', true);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.maps_reserve_google_call(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.maps_reserve_google_call(uuid, text) TO service_role;
