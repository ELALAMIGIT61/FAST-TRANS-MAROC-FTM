-- Migration 093 — Passage aux trois catégories de VUL (10/12/2026)
-- Fiche de conception « Trois catégories de VUL » v1 et maquette v3 (validées le 10/12/2026).
-- Les 3 catégories deviennent : Fourgonnette / Van, Plateau / Pick-up, Grand fourgon.
-- 1. Les valeurs de vehicle_category sont renommées (même ordre) :
--    vul -> fourgonnette, n2_medium -> plateau, n2_large -> grand_fourgon.
--    Les chauffeurs et les missions existants suivent automatiquement.
-- 2. Les 27 réglages par catégorie sont renommés et reçoivent les valeurs décidées :
--    commission 25 / 30 / 35 DH ; pour les 8 autres réglages, les valeurs de l'ancien VUL
--    dans les 3 catégories (100 DH, 60 km, 1 h, 2 h, 1 h, 1 h, 6 h, 6 h).
--    Aucun message « Nouvelle commission » n'est envoyé aux chauffeurs pendant ce passage.
-- 3. Trois fonctions reçoivent les nouveaux codes et noms : calculate_commission,
--    get_commission_amounts, notify_commission_amount_changed (droits inchangés).
-- 4. Le poids devient facultatif pour toutes les catégories : le contrôle
--    require_cargo_weight (migration 068) est retiré.
-- Refusée s'il reste une mission en attente, acceptée ou en cours.
-- Retour arrière : supabase/rollbacks/20260504000093_trois_categories_vul_rollback.sql

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.missions WHERE status IN ('pending', 'accepted', 'in_progress')) THEN
    RAISE EXCEPTION 'migration_093_refusee: il reste des missions ouvertes (en attente, acceptées ou en cours)';
  END IF;
END $$;

-- 1
ALTER TYPE public.vehicle_category RENAME VALUE 'vul' TO 'fourgonnette';
ALTER TYPE public.vehicle_category RENAME VALUE 'n2_medium' TO 'plateau';
ALTER TYPE public.vehicle_category RENAME VALUE 'n2_large' TO 'grand_fourgon';

-- 2
ALTER TABLE public.app_settings DISABLE TRIGGER notify_commission_amount_changed;

UPDATE public.app_settings SET key = regexp_replace(key, '_vul$', '_fourgonnette'), updated_at = now() WHERE key ~ '_vul$';
UPDATE public.app_settings SET key = regexp_replace(key, '_n2_medium$', '_plateau'), updated_at = now() WHERE key ~ '_n2_medium$';
UPDATE public.app_settings SET key = regexp_replace(key, '_n2_large$', '_grand_fourgon'), updated_at = now() WHERE key ~ '_n2_large$';

UPDATE public.app_settings s SET value = v.value, updated_at = now()
FROM (VALUES
  ('min_balance', 100), ('broadcast_radius_km', 60), ('driver_gap_hours', 1), ('cancel_refund_hours', 2),
  ('client_cancel_no_refund_hours', 1), ('start_reminder_hours', 1), ('not_started_close_hours', 6),
  ('in_progress_close_hours', 6)
) AS v(name, value)
WHERE s.key IN (v.name || '_fourgonnette', v.name || '_plateau', v.name || '_grand_fourgon');

UPDATE public.app_settings s SET value = v.value, updated_at = now()
FROM (VALUES ('commission_amount_fourgonnette', 25), ('commission_amount_plateau', 30),
             ('commission_amount_grand_fourgon', 35)) AS v(key, value)
WHERE s.key = v.key;

ALTER TABLE public.app_settings ENABLE TRIGGER notify_commission_amount_changed;

-- 3
CREATE OR REPLACE FUNCTION public.calculate_commission(category vehicle_category)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    (SELECT s.value FROM app_settings s WHERE s.key = 'commission_amount_' || category::text),
    CASE category WHEN 'fourgonnette' THEN 25.00 WHEN 'plateau' THEN 30.00 WHEN 'grand_fourgon' THEN 35.00 ELSE 25.00 END);
$function$;

CREATE OR REPLACE FUNCTION public.get_commission_amounts()
 RETURNS TABLE(vehicle_category text, amount numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT c.cat, public.calculate_commission(c.cat::vehicle_category)
  FROM (VALUES ('fourgonnette'), ('plateau'), ('grand_fourgon')) AS c(cat);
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
  v_label := CASE v_cat WHEN 'fourgonnette' THEN 'Fourgonnette / Van' WHEN 'plateau' THEN 'Plateau / Pick-up'
                        WHEN 'grand_fourgon' THEN 'Grand fourgon' ELSE v_cat END;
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

-- 4
DROP TRIGGER IF EXISTS require_cargo_weight ON public.missions;
DROP FUNCTION IF EXISTS public.require_cargo_weight();
