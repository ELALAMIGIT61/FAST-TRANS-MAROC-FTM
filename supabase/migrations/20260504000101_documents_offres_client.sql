-- Migration 20260504000101 - documents du chauffeur, lot 3, etape 3c : ce que le
-- client voit du chauffeur (planche C validee le 17/12/2026) et rappel des photos
-- du vehicule (Q20).
--
-- Decisions appliquees :
--   Q39 / C1 : dans chaque offre, le client voit le prenom, le selfie « Visage »
--              valide et la photo de cote du vehicule (validee, sans plaque).
--   C2       : si la photo de cote n'est pas validee, l'offre reste affichee
--              (l'application ecrit « Photo du vehicule pas encore disponible »).
--   C4       : la photo avant (plaque lisible) n'est montree qu'au moment ou le
--              prenom et la plaque le sont deja : 24 h avant le chargement
--              (commission prelevee, regle de la migration 072).
--   C5       : prenom = champ « Prenom » (migration 099) ; a defaut, premier mot
--              du nom complet, comme avant.
--   Q20 / C6 : pendant les 7 jours qui suivent la validation du dossier, si les
--              photos du vehicule manquent ou sont refusees, une ligne de rappel
--              s'ajoute a la notification « Nouvelle mission ». Pas d'autre rappel.
--
-- 1. driver_display_first_name(p_driver) : prenom montre au client.
-- 2. driver_vehicle_photos_missing(p_driver) et driver_photos_reminder_due(p_driver).
-- 3. on_mission_created : meme envoi qu'en 074, texte complete par le rappel.
-- 4. get_client_offer_drivers : + prenom, chemin du selfie « Visage » et de la
--    photo de cote (seulement s'ils sont valides). Rien d'autre : jamais nom
--    complet, telephone, plaque, autres pieces.
-- 5. get_mission_driver_identity : prenom (champ « Prenom »), plaque, + chemin du
--    selfie « Visage » et de la photo avant (valides) ; memes conditions qu'en 072.
-- 6. client_can_view_driver_file(name) et regle de lecture du stockage
--    « clients_read_offer_driver_photos » : un client ne peut ouvrir que ces
--    photos-la, dans ces conditions-la. Les autres regles du stockage sont
--    inchangees.
-- Aucune table modifiee, aucune donnee ecrite.

-- 1 ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_display_first_name(p_driver uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(nullif(btrim(d.first_name), ''), split_part(btrim(p.full_name), ' ', 1))::text
  FROM drivers d
  JOIN profiles p ON p.id = d.profile_id
  WHERE d.id = p_driver;
$function$;

REVOKE EXECUTE ON FUNCTION public.driver_display_first_name(uuid) FROM PUBLIC, anon, authenticated;

-- 2 ------------------------------------------------------------------------------
-- Photos « manquantes ou refusees » : pas de document, document refuse, ou une
-- face exigee absente. Des photos envoyees et en attente ne declenchent pas le rappel.
CREATE OR REPLACE FUNCTION public.driver_vehicle_photos_missing(p_driver uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT NOT EXISTS (
    SELECT 1 FROM driver_documents dd
     WHERE dd.driver_id = p_driver
       AND dd.document_type = 'vehicle_photos'
       AND dd.status <> 'rejected'
       AND NOT EXISTS (
             SELECT 1 FROM unnest(public.document_required_sides('vehicle_photos')) AS s(side)
              WHERE NOT EXISTS (SELECT 1 FROM driver_document_files f
                                 WHERE f.document_id = dd.id AND f.side = s.side)));
$function$;

CREATE OR REPLACE FUNCTION public.driver_photos_reminder_due(p_driver uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(d.dossier_validated_at IS NOT NULL
                  AND now() < d.dossier_validated_at + INTERVAL '7 days'
                  AND public.driver_vehicle_photos_missing(d.id), false)
  FROM drivers d
  WHERE d.id = p_driver;
$function$;

REVOKE EXECUTE ON FUNCTION public.driver_vehicle_photos_missing(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.driver_photos_reminder_due(uuid) FROM PUBLIC, anon, authenticated;

-- 3 ------------------------------------------------------------------------------
-- Notification « Nouvelle mission » : envoi identique a la migration 074 ; seule
-- la ligne de rappel des photos (Q20) s'ajoute, chauffeur par chauffeur.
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
           v_body || CASE WHEN public.driver_photos_reminder_due(d.id)
                          THEN E'\n📸 Ajoutez les photos de votre véhicule dans « Mes documents » : '
                               'elles permettent au client de choisir votre offre.'
                          ELSE '' END,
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

-- Chemin d'une face d'un document valide (NULL sinon)
CREATE OR REPLACE FUNCTION public.driver_verified_file(p_driver uuid, p_type text, p_side text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT f.file_url
  FROM driver_documents dd
  JOIN driver_document_files f ON f.document_id = dd.id
  WHERE dd.driver_id = p_driver
    AND dd.document_type = p_type
    AND dd.status = 'verified'
    AND f.side = p_side;
$function$;

REVOKE EXECUTE ON FUNCTION public.driver_verified_file(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- 4 ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_client_offer_drivers(uuid);
CREATE FUNCTION public.get_client_offer_drivers(p_mission_id uuid)
RETURNS TABLE (
  offer_id            uuid,
  mission_id          uuid,
  driver_id           uuid,
  vehicle_category    public.vehicle_category,
  vehicle_capacity_kg integer,
  rating_average      numeric,
  total_missions      integer,
  first_name          text,
  selfie_file         text,
  side_file           text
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
    d.total_missions,
    public.driver_display_first_name(d.id),
    public.driver_verified_file(d.id, 'selfies', 'visage'),
    public.driver_verified_file(d.id, 'vehicle_photos', 'cote')
  FROM public.mission_offers mo
  JOIN public.missions m ON m.id = mo.mission_id
  JOIN public.drivers  d ON d.id = mo.driver_id
  JOIN public.profiles p ON p.id = m.client_id
  WHERE mo.mission_id = p_mission_id
    AND p.user_id = auth.uid();
$function$;

REVOKE EXECUTE ON FUNCTION public.get_client_offer_drivers(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_client_offer_drivers(uuid) TO authenticated;

-- 5 ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_mission_driver_identity(uuid);
CREATE FUNCTION public.get_mission_driver_identity(p_mission_id uuid)
RETURNS TABLE (first_name text, license_plate text, selfie_file text, front_file text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.driver_display_first_name(d.id),
         d.license_plate::text,
         public.driver_verified_file(d.id, 'selfies', 'visage'),
         public.driver_verified_file(d.id, 'vehicle_photos', 'avant')
  FROM missions m
  JOIN profiles pc ON pc.id = m.client_id
  JOIN drivers d ON d.id = m.driver_id
  WHERE m.id = p_mission_id
    AND pc.user_id = auth.uid()
    AND m.commission_charged_at IS NOT NULL;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_mission_driver_identity(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_mission_driver_identity(uuid) TO authenticated;

-- 6 ------------------------------------------------------------------------------
-- Un client peut ouvrir :
--  - le selfie « Visage » et la photo de cote valides d'un chauffeur qui a fait
--    une offre sur une de ses missions ;
--  - le selfie « Visage » et la photo avant valides du chauffeur d'une de ses
--    missions, une fois la commission prelevee (24 h avant le chargement).
CREATE OR REPLACE FUNCTION public.client_can_view_driver_file(p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM driver_document_files f
    JOIN driver_documents dd ON dd.id = f.document_id
    WHERE f.file_url = p_name
      AND dd.status = 'verified'
      AND (
        ( ((dd.document_type = 'selfies' AND f.side = 'visage')
           OR (dd.document_type = 'vehicle_photos' AND f.side = 'cote'))
          AND EXISTS (SELECT 1 FROM mission_offers mo
                        JOIN missions m ON m.id = mo.mission_id
                        JOIN profiles p ON p.id = m.client_id
                       WHERE mo.driver_id = dd.driver_id
                         AND p.user_id = auth.uid()) )
        OR
        ( ((dd.document_type = 'selfies' AND f.side = 'visage')
           OR (dd.document_type = 'vehicle_photos' AND f.side = 'avant'))
          AND EXISTS (SELECT 1 FROM missions m
                        JOIN profiles p ON p.id = m.client_id
                       WHERE m.driver_id = dd.driver_id
                         AND p.user_id = auth.uid()
                         AND m.commission_charged_at IS NOT NULL) )
      )
  );
$function$;

REVOKE EXECUTE ON FUNCTION public.client_can_view_driver_file(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_can_view_driver_file(text) TO authenticated;

DROP POLICY IF EXISTS "clients_read_offer_driver_photos" ON storage.objects;
CREATE POLICY "clients_read_offer_driver_photos"
ON storage.objects FOR SELECT
TO authenticated
USING (
  bucket_id = 'driver-documents'
  AND public.client_can_view_driver_file(name)
);
