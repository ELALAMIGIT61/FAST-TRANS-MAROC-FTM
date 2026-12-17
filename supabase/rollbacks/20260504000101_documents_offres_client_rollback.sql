-- Retour arriere de la migration 20260504000101 (documents du chauffeur, etape 3c).
-- Remet : la notification « Nouvelle mission » de la 074, get_client_offer_drivers
-- de la 058, get_mission_driver_identity de la 072 ; retire la regle de lecture
-- « clients_read_offer_driver_photos » et les fonctions ajoutees.
-- Aucune donnee touchee.

DROP POLICY IF EXISTS "clients_read_offer_driver_photos" ON storage.objects;
DROP FUNCTION IF EXISTS public.client_can_view_driver_file(text);

-- Notification « Nouvelle mission » (migration 074)
CREATE OR REPLACE FUNCTION public.on_mission_created()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_body text;
BEGIN
  v_body := public.approx_place_label(NEW.pickup_district, NEW.pickup_city)
    || ' → ' || public.approx_place_label(NEW.dropoff_district, NEW.dropoff_city)
    || CASE WHEN NEW.scheduled_pickup_time IS NULL THEN ''
            ELSE ', le ' || to_char(NEW.scheduled_pickup_time AT TIME ZONE 'UTC', 'DD/MM "à" HH24"h"MI') END
    || CASE WHEN NEW.cargo_weight_kg IS NULL AND NEW.cargo_volume_m3 IS NULL THEN ''
            ELSE ' — ' || concat_ws(', ',
                   CASE WHEN NEW.cargo_weight_kg IS NOT NULL
                        THEN trim_scale(NEW.cargo_weight_kg)::text || ' kg' END,
                   CASE WHEN NEW.cargo_volume_m3 IS NOT NULL
                        THEN replace(trim_scale(NEW.cargo_volume_m3)::text, '.', ',') || ' m³' END) END
    || '. Touchez pour voir la mission et faire une offre.';

  BEGIN
    INSERT INTO public.notifications (profile_id, type, title, body, data, is_read)
    SELECT d.profile_id,
           'new_mission',
           '🚚 Nouvelle mission',
           v_body,
           jsonb_build_object('mission_id', NEW.id, 'mission_number', NEW.mission_number,
                              'screen', 'NewMissionModal'),
           false
    FROM drivers d
    JOIN profiles p ON p.id = d.profile_id
    WHERE d.vehicle_category = NEW.vehicle_category
      AND d.is_verified = true
      AND d.is_available = true
      AND p.is_active = true
      AND d.profile_id IS DISTINCT FROM NEW.client_id
      AND public.mission_in_driver_range(d.id, NEW.id)
      AND NOT public.driver_schedule_conflict(d.id, NEW.id)
      AND public.driver_balance_ok(d.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'on_mission_created: notifications non envoyees pour la mission % (%)',
      NEW.mission_number, SQLERRM;
  END;

  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.on_mission_created() FROM PUBLIC, anon, authenticated;

-- get_client_offer_drivers (migration 058)
DROP FUNCTION IF EXISTS public.get_client_offer_drivers(uuid);
CREATE FUNCTION public.get_client_offer_drivers(p_mission_id uuid)
RETURNS TABLE (
  offer_id            uuid,
  mission_id          uuid,
  driver_id           uuid,
  vehicle_category    public.vehicle_category,
  vehicle_capacity_kg integer,
  rating_average      numeric,
  total_missions      integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    mo.id,
    mo.mission_id,
    d.id,
    d.vehicle_category,
    d.vehicle_capacity_kg,
    d.rating_average,
    d.total_missions
  FROM public.mission_offers mo
  JOIN public.missions m ON m.id = mo.mission_id
  JOIN public.drivers  d ON d.id = mo.driver_id
  JOIN public.profiles p ON p.id = m.client_id
  WHERE mo.mission_id = p_mission_id
    AND p.user_id = auth.uid();
$function$;

-- 2
REVOKE EXECUTE ON FUNCTION public.get_client_offer_drivers(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_client_offer_drivers(uuid) TO authenticated;

-- get_mission_driver_identity (migration 072)
DROP FUNCTION IF EXISTS public.get_mission_driver_identity(uuid);
CREATE FUNCTION public.get_mission_driver_identity(p_mission_id uuid)
RETURNS TABLE (first_name text, license_plate text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT split_part(btrim(pd.full_name), ' ', 1)::text, d.license_plate::text
  FROM missions m
  JOIN profiles pc ON pc.id = m.client_id
  JOIN drivers d ON d.id = m.driver_id
  JOIN profiles pd ON pd.id = d.profile_id
  WHERE m.id = p_mission_id
    AND pc.user_id = auth.uid()
    AND m.commission_charged_at IS NOT NULL;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_mission_driver_identity(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_mission_driver_identity(uuid) TO authenticated;

DROP FUNCTION IF EXISTS public.driver_verified_file(uuid, text, text);
DROP FUNCTION IF EXISTS public.driver_photos_reminder_due(uuid);
DROP FUNCTION IF EXISTS public.driver_vehicle_photos_missing(uuid);
DROP FUNCTION IF EXISTS public.driver_display_first_name(uuid);
