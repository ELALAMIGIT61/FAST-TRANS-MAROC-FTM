-- Retour arriere de la migration 105 (changer la date de chargement)
-- Les heures deja changees restent telles quelles ; l'historique des
-- propositions est supprime avec la table.

SELECT cron.unschedule('expire-mission-time-changes')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'expire-mission-time-changes');

DROP FUNCTION IF EXISTS public.expire_mission_time_changes();
DROP FUNCTION IF EXISTS public.answer_mission_time_change(uuid, boolean);
DROP FUNCTION IF EXISTS public.withdraw_mission_time_change(uuid);
DROP FUNCTION IF EXISTS public.propose_mission_time_change(uuid, timestamptz);
DROP FUNCTION IF EXISTS public.driver_gap_conflict_at(uuid, uuid, timestamptz);
DROP TABLE IF EXISTS public.mission_time_changes;

-- Versions d'avant la migration 105
CREATE OR REPLACE FUNCTION public.control_mission_status_transition()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_mission_driver BOOLEAN;
  v_is_mission_client BOOLEAN;
  v_offer_exists BOOLEAN;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF public.get_my_role() = 'admin' THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM drivers d JOIN profiles p ON p.id = d.profile_id
    WHERE d.id = NEW.driver_id AND p.user_id = auth.uid()
  ) INTO v_is_mission_driver;

  SELECT EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = NEW.client_id AND p.user_id = auth.uid()
  ) INTO v_is_mission_client;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'pending' AND NEW.status = 'accepted' THEN
    SELECT EXISTS (
      SELECT 1 FROM mission_offers mo
      WHERE mo.mission_id = NEW.id AND mo.driver_id = NEW.driver_id AND mo.status = 'accepted'
    ) INTO v_offer_exists;
    IF NOT v_offer_exists THEN
      RAISE EXCEPTION 'transition_refusee: acceptation sans offre doublement acceptée' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'accepted' AND NEW.status = 'in_progress' THEN
    -- Migration 074 : la commission doit etre prelevee avant le demarrage
    IF v_is_mission_driver AND NEW.commission_charged_at IS NULL THEN
      RAISE EXCEPTION 'demarrage_impossible: la commission de cette mission n''est pas encore prélevée. Si votre solde est insuffisant, rechargez votre wallet ; sinon réessayez dans quelques minutes.' USING ERRCODE = '42501';
    END IF;
    IF v_is_mission_driver THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'transition_refusee: démarrage réservé au chauffeur de la mission' USING ERRCODE='42501';
  END IF;

  IF OLD.status = 'in_progress' AND NEW.status = 'completed' THEN
    IF v_is_mission_driver THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'transition_refusee: clôture réservée au chauffeur de la mission' USING ERRCODE='42501';
  END IF;

  IF OLD.status IN ('pending','accepted') AND NEW.status = 'cancelled_client' THEN
    IF v_is_mission_client THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'transition_refusee: annulation réservée au client de la mission' USING ERRCODE='42501';
  END IF;

  IF OLD.status IN ('pending','accepted') AND NEW.status = 'cancelled_driver' THEN
    IF v_is_mission_driver THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'transition_refusee: annulation réservée au chauffeur de la mission' USING ERRCODE='42501';
  END IF;

  IF OLD.status = 'pending' AND NEW.status = 'expired' THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'transition_refusee: changement de statut non autorisé (% -> %)', OLD.status, NEW.status USING ERRCODE='42501';
END;
$function$;

CREATE OR REPLACE FUNCTION public.protect_mission_participant_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_driver boolean;
  v_is_client boolean;
BEGIN
  -- Systeme (non-utilisateur) et admin : aucune restriction
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF public.get_my_role() = 'admin' THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM drivers d JOIN profiles p ON p.id = d.profile_id
    WHERE d.id = OLD.driver_id AND p.user_id = auth.uid()
  ) INTO v_is_driver;

  SELECT EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = OLD.client_id AND p.user_id = auth.uid()
  ) INTO v_is_client;

  -- Note et avis du client sur le chauffeur
  IF NEW.client_rating IS DISTINCT FROM OLD.client_rating
     OR NEW.client_review IS DISTINCT FROM OLD.client_review THEN
    IF NOT v_is_client THEN
      RAISE EXCEPTION 'champ_reserve: seul le client de la mission peut noter le chauffeur' USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS DISTINCT FROM 'completed' THEN
      RAISE EXCEPTION 'champ_reserve: la note ne peut etre donnee qu''une fois la mission terminee' USING ERRCODE = '42501';
    END IF;
    IF OLD.client_rating IS NOT NULL OR OLD.client_review IS NOT NULL THEN
      RAISE EXCEPTION 'champ_reserve: la note et l''avis sont definitifs une fois donnes' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Note du chauffeur sur le client
  IF NEW.driver_rating IS DISTINCT FROM OLD.driver_rating THEN
    IF NOT v_is_driver THEN
      RAISE EXCEPTION 'champ_reserve: seul le chauffeur de la mission peut noter le client' USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS DISTINCT FROM 'completed' THEN
      RAISE EXCEPTION 'champ_reserve: la note ne peut etre donnee qu''une fois la mission terminee' USING ERRCODE = '42501';
    END IF;
    IF OLD.driver_rating IS NOT NULL THEN
      RAISE EXCEPTION 'champ_reserve: la note est definitive une fois donnee' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Notes du client
  IF NEW.client_notes IS DISTINCT FROM OLD.client_notes AND NOT v_is_client THEN
    RAISE EXCEPTION 'champ_reserve: seules les notes du client sont modifiables par le client' USING ERRCODE = '42501';
  END IF;

  -- Notes du chauffeur et heures d'execution
  IF (NEW.driver_notes IS DISTINCT FROM OLD.driver_notes
      OR NEW.actual_pickup_time IS DISTINCT FROM OLD.actual_pickup_time
      OR NEW.actual_dropoff_time IS DISTINCT FROM OLD.actual_dropoff_time
      OR NEW.completed_at IS DISTINCT FROM OLD.completed_at)
     AND NOT v_is_driver THEN
    RAISE EXCEPTION 'champ_reserve: notes du chauffeur et heures d''execution reservees au chauffeur de la mission' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

DROP FUNCTION IF EXISTS public.ftm_local_label(timestamptz);
