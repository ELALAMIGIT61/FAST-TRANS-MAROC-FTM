-- Migration 105 : changer la date de chargement d'une mission conclue
-- (« date » = jour et heure ; decision du porteur du 18/12/2026, Q77)
-- (fiche du 18/12/2026, decisions Q66 a Q75, planche D)
--  * le client propose une nouvelle heure, le chauffeur accepte ou refuse ;
--  * seulement tant que la commission n'est pas prelevee (plus de 24 h avant) ;
--  * nouvelle heure au moins 1 h apres la proposition ; 2 changements acceptes
--    au plus ; une proposition a la fois, retirable par le client ;
--  * la proposition tombe a la premiere de ces echeances : l'heure proposee,
--    12 h apres la proposition, 24 h avant l'heure prevue (prelevement) ;
--  * ecart minimal entre missions du chauffeur respecte ;
--  * accord a moins de 24 h : commission prelevee aussitot ;
--  * faille fermee : un participant ne peut plus changer l'heure directement ;
--  * (Q76) ni la commission, le prix, les dates de prelevement et de rappel,
--    le chauffeur, le client ou le numero de la mission ;
--  * message clarifie du bouton « Demarrer » avant le prelevement.
-- Retour arriere : rollbacks/20260504000105_changer_date_chargement_rollback.sql

-- 1. Date et heure lisibles : « mar. 22/12 à 14h00 ». Heure legale du Maroc =
--    GMT depuis le 20/09/2026 (decret 2.26.530) : calcul en UTC, comme les
--    autres messages du serveur (ne depend pas de la table des fuseaux).
CREATE OR REPLACE FUNCTION public.ftm_local_label(p_time timestamptz)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT (ARRAY['dim.','lun.','mar.','mer.','jeu.','ven.','sam.'])
           [extract(dow FROM p_time AT TIME ZONE 'UTC')::int + 1]
         || ' ' || to_char(p_time AT TIME ZONE 'UTC', 'DD/MM "à" HH24"h"MI');
$function$;

-- 2. Propositions de nouvelle heure
CREATE TABLE public.mission_time_changes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id    uuid NOT NULL REFERENCES public.missions(id) ON DELETE CASCADE,
  proposed_by   uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  old_time      timestamptz NOT NULL,
  proposed_time timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'accepted', 'refused', 'withdrawn', 'expired')),
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  answered_at   timestamptz
);
CREATE INDEX idx_mission_time_changes_mission ON public.mission_time_changes (mission_id);
-- une seule proposition en attente par mission
CREATE UNIQUE INDEX uq_mission_time_changes_pending
  ON public.mission_time_changes (mission_id) WHERE status = 'pending';

ALTER TABLE public.mission_time_changes ENABLE ROW LEVEL SECURITY;

-- Lecture : le client et le chauffeur de la mission, l'admin. Aucune ecriture
-- directe : seulement par les fonctions ci-dessous.
CREATE POLICY mission_time_changes_select ON public.mission_time_changes
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.missions m
      WHERE m.id = mission_time_changes.mission_id
        AND (m.client_id IN (SELECT p.id FROM public.profiles p WHERE p.user_id = auth.uid())
             OR m.driver_id IN (SELECT d.id FROM public.drivers d JOIN public.profiles p ON p.id = d.profile_id
                                WHERE p.user_id = auth.uid()))
    )
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id = auth.uid() AND p.role = 'admin')
  );

REVOKE ALL ON public.mission_time_changes FROM anon, authenticated;
GRANT SELECT ON public.mission_time_changes TO authenticated;

-- 3. Autre mission du chauffeur trop proche d'une heure donnee (meme regle
--    que check_driver_schedule_conflict) : renvoie l'ecart minimal si conflit
CREATE OR REPLACE FUNCTION public.driver_gap_conflict_at(p_driver_id uuid, p_mission_id uuid, p_time timestamptz)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_gap numeric;
BEGIN
  SELECT s.value INTO v_gap
  FROM app_settings s
  JOIN drivers d ON s.key = 'driver_gap_hours_' || d.vehicle_category::text
  WHERE d.id = p_driver_id;
  v_gap := coalesce(v_gap, 12);

  IF EXISTS (
    SELECT 1 FROM missions m
    WHERE m.driver_id = p_driver_id
      AND m.id <> p_mission_id
      AND m.status IN ('accepted', 'in_progress')
      AND m.scheduled_pickup_time IS NOT NULL
      AND abs(extract(epoch FROM (m.scheduled_pickup_time - p_time))) < v_gap * 3600
  ) THEN
    RETURN v_gap;
  END IF;
  RETURN NULL;
END;
$function$;

-- 4. Le client propose une nouvelle heure
CREATE OR REPLACE FUNCTION public.propose_mission_time_change(p_mission_id uuid, p_new_time timestamptz)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_m missions%ROWTYPE;
  v_client uuid;
  v_driver_profile uuid;
  v_expires timestamptz;
  v_id uuid;
BEGIN
  SELECT * INTO v_m FROM missions WHERE id = p_mission_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'changement_date: mission introuvable' USING ERRCODE = 'P0001';
  END IF;

  SELECT p.id INTO v_client FROM profiles p
  WHERE p.id = v_m.client_id AND p.user_id = auth.uid();
  IF v_client IS NULL THEN
    RAISE EXCEPTION 'changement_date: seul le client de la mission peut proposer une nouvelle date' USING ERRCODE = '42501';
  END IF;

  IF v_m.status <> 'accepted' OR v_m.driver_id IS NULL THEN
    RAISE EXCEPTION 'changement_date: possible seulement pour une mission conclue et pas encore démarrée' USING ERRCODE = 'P0001';
  END IF;

  IF v_m.commission_charged_at IS NOT NULL OR v_m.scheduled_pickup_time <= now() + interval '24 hours' THEN
    RAISE EXCEPTION 'changement_date: le chargement est dans moins de 24 h. Convenez-en avec le chauffeur par la messagerie.' USING ERRCODE = 'P0001';
  END IF;

  IF p_new_time IS NULL OR p_new_time < now() + interval '1 hour' THEN
    RAISE EXCEPTION 'changement_date: la nouvelle date doit être au moins 1 h après maintenant' USING ERRCODE = 'P0001';
  END IF;

  IF date_trunc('minute', p_new_time) = date_trunc('minute', v_m.scheduled_pickup_time) THEN
    RAISE EXCEPTION 'changement_date: c''est déjà la date prévue' USING ERRCODE = 'P0001';
  END IF;

  IF (SELECT count(*) FROM mission_time_changes c
      WHERE c.mission_id = v_m.id AND c.status = 'accepted') >= 2 THEN
    RAISE EXCEPTION 'changement_date: la date de cette mission a déjà été changée 2 fois : plus de nouvelle proposition possible' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM mission_time_changes c
             WHERE c.mission_id = v_m.id AND c.status = 'pending') THEN
    RAISE EXCEPTION 'changement_date: une proposition attend déjà la réponse du chauffeur' USING ERRCODE = 'P0001';
  END IF;

  IF public.driver_gap_conflict_at(v_m.driver_id, v_m.id, p_new_time) IS NOT NULL THEN
    RAISE EXCEPTION 'changement_date: le chauffeur a déjà une autre mission proche de cette date. Choisissez une nouvelle date.' USING ERRCODE = 'P0001';
  END IF;

  v_expires := least(p_new_time, now() + interval '12 hours',
                     v_m.scheduled_pickup_time - interval '24 hours');

  INSERT INTO mission_time_changes (mission_id, proposed_by, old_time, proposed_time, expires_at)
  VALUES (v_m.id, v_client, v_m.scheduled_pickup_time, p_new_time, v_expires)
  RETURNING id INTO v_id;

  SELECT d.profile_id INTO v_driver_profile FROM drivers d WHERE d.id = v_m.driver_id;
  IF v_driver_profile IS NOT NULL THEN
    INSERT INTO notifications (profile_id, type, title, body, data, is_read)
    VALUES (v_driver_profile, 'mission_time_change', '🕒 Nouvelle date proposée',
            'Le client propose de charger le ' || public.ftm_local_label(p_new_time)
              || ' au lieu du ' || public.ftm_local_label(v_m.scheduled_pickup_time)
              || ' (mission ' || v_m.mission_number || '). Répondez avant le '
              || public.ftm_local_label(v_expires) || '.',
            jsonb_build_object('mission_id', v_m.id, 'screen', 'MissionActiveScreen'), false);
  END IF;

  RETURN jsonb_build_object('success', true, 'id', v_id, 'expires_at', v_expires);
END;
$function$;

-- 5. Le client retire sa proposition
CREATE OR REPLACE FUNCTION public.withdraw_mission_time_change(p_change_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_c mission_time_changes%ROWTYPE;
  v_m missions%ROWTYPE;
  v_driver_profile uuid;
BEGIN
  SELECT * INTO v_c FROM mission_time_changes WHERE id = p_change_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'changement_date: proposition introuvable' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_m FROM missions WHERE id = v_c.mission_id;
  IF NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = v_m.client_id AND p.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'changement_date: seul le client de la mission peut retirer sa proposition' USING ERRCODE = '42501';
  END IF;
  IF v_c.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'message', 'Cette proposition n''est plus en attente.');
  END IF;

  UPDATE mission_time_changes SET status = 'withdrawn', answered_at = now() WHERE id = v_c.id;

  SELECT d.profile_id INTO v_driver_profile FROM drivers d WHERE d.id = v_m.driver_id;
  IF v_driver_profile IS NOT NULL THEN
    INSERT INTO notifications (profile_id, type, title, body, data, is_read)
    VALUES (v_driver_profile, 'mission_time_change', '🕒 Proposition retirée',
            'Le client a retiré sa proposition de nouvelle date (mission ' || v_m.mission_number
              || '). Le chargement reste prévu le ' || public.ftm_local_label(v_m.scheduled_pickup_time) || '.',
            jsonb_build_object('mission_id', v_m.id, 'screen', 'MissionActiveScreen'), false);
  END IF;
  RETURN jsonb_build_object('success', true);
END;
$function$;

-- 6. Le chauffeur accepte ou refuse
CREATE OR REPLACE FUNCTION public.answer_mission_time_change(p_change_id uuid, p_accept boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_c mission_time_changes%ROWTYPE;
  v_m missions%ROWTYPE;
  v_driver_profile uuid;
  v_gap numeric;
  v_charged boolean := false;
  v_marked uuid;
BEGIN
  SELECT * INTO v_c FROM mission_time_changes WHERE id = p_change_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'changement_date: proposition introuvable' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_m FROM missions WHERE id = v_c.mission_id FOR UPDATE;

  SELECT d.profile_id INTO v_driver_profile
  FROM drivers d JOIN profiles p ON p.id = d.profile_id
  WHERE d.id = v_m.driver_id AND p.user_id = auth.uid();
  IF v_driver_profile IS NULL THEN
    RAISE EXCEPTION 'changement_date: seul le chauffeur de la mission peut répondre' USING ERRCODE = '42501';
  END IF;

  IF v_c.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false,
      'message', 'Cette proposition n''est plus en attente (retirée par le client ou expirée).');
  END IF;

  -- Echeance depassee, mission changee ou commission prelevee entre-temps
  IF v_c.expires_at <= now()
     OR v_m.status <> 'accepted'
     OR v_m.commission_charged_at IS NOT NULL
     OR v_m.scheduled_pickup_time IS DISTINCT FROM v_c.old_time THEN
    UPDATE mission_time_changes SET status = 'expired', answered_at = now() WHERE id = v_c.id;
    RETURN jsonb_build_object('success', false,
      'message', 'Cette proposition a expiré. La date prévue reste le ' || public.ftm_local_label(v_m.scheduled_pickup_time) || '.');
  END IF;

  IF NOT p_accept THEN
    UPDATE mission_time_changes SET status = 'refused', answered_at = now() WHERE id = v_c.id;
    IF v_m.client_id IS NOT NULL THEN
      INSERT INTO notifications (profile_id, type, title, body, data, is_read)
      VALUES (v_m.client_id, 'mission_time_change', '❌ Nouvelle date refusée',
              'Le chauffeur a refusé le changement de date (mission ' || v_m.mission_number
                || '). Le chargement reste prévu le ' || public.ftm_local_label(v_m.scheduled_pickup_time) || '.',
              jsonb_build_object('mission_id', v_m.id, 'screen', 'MissionTrackingScreen'), false);
    END IF;
    RETURN jsonb_build_object('success', true, 'accepted', false);
  END IF;

  -- Ecart minimal avec ses autres missions (Q72)
  v_gap := public.driver_gap_conflict_at(v_m.driver_id, v_m.id, v_c.proposed_time);
  IF v_gap IS NOT NULL THEN
    RAISE EXCEPTION 'changement_date: vous avez une autre mission à moins de % h de cette date : vous ne pouvez pas accepter.', trim_scale(v_gap)
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE missions
  SET scheduled_pickup_time = v_c.proposed_time,
      start_reminder_sent_at = NULL,
      commission_alert_sent_at = NULL
  WHERE id = v_m.id;

  UPDATE mission_time_changes SET status = 'accepted', answered_at = now() WHERE id = v_c.id;

  -- Accord a moins de 24 h : commission prelevee aussitot (sinon a T-24 h)
  IF v_c.proposed_time <= now() + interval '24 hours' AND v_m.commission_amount IS NOT NULL THEN
    BEGIN
      PERFORM public.charge_commission_anticipated(v_m.id);
    EXCEPTION WHEN check_violation THEN
      RAISE EXCEPTION 'changement_date: votre solde ne couvre pas la commission de % DH. Rechargez votre portefeuille avant d''accepter.', trim_scale(v_m.commission_amount)
        USING ERRCODE = 'P0001';
    END;
    v_charged := true;

    -- messagerie vocale annoncee tout de suite (comme a T-24 h)
    v_marked := NULL;
    UPDATE missions SET voice_channel_notified_at = now()
    WHERE id = v_m.id AND voice_channel_notified_at IS NULL
    RETURNING id INTO v_marked;
    IF v_marked IS NOT NULL THEN
      INSERT INTO notifications (profile_id, type, title, body, data, is_read)
      SELECT t.pid, 'voice_channel_opened', '🎤 Messagerie vocale disponible',
             'Votre mission ' || v_m.mission_number
               || ' approche. Vous pouvez désormais échanger des messages vocaux.',
             jsonb_build_object('mission_id', v_m.id, 'screen', 'VoiceChat'), false
      FROM (VALUES (v_m.client_id), (v_driver_profile)) AS t(pid)
      WHERE t.pid IS NOT NULL;
    END IF;
    PERFORM public.enforce_driver_balance(v_m.driver_id);
  END IF;

  IF v_m.client_id IS NOT NULL THEN
    INSERT INTO notifications (profile_id, type, title, body, data, is_read)
    VALUES (v_m.client_id, 'mission_time_change', '✅ Nouvelle date acceptée',
            'Le chauffeur a accepté : chargement le ' || public.ftm_local_label(v_c.proposed_time)
              || ' (mission ' || v_m.mission_number || ').'
              || CASE WHEN v_charged
                      THEN ' Son prénom, sa plaque et la messagerie sont maintenant disponibles.'
                      ELSE '' END,
            jsonb_build_object('mission_id', v_m.id, 'screen', 'MissionTrackingScreen'), false);
  END IF;

  RETURN jsonb_build_object('success', true, 'accepted', true, 'commission_charged', v_charged);
END;
$function$;

-- 7. Propositions sans reponse : expirees (tache planifiee, toutes les 5 minutes)
CREATE OR REPLACE FUNCTION public.expire_mission_time_changes()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  v_count integer := 0;
BEGIN
  FOR r IN
    SELECT c.id, m.id AS mission_id, m.mission_number, m.client_id, m.status,
           m.scheduled_pickup_time
    FROM mission_time_changes c
    JOIN missions m ON m.id = c.mission_id
    WHERE c.status = 'pending'
      AND (c.expires_at <= now()
           OR m.status <> 'accepted'
           OR m.commission_charged_at IS NOT NULL
           OR m.scheduled_pickup_time IS DISTINCT FROM c.old_time)
    FOR UPDATE OF c SKIP LOCKED
  LOOP
    UPDATE mission_time_changes SET status = 'expired', answered_at = now() WHERE id = r.id;
    v_count := v_count + 1;
    -- Q69 : le client est prevenu (mission toujours conclue seulement)
    IF r.status = 'accepted' AND r.client_id IS NOT NULL THEN
      INSERT INTO notifications (profile_id, type, title, body, data, is_read)
      VALUES (r.client_id, 'mission_time_change', '⏱️ Proposition sans réponse',
              'Le chauffeur n''a pas répondu à temps à votre proposition de nouvelle date (mission '
                || r.mission_number || '). Le chargement reste prévu le '
                || public.ftm_local_label(r.scheduled_pickup_time) || '.',
              jsonb_build_object('mission_id', r.mission_id, 'screen', 'MissionTrackingScreen'), false);
    END IF;
  END LOOP;
  RETURN v_count;
END;
$function$;

-- 8. Demarrage (Q74) et protection de l'heure (Q73)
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
    -- Migration 105 (Q74) : message selon le cas (trop tot / commission non prelevee)
    IF v_is_mission_driver AND NEW.commission_charged_at IS NULL THEN
      IF OLD.scheduled_pickup_time > now() + interval '24 hours' THEN
        RAISE EXCEPTION 'demarrage_impossible: trop tôt. Le démarrage est possible à partir du % (24 h avant le chargement).',
          public.ftm_local_label(OLD.scheduled_pickup_time - interval '24 hours') USING ERRCODE = '42501';
      END IF;
      RAISE EXCEPTION 'demarrage_impossible: la commission de cette mission n''est pas encore prélevée. Si votre solde est insuffisant, rechargez votre portefeuille ; sinon réessayez dans quelques minutes.' USING ERRCODE = '42501';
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

  -- Migration 105 (Q73) : l'heure de chargement ne change que par une
  -- proposition du client acceptee par le chauffeur (fonctions du serveur)
  IF NEW.scheduled_pickup_time IS DISTINCT FROM OLD.scheduled_pickup_time THEN
    RAISE EXCEPTION 'champ_reserve: la date de chargement se change par une proposition du client acceptée par le chauffeur' USING ERRCODE = '42501';
  END IF;

  -- Migration 105 (Q76) : champs d'argent et de suivi, ecrits seulement par
  -- les fonctions du serveur (commission, prix, prelevement, rappels,
  -- participants). Une application modifiee ne peut plus les changer.
  IF NEW.commission_amount IS DISTINCT FROM OLD.commission_amount
     OR NEW.commission_charged_at IS DISTINCT FROM OLD.commission_charged_at
     OR NEW.negotiated_price IS DISTINCT FROM OLD.negotiated_price
     OR NEW.commission_alert_sent_at IS DISTINCT FROM OLD.commission_alert_sent_at
     OR NEW.voice_channel_notified_at IS DISTINCT FROM OLD.voice_channel_notified_at
     OR NEW.start_reminder_sent_at IS DISTINCT FROM OLD.start_reminder_sent_at
     OR NEW.auto_closed_at IS DISTINCT FROM OLD.auto_closed_at
     OR NEW.driver_id IS DISTINCT FROM OLD.driver_id
     OR NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.mission_number IS DISTINCT FROM OLD.mission_number THEN
    RAISE EXCEPTION 'champ_reserve: ce champ de la mission est géré par le serveur' USING ERRCODE = '42501';
  END IF;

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

-- 9. Droits
REVOKE EXECUTE ON FUNCTION public.propose_mission_time_change(uuid, timestamptz) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.withdraw_mission_time_change(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.answer_mission_time_change(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.propose_mission_time_change(uuid, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.withdraw_mission_time_change(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.answer_mission_time_change(uuid, boolean) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.expire_mission_time_changes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_mission_time_changes() TO service_role;
REVOKE EXECUTE ON FUNCTION public.driver_gap_conflict_at(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- 10. Tache planifiee toutes les 5 minutes
SELECT cron.unschedule('expire-mission-time-changes')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'expire-mission-time-changes');

SELECT cron.schedule(
  'expire-mission-time-changes',
  '*/5 * * * *',
  $$ SELECT public.expire_mission_time_changes(); $$
);
