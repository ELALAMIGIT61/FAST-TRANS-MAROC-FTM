-- Retour arrière de la migration 20260504000093 (trois catégories de VUL) :
-- remet les anciens codes (vul, n2_medium, n2_large), les noms des 27 réglages,
-- les 3 fonctions de la commission et le contrôle du poids de la migration 068.
-- Les chauffeurs et les missions créés depuis suivent automatiquement (même ordre).
-- Les réglages reçoivent les valeurs d'origine des migrations : avant de l'utiliser,
-- les comparer au relevé des 27 réglages fait avant la migration 093, et corriger
-- ensuite dans l'écran Réglages si besoin.
-- A n'utiliser qu'avec le retour à l'ancienne version de l'application.

ALTER TYPE public.vehicle_category RENAME VALUE 'fourgonnette' TO 'vul';
ALTER TYPE public.vehicle_category RENAME VALUE 'plateau' TO 'n2_medium';
ALTER TYPE public.vehicle_category RENAME VALUE 'grand_fourgon' TO 'n2_large';

ALTER TABLE public.app_settings DISABLE TRIGGER notify_commission_amount_changed;

UPDATE public.app_settings SET key = regexp_replace(key, '_fourgonnette$', '_vul'), updated_at = now() WHERE key ~ '_fourgonnette$';
UPDATE public.app_settings SET key = regexp_replace(key, '_plateau$', '_n2_medium'), updated_at = now() WHERE key ~ '_plateau$';
UPDATE public.app_settings SET key = regexp_replace(key, '_grand_fourgon$', '_n2_large'), updated_at = now() WHERE key ~ '_grand_fourgon$';

UPDATE public.app_settings s SET value = v.value, updated_at = now()
FROM (VALUES
  ('commission_amount_vul', 25), ('commission_amount_n2_medium', 40), ('commission_amount_n2_large', 50),
  ('broadcast_radius_km_vul', 60), ('broadcast_radius_km_n2_medium', 0), ('broadcast_radius_km_n2_large', 0),
  ('driver_gap_hours_vul', 1), ('driver_gap_hours_n2_medium', 6), ('driver_gap_hours_n2_large', 12),
  ('cancel_refund_hours_vul', 2), ('cancel_refund_hours_n2_medium', 12), ('cancel_refund_hours_n2_large', 24),
  ('client_cancel_no_refund_hours_vul', 1), ('client_cancel_no_refund_hours_n2_medium', 2),
  ('client_cancel_no_refund_hours_n2_large', 2),
  ('in_progress_close_hours_vul', 6), ('in_progress_close_hours_n2_medium', 24), ('in_progress_close_hours_n2_large', 24)
) AS v(key, value)
WHERE s.key = v.key;

ALTER TABLE public.app_settings ENABLE TRIGGER notify_commission_amount_changed;

CREATE OR REPLACE FUNCTION public.calculate_commission(category vehicle_category)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    (SELECT s.value FROM app_settings s WHERE s.key = 'commission_amount_' || category::text),
    CASE category WHEN 'vul' THEN 25.00 WHEN 'n2_medium' THEN 40.00 WHEN 'n2_large' THEN 50.00 ELSE 25.00 END);
$function$;

CREATE OR REPLACE FUNCTION public.get_commission_amounts()
 RETURNS TABLE(vehicle_category text, amount numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT c.cat, public.calculate_commission(c.cat::vehicle_category)
  FROM (VALUES ('vul'), ('n2_medium'), ('n2_large')) AS c(cat);
$function$;

CREATE OR REPLACE FUNCTION public.notify_commission_amount_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cat text := substr(NEW.key, length('commission_amount_') + 1);
  v_label text;
BEGIN
  v_label := CASE v_cat WHEN 'vul' THEN 'VUL' WHEN 'n2_medium' THEN 'N2 Moyen' WHEN 'n2_large' THEN 'N2 Grand' ELSE v_cat END;
  BEGIN
    INSERT INTO notifications (profile_id, type, title, body, data, is_read)
    SELECT d.profile_id, 'commission_rate_changed', '💰 Nouvelle commission',
           'La commission ' || v_label || ' passe de ' || trim_scale(OLD.value)::text || ' à '
             || trim_scale(NEW.value)::text || ' DH pour les nouvelles missions. '
             || 'Les missions déjà créées gardent leur commission.',
           jsonb_build_object('screen', 'DriverHomeScreen'), false
    FROM drivers d
    WHERE d.vehicle_category::text = v_cat AND d.profile_id IS NOT NULL;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notify_commission_amount_changed: notifications non envoyees (%)', SQLERRM;
  END;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.require_cargo_weight()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.mission_type = 'transport'
     AND NEW.vehicle_category IN ('n2_medium', 'n2_large')
     AND NEW.cargo_weight_kg IS NULL THEN
    RAISE EXCEPTION 'Merci d''indiquer le poids approximatif du chargement (obligatoire pour un camion N2).'
      USING ERRCODE = '23502';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.require_cargo_weight() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS require_cargo_weight ON public.missions;
CREATE TRIGGER require_cargo_weight
  BEFORE INSERT ON public.missions
  FOR EACH ROW
  EXECUTE FUNCTION public.require_cargo_weight();
