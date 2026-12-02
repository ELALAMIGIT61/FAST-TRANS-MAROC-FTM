-- Migration 20260504000086 - etape « Cartes et adresses » : partie serveur des appels a Google
-- (fiche de travail « Cartes et adresses », version 2 du 02/12/2026, validee par le porteur ;
--  aucun fichier protege modifie ; aucun appel a Google dans cette migration)
--
-- 1. Reglages de l'administrateur (rubrique « Adresses ») : choix de recherche d'adresse
--    (0 = telephone seulement, 1 = telephone puis Google, 2 = Google seulement), plafonds
--    par jour du serveur, limite par compte et par heure, depassements avant blocage,
--    seuils d'alerte, duree du carnet, deplacement de l'epingle, distance minimale entre
--    chargement et livraison, conservation du detail des appels.
-- 2. Agglomerations (marches cibles) : Casablanca, Rabat-Temara-Sale, Tanger, chacune
--    avec ses villes et, si besoin, son propre choix de recherche d'adresse.
-- 3. Carnet des reponses de Google (30 jours au plus, regle de Google).
-- 4. Comptage des appels (detail par compte, 90 jours reglables) et totaux par jour
--    (sans nom de compte, gardes sans limite) ; alertes aux administrateurs (70 % et 90 %).
-- 5. Blocages : freinage d'une heure, blocage de 24 heures apres 3 depassements en
--    24 heures, deblocage par l'administrateur.
-- 6. Missions : epingle confirmee (chargement, livraison) et origine de la distance
--    (« road » par la route si la fonction serveur l'a calculee, sinon « straight »).
--    La distance ne peut plus etre fournie par l'application.
-- 7. Menage de nuit (carnet, detail des appels, anciens blocages).
-- Precaution du 27/11/2026 : chaque nouvel objet recoit ses droits explicitement,
-- y compris service_role ; rien n'est lisible par anon.

-- 1. Reglages
INSERT INTO public.app_settings (key, value, description) VALUES
  ('address_lookup_mode', 2, 'Recherche d''adresse, reste du Maroc : 0 = téléphone seulement (gratuit), 1 = téléphone d''abord, puis Google, 2 = Google seulement'),
  ('google_geocode_daily_cap', 200, 'Plafond par jour du serveur pour le service d''adresses de Google (appels)'),
  ('google_routes_daily_cap', 70, 'Plafond par jour du serveur pour le service de trajets de Google (appels)'),
  ('google_calls_per_user_hour', 30, 'Appels à Google au plus par compte et par heure'),
  ('google_overruns_before_block', 3, 'Dépassements de la limite horaire en 24 heures avant un blocage de 24 heures'),
  ('google_alert_threshold_1', 70, 'Premier seuil d''alerte de consommation Google (% du plafond du jour)'),
  ('google_alert_threshold_2', 90, 'Second seuil d''alerte de consommation Google (% du plafond du jour)'),
  ('google_cache_days', 30, 'Durée du carnet des réponses de Google (jours, 30 au plus)'),
  ('pin_move_requery_m', 500, 'Déplacement de l''épingle au-delà duquel le quartier est recherché à nouveau (mètres)'),
  ('pickup_dropoff_min_distance_m', 200, 'Distance entre chargement et livraison en dessous de laquelle le client doit vérifier (mètres)'),
  ('google_usage_detail_days', 90, 'Conservation du détail des appels à Google par compte (jours)')
ON CONFLICT (key) DO NOTHING;

-- Controle des reglages (reprend la version 082 de validate_app_setting, ajouts en fin)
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
  IF NEW.key = 'google_usage_detail_days' AND (NEW.value < 30 OR NEW.value > 365 OR NEW.value <> trunc(NEW.value)) THEN
    RAISE EXCEPTION 'reglage_invalide: le détail des appels est gardé de 30 à 365 jours' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$function$;

-- 2. Agglomerations (marches cibles)
CREATE TABLE IF NOT EXISTS public.address_lookup_zones (
  code         text PRIMARY KEY,
  name         text NOT NULL,
  cities       text[] NOT NULL,
  -- NULL = meme choix que le reste du Maroc ; sinon 0, 1 ou 2
  lookup_mode  smallint,
  sort_order   smallint NOT NULL DEFAULT 0,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT address_lookup_zones_mode_check CHECK (lookup_mode IS NULL OR lookup_mode IN (0, 1, 2))
);
INSERT INTO public.address_lookup_zones (code, name, cities, sort_order) VALUES
  ('casablanca', 'Casablanca', ARRAY['Casablanca'], 1),
  ('rabat_temara_sale', 'Rabat-Témara-Salé', ARRAY['Rabat', 'Témara', 'Salé'], 2),
  ('tanger', 'Tanger', ARRAY['Tanger'], 3)
ON CONFLICT (code) DO NOTHING;
ALTER TABLE public.address_lookup_zones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.address_lookup_zones FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.address_lookup_zones TO authenticated;
GRANT UPDATE (lookup_mode) ON public.address_lookup_zones TO authenticated;
GRANT ALL ON public.address_lookup_zones TO service_role;
DROP POLICY IF EXISTS address_lookup_zones_select ON public.address_lookup_zones;
CREATE POLICY address_lookup_zones_select ON public.address_lookup_zones
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS address_lookup_zones_update_admin ON public.address_lookup_zones;
CREATE POLICY address_lookup_zones_update_admin ON public.address_lookup_zones
  FOR UPDATE TO authenticated USING (public.get_my_role() = 'admin') WITH CHECK (public.get_my_role() = 'admin');

-- Choix de recherche d'adresse applicable a une ville
CREATE OR REPLACE FUNCTION public.address_lookup_mode_for_city(p_city text)
 RETURNS smallint
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    (SELECT z.lookup_mode FROM address_lookup_zones z
      WHERE z.lookup_mode IS NOT NULL AND lower(btrim(p_city)) = ANY (SELECT lower(c) FROM unnest(z.cities) c)
      ORDER BY z.sort_order LIMIT 1),
    app_setting_value('address_lookup_mode', 2)::smallint);
$function$;
REVOKE EXECUTE ON FUNCTION public.address_lookup_mode_for_city(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.address_lookup_mode_for_city(text) TO authenticated, service_role;

-- 3. Carnet des reponses de Google (ecrit et lu par la fonction serveur seulement)
CREATE TABLE IF NOT EXISTS public.google_maps_cache (
  cache_key   text PRIMARY KEY,
  service     text NOT NULL,
  payload     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT google_maps_cache_service_check CHECK (service IN ('geocode_address', 'geocode_location', 'routes')),
  CONSTRAINT google_maps_cache_key_length CHECK (char_length(cache_key) <= 600)
);
CREATE INDEX IF NOT EXISTS google_maps_cache_created_idx ON public.google_maps_cache (created_at);
ALTER TABLE public.google_maps_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.google_maps_cache FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.google_maps_cache TO service_role;

-- 4. Comptage des appels
CREATE TABLE IF NOT EXISTS public.google_maps_usage (
  id          bigserial PRIMARY KEY,
  profile_id  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  service     text NOT NULL,
  source      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT google_maps_usage_service_check CHECK (service IN ('geocode_address', 'geocode_location', 'routes')),
  CONSTRAINT google_maps_usage_source_check CHECK (source IN ('google', 'cache'))
);
CREATE INDEX IF NOT EXISTS google_maps_usage_profile_idx ON public.google_maps_usage (profile_id, created_at);
CREATE INDEX IF NOT EXISTS google_maps_usage_service_idx ON public.google_maps_usage (service, created_at);
ALTER TABLE public.google_maps_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.google_maps_usage FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.google_maps_usage TO authenticated;
GRANT ALL ON public.google_maps_usage TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.google_maps_usage_id_seq TO service_role;
DROP POLICY IF EXISTS google_maps_usage_select_admin ON public.google_maps_usage;
CREATE POLICY google_maps_usage_select_admin ON public.google_maps_usage
  FOR SELECT TO authenticated USING (public.get_my_role() = 'admin');

-- Totaux par jour et par service, sans nom de compte (jour selon l'heure du Maroc)
CREATE TABLE IF NOT EXISTS public.google_maps_daily_totals (
  day             date NOT NULL,
  service         text NOT NULL,
  google_calls    integer NOT NULL DEFAULT 0,
  cache_hits      integer NOT NULL DEFAULT 0,
  phone_lookups   integer NOT NULL DEFAULT 0,
  alert_1_at      timestamptz,
  alert_2_at      timestamptz,
  cap_reached_at  timestamptz,
  PRIMARY KEY (day, service),
  CONSTRAINT google_maps_daily_totals_service_check CHECK (service IN ('geocode_address', 'geocode_location', 'routes'))
);
ALTER TABLE public.google_maps_daily_totals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.google_maps_daily_totals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.google_maps_daily_totals TO authenticated;
GRANT ALL ON public.google_maps_daily_totals TO service_role;
DROP POLICY IF EXISTS google_maps_daily_totals_select_admin ON public.google_maps_daily_totals;
CREATE POLICY google_maps_daily_totals_select_admin ON public.google_maps_daily_totals
  FOR SELECT TO authenticated USING (public.get_my_role() = 'admin');

-- 5. Blocages
CREATE TABLE IF NOT EXISTS public.google_maps_blocks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  starts_at   timestamptz NOT NULL DEFAULT now(),
  ends_at     timestamptz NOT NULL,
  lifted_at   timestamptz,
  lifted_by   uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT google_maps_blocks_kind_check CHECK (kind IN ('hour', 'day'))
);
CREATE INDEX IF NOT EXISTS google_maps_blocks_profile_idx ON public.google_maps_blocks (profile_id, ends_at);
ALTER TABLE public.google_maps_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.google_maps_blocks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.google_maps_blocks TO authenticated;
GRANT ALL ON public.google_maps_blocks TO service_role;
DROP POLICY IF EXISTS google_maps_blocks_select_admin ON public.google_maps_blocks;
CREATE POLICY google_maps_blocks_select_admin ON public.google_maps_blocks
  FOR SELECT TO authenticated USING (public.get_my_role() = 'admin');

-- Notification a tous les administrateurs actifs (sans ecran cible tant que le
-- tableau « Consommation Google » n'existe pas : le toucher ouvre l'accueil)
CREATE OR REPLACE FUNCTION public.notify_admins_google_maps(p_kind text, p_title text, p_body text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sent integer;
BEGIN
  INSERT INTO notifications (profile_id, type, title, body, data, is_read)
  SELECT p.id, 'google_maps_alert', p_title, p_body, jsonb_build_object('kind', p_kind), false
  FROM profiles p
  WHERE p.role = 'admin' AND coalesce(p.is_active, true);
  GET DIAGNOSTICS v_sent = ROW_COUNT;
  RETURN v_sent;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.notify_admins_google_maps(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_admins_google_maps(text, text, text) TO service_role;

-- Reservation d'un appel a Google (appelee par la fonction serveur maps-proxy, AVANT
-- l'appel). Controle, dans cet ordre : blocage en cours, limite par compte et par
-- heure (heure pleine), plafond du jour du serveur. Si l'appel est autorise, il est
-- compte tout de suite (un appel qui echoue chez Google reste compte, par prudence).
-- Retour : {"allowed": true} ou {"allowed": false, "reason": ..., "until": ...}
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

-- Reponse reprise du carnet (sans appel a Google ; ne compte pas dans les limites)
CREATE OR REPLACE FUNCTION public.maps_record_cache_hit(p_profile_id uuid, p_service text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_day date := (now() AT TIME ZONE 'Africa/Casablanca')::date;
BEGIN
  INSERT INTO google_maps_usage (profile_id, service, source) VALUES (p_profile_id, p_service, 'cache');
  INSERT INTO google_maps_daily_totals (day, service, cache_hits) VALUES (v_day, p_service, 1)
    ON CONFLICT (day, service) DO UPDATE SET cache_hits = google_maps_daily_totals.cache_hits + 1;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.maps_record_cache_hit(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.maps_record_cache_hit(uuid, text) TO service_role;

-- Recherche faite par le telephone (gratuite) : simple compteur du jour, sans nom de compte
CREATE OR REPLACE FUNCTION public.record_phone_address_lookup()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_day date := (now() AT TIME ZONE 'Africa/Casablanca')::date;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO google_maps_daily_totals (day, service, phone_lookups) VALUES (v_day, 'geocode_address', 1)
    ON CONFLICT (day, service) DO UPDATE SET phone_lookups = google_maps_daily_totals.phone_lookups + 1;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.record_phone_address_lookup() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_phone_address_lookup() TO authenticated, service_role;

-- Deblocage par l'administrateur (leve tous les blocages en cours du compte)
CREATE OR REPLACE FUNCTION public.admin_lift_google_block(p_profile_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_admin uuid;
  v_count integer;
BEGIN
  IF public.get_my_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'acces_refuse: réservé à l''administrateur' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_admin FROM profiles WHERE user_id = auth.uid();
  UPDATE google_maps_blocks SET lifted_at = now(), lifted_by = v_admin
   WHERE profile_id = p_profile_id AND lifted_at IS NULL AND ends_at > now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.admin_lift_google_block(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_lift_google_block(uuid) TO authenticated, service_role;

-- 6. Missions : epingle confirmee et origine de la distance
ALTER TABLE public.missions
  ADD COLUMN IF NOT EXISTS pickup_pin_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dropoff_pin_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS distance_source text NOT NULL DEFAULT 'straight';
ALTER TABLE public.missions DROP CONSTRAINT IF EXISTS missions_distance_source_check;
ALTER TABLE public.missions ADD CONSTRAINT missions_distance_source_check CHECK (distance_source IN ('road', 'straight'));
REVOKE UPDATE (pickup_pin_confirmed, dropoff_pin_confirmed, distance_source) ON public.missions FROM anon, authenticated;

-- Distance a la creation : par la route si la fonction serveur l'a calculee pour ces
-- deux points exacts (carnet), sinon a vol d'oiseau. La valeur envoyee par
-- l'application est toujours remplacee. Declencheur nomme pour passer apres
-- trigger_set_distance et avant zz_hide_mission_exact_location (points encore exacts).
CREATE OR REPLACE FUNCTION public.set_mission_road_distance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_key text;
  v_m   numeric;
BEGIN
  NEW.distance_source := 'straight';
  IF NEW.pickup_location IS NULL OR NEW.dropoff_location IS NULL THEN
    RETURN NEW;
  END IF;
  v_key := 'routes:'
    || round(ST_Y(NEW.pickup_location::geometry)::numeric, 5)::text || ','
    || round(ST_X(NEW.pickup_location::geometry)::numeric, 5)::text || ';'
    || round(ST_Y(NEW.dropoff_location::geometry)::numeric, 5)::text || ','
    || round(ST_X(NEW.dropoff_location::geometry)::numeric, 5)::text;
  SELECT (payload->>'distance_m')::numeric INTO v_m FROM google_maps_cache
   WHERE cache_key = v_key AND service = 'routes'
     AND created_at > now() - make_interval(days => app_setting_value('google_cache_days', 30)::integer);
  IF v_m IS NOT NULL AND v_m >= 0 THEN
    NEW.estimated_distance_km := v_m / 1000.0;
    NEW.distance_source := 'road';
  ELSE
    NEW.estimated_distance_km := calculate_distance(NEW.pickup_location, NEW.dropoff_location);
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.set_mission_road_distance() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_set_road_distance ON public.missions;
CREATE TRIGGER trigger_set_road_distance BEFORE INSERT ON public.missions
  FOR EACH ROW EXECUTE FUNCTION public.set_mission_road_distance();

-- 7. Menage de nuit
CREATE OR REPLACE FUNCTION public.purge_google_maps_data()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cache integer;
  v_usage integer;
  v_blocks integer;
BEGIN
  DELETE FROM google_maps_cache
   WHERE created_at < now() - make_interval(days => least(app_setting_value('google_cache_days', 30), 30)::integer);
  GET DIAGNOSTICS v_cache = ROW_COUNT;
  DELETE FROM google_maps_usage
   WHERE created_at < now() - make_interval(days => app_setting_value('google_usage_detail_days', 90)::integer);
  GET DIAGNOSTICS v_usage = ROW_COUNT;
  DELETE FROM google_maps_blocks
   WHERE ends_at < now() - make_interval(days => app_setting_value('google_usage_detail_days', 90)::integer);
  GET DIAGNOSTICS v_blocks = ROW_COUNT;
  RETURN jsonb_build_object('cache', v_cache, 'usage', v_usage, 'blocks', v_blocks);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.purge_google_maps_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_google_maps_data() TO service_role;

SELECT cron.unschedule('purge-google-maps-data')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-google-maps-data');
SELECT cron.schedule(
  'purge-google-maps-data',
  '43 3 * * *',
  $$ SELECT public.purge_google_maps_data(); $$
);
