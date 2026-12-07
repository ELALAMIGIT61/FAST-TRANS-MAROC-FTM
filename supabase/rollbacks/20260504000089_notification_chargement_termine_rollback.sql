-- Retour arrière de la migration 089 : remet la fonction on_mission_status_notify
-- telle que dans la migration 073 (titre « 🚛 Chargement en cours »).

CREATE OR REPLACE FUNCTION public.on_mission_status_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_number text := coalesce(NEW.mission_number, '');
  v_driver_profile uuid;
BEGIN
  SELECT d.profile_id INTO v_driver_profile FROM drivers d WHERE d.id = NEW.driver_id;

  BEGIN
    IF OLD.status = 'accepted' AND NEW.status = 'in_progress' AND NEW.client_id IS NOT NULL THEN
      INSERT INTO notifications (profile_id, type, title, body, data, is_read)
      VALUES (NEW.client_id, 'mission_started', '🚛 Chargement en cours',
              'Votre mission ' || v_number || ' a démarré. Trajet en cours vers '
                || coalesce(NEW.dropoff_city, 'la destination') || '.',
              jsonb_build_object('mission_id', NEW.id, 'screen', 'MissionTrackingScreen'), false);

    ELSIF OLD.status = 'in_progress' AND NEW.status = 'completed' THEN
      IF NEW.client_id IS NOT NULL THEN
        INSERT INTO notifications (profile_id, type, title, body, data, is_read)
        VALUES (NEW.client_id, 'mission_completed', '🏁 Mission terminée !',
                'Mission ' || v_number || ' livrée à ' || coalesce(NEW.dropoff_city, 'destination')
                  || '. Évaluez votre chauffeur.',
                jsonb_build_object('mission_id', NEW.id, 'screen', 'RatingScreen'), false);
      END IF;
      IF v_driver_profile IS NOT NULL THEN
        INSERT INTO notifications (profile_id, type, title, body, data, is_read)
        VALUES (v_driver_profile, 'mission_completed', '✅ Mission clôturée',
                'Mission ' || v_number || ' clôturée. Merci !',
                jsonb_build_object('mission_id', NEW.id, 'screen', 'DriverHomeScreen'), false);
      END IF;

    ELSIF OLD.status = 'accepted' AND NEW.status = 'cancelled_client' AND v_driver_profile IS NOT NULL THEN
      INSERT INTO notifications (profile_id, type, title, body, data, is_read)
      VALUES (v_driver_profile, 'mission_cancelled', '❌ Mission annulée',
              'La mission ' || v_number || ' a été annulée par le client.'
                || CASE WHEN NEW.commission_charged_at IS NOT NULL AND NEW.refund_forfeited
                        THEN ' Annulation tardive (moins de '
                          || trim_scale(public.client_cancel_no_refund_hours(NEW.vehicle_category::text))::text
                          || ' h avant l''heure prévue, ou après) : la commission ne sera pas remboursée.'
                        WHEN NEW.commission_charged_at IS NOT NULL
                        THEN ' Vous pouvez demander le remboursement de la commission depuis la mission.'
                        ELSE '' END,
              jsonb_build_object('mission_id', NEW.id, 'screen', 'MissionActiveScreen'), false);

    ELSIF OLD.status = 'accepted' AND NEW.status = 'cancelled_driver' AND NEW.client_id IS NOT NULL THEN
      INSERT INTO notifications (profile_id, type, title, body, data, is_read)
      VALUES (NEW.client_id, 'mission_cancelled', '❌ Mission annulée',
              'La mission ' || v_number || ' a été annulée par le chauffeur. Vous pouvez créer une nouvelle mission.',
              jsonb_build_object('mission_id', NEW.id, 'screen', 'MissionTrackingScreen'), false);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'on_mission_status_notify: notification non envoyee pour la mission % (%)', v_number, SQLERRM;
  END;

  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.on_mission_status_notify() FROM PUBLIC, anon, authenticated;
