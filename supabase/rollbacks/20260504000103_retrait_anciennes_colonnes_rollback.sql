-- Retour arriere de la migration 103 : remet les 16 colonnes et leurs donnees
-- (depuis l'archive), les regles et les fonctions telles qu'apres la migration 102.
BEGIN;

ALTER TABLE public.drivers
  ADD COLUMN driver_license_number character varying(50),
  ADD COLUMN driver_license_expiry date,
  ADD COLUMN driver_license_verified verification_status DEFAULT 'pending'::verification_status,
  ADD COLUMN vehicle_registration_number character varying(50),
  ADD COLUMN vehicle_registration_verified verification_status DEFAULT 'pending'::verification_status,
  ADD COLUMN insurance_number character varying(50),
  ADD COLUMN insurance_expiry date,
  ADD COLUMN insurance_verified verification_status DEFAULT 'pending'::verification_status,
  ADD COLUMN technical_inspection_expiry date,
  ADD COLUMN technical_inspection_verified verification_status DEFAULT 'pending'::verification_status,
  ADD COLUMN driver_license_url text,
  ADD COLUMN vehicle_registration_url text,
  ADD COLUMN insurance_url text,
  ADD COLUMN technical_inspection_url text,
  ADD COLUMN vehicle_registration_expiry date,
  ADD COLUMN vehicle_first_service_date date;

UPDATE public.drivers d SET
  driver_license_number = a.driver_license_number,
  driver_license_expiry = a.driver_license_expiry,
  driver_license_verified = a.driver_license_verified,
  vehicle_registration_number = a.vehicle_registration_number,
  vehicle_registration_verified = a.vehicle_registration_verified,
  insurance_number = a.insurance_number,
  insurance_expiry = a.insurance_expiry,
  insurance_verified = a.insurance_verified,
  technical_inspection_expiry = a.technical_inspection_expiry,
  technical_inspection_verified = a.technical_inspection_verified,
  driver_license_url = a.driver_license_url,
  vehicle_registration_url = a.vehicle_registration_url,
  insurance_url = a.insurance_url,
  technical_inspection_url = a.technical_inspection_url,
  vehicle_registration_expiry = a.vehicle_registration_expiry,
  vehicle_first_service_date = a.vehicle_first_service_date
  FROM public.drivers_anciennes_colonnes_archive a
 WHERE a.driver_id = d.id;

ALTER TABLE public.drivers ADD CONSTRAINT drivers_driver_license_number_key UNIQUE (driver_license_number);
ALTER TABLE public.drivers ADD CONSTRAINT drivers_vehicle_registration_number_key UNIQUE (vehicle_registration_number);

CREATE OR REPLACE FUNCTION public.mirror_driver_document(p_driver_id uuid, p_type text, p_number text, p_expiry date, p_first_service date, p_status verification_status, p_url text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_doc uuid;
BEGIN
  INSERT INTO public.driver_documents (driver_id, document_type, document_number, expiry_date,
                                       first_service_date, status)
  VALUES (p_driver_id, p_type, p_number, p_expiry, p_first_service, coalesce(p_status, 'pending'))
  ON CONFLICT (driver_id, document_type) DO UPDATE SET
    document_number    = EXCLUDED.document_number,
    expiry_date        = EXCLUDED.expiry_date,
    first_service_date = EXCLUDED.first_service_date,
    rejection_reason   = CASE WHEN EXCLUDED.status = 'rejected' THEN public.driver_documents.rejection_reason END,
    status             = EXCLUDED.status,
    updated_at         = now()
  WHERE (public.driver_documents.document_number, public.driver_documents.expiry_date,
         public.driver_documents.first_service_date, public.driver_documents.status)
        IS DISTINCT FROM (EXCLUDED.document_number, EXCLUDED.expiry_date,
                          EXCLUDED.first_service_date, EXCLUDED.status);

  SELECT id INTO v_doc FROM public.driver_documents WHERE driver_id = p_driver_id AND document_type = p_type;
  IF p_url IS NULL OR p_url = '' THEN
    DELETE FROM public.driver_document_files WHERE document_id = v_doc AND side = 'unique';
  ELSE
    INSERT INTO public.driver_document_files (document_id, side, file_url)
    VALUES (v_doc, 'unique', p_url)
    ON CONFLICT (document_id, side) DO UPDATE SET file_url = EXCLUDED.file_url, updated_at = now()
    WHERE public.driver_document_files.file_url IS DISTINCT FROM EXCLUDED.file_url;
  END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.mirror_driver_documents_from_driver()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Migration 098 : le permis s'ecrit directement dans le registre (plus de recopie)
  PERFORM public.mirror_driver_document(NEW.id, 'vehicle_registration', NEW.vehicle_registration_number,
    NEW.vehicle_registration_expiry, NEW.vehicle_first_service_date, NEW.vehicle_registration_verified,
    NEW.vehicle_registration_url);
  PERFORM public.mirror_driver_document(NEW.id, 'insurance', NEW.insurance_number,
    NEW.insurance_expiry, NULL, NEW.insurance_verified, NEW.insurance_url);
  PERFORM public.mirror_driver_document(NEW.id, 'technical_inspection', NULL,
    NEW.technical_inspection_expiry, NULL, NEW.technical_inspection_verified, NEW.technical_inspection_url);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'mirror_driver_documents_from_driver: registre non mis a jour (%)', SQLERRM;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sync_document_reminders()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.driver_license_expiry IS DISTINCT FROM OLD.driver_license_expiry THEN
    PERFORM public.upsert_document_reminder(NEW.id, 'driver_license', NEW.driver_license_expiry);
  END IF;
  IF TG_OP = 'INSERT' OR NEW.vehicle_registration_expiry IS DISTINCT FROM OLD.vehicle_registration_expiry THEN
    PERFORM public.upsert_document_reminder(NEW.id, 'vehicle_registration', NEW.vehicle_registration_expiry);
  END IF;
  IF TG_OP = 'INSERT' OR NEW.insurance_expiry IS DISTINCT FROM OLD.insurance_expiry THEN
    PERFORM public.upsert_document_reminder(NEW.id, 'insurance', NEW.insurance_expiry);
  END IF;
  IF TG_OP = 'INSERT' OR NEW.technical_inspection_expiry IS DISTINCT FROM OLD.technical_inspection_expiry THEN
    PERFORM public.upsert_document_reminder(NEW.id, 'technical_inspection', NEW.technical_inspection_expiry);
  END IF;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.insurance_number_requires_validation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF public.get_my_role() = 'admin' THEN
    RETURN NEW;
  END IF;
  IF NEW.insurance_number IS DISTINCT FROM OLD.insurance_number THEN
    NEW.insurance_verified := 'pending';
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.control_driver_availability()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_balance numeric;
  v_minimum numeric;
BEGIN
  IF NOT (OLD.is_available = false AND NEW.is_available = true) THEN
    RETURN NEW;
  END IF;

  -- Systeme (CRON, service, SQL Editor) : aucun utilisateur connecte.
  -- current_user est inutilisable ici (SECURITY DEFINER => proprietaire).
  -- Un appel anon n'a pas d'identite mais ne passe pas la RLS UPDATE.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF public.get_my_role() = 'admin' THEN
    RETURN NEW;
  END IF;

  -- Aucune date modifiee dans la meme operation (ce trigger passe avant
  -- protect_driver_verification_fields, qui remet le document en attente)
  IF NEW.driver_license_expiry IS DISTINCT FROM OLD.driver_license_expiry
     OR NEW.insurance_expiry IS DISTINCT FROM OLD.insurance_expiry
     OR NEW.vehicle_registration_expiry IS DISTINCT FROM OLD.vehicle_registration_expiry
     OR NEW.vehicle_first_service_date IS DISTINCT FROM OLD.vehicle_first_service_date
     OR NEW.technical_inspection_expiry IS DISTINCT FROM OLD.technical_inspection_expiry THEN
    RAISE EXCEPTION 'indisponibilite_validation: une date de document vient d''être modifiée, attendez la validation de l''administrateur' USING ERRCODE = '42501';
  END IF;

  -- Aucune information du vehicule modifiee dans la meme operation (044)
  IF NEW.vehicle_category IS DISTINCT FROM OLD.vehicle_category
     OR NEW.vehicle_brand IS DISTINCT FROM OLD.vehicle_brand
     OR NEW.vehicle_model IS DISTINCT FROM OLD.vehicle_model
     OR NEW.license_plate IS DISTINCT FROM OLD.license_plate
     OR NEW.vehicle_capacity_kg IS DISTINCT FROM OLD.vehicle_capacity_kg
     OR NEW.vehicle_registration_number IS DISTINCT FROM OLD.vehicle_registration_number THEN
    RAISE EXCEPTION 'indisponibilite_validation: les informations du véhicule viennent d''être modifiées, attendez la validation de l''administrateur' USING ERRCODE = '42501';
  END IF;

  -- Tous les documents obligatoires doivent etre valides par l'administrateur
  -- (migration 096 : lu dans le registre des documents)
  IF NOT public.driver_documents_complete(NEW.id) THEN
    RAISE EXCEPTION 'indisponibilite_validation: un document est en attente de validation ou refusé, attendez la validation de l''administrateur' USING ERRCODE = '42501';
  END IF;

  -- Aucun document expire (dates inchangees : la ligne existante fait foi)
  IF public.driver_has_expired_documents(NEW.id) THEN
    RAISE EXCEPTION 'indisponibilite_documents: un document est expiré, mettez vos documents à jour avant de redevenir disponible' USING ERRCODE = '42501';
  END IF;

  -- Solde disponible suffisant (migration 074 ; absence de wallet toleree)
  v_balance := public.driver_available_balance(NEW.id);
  v_minimum := public.driver_minimum_balance(NEW.id);

  IF v_balance IS NOT NULL AND v_balance < v_minimum THEN
    RAISE EXCEPTION 'indisponibilite_solde: solde disponible insuffisant (% DH, commissions à venir déduites ; minimum % DH), rechargez votre wallet avant de redevenir disponible',
      trim_scale(round(v_balance, 2)), trim_scale(v_minimum) USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.protect_driver_verification_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Systeme (non-utilisateur) et admin : aucune restriction
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF public.get_my_role() = 'admin' THEN
    RETURN NEW;
  END IF;

  -- 1. Statuts : seul le passage vers 'pending' est autorise (NULL interdit)
  IF NEW.driver_license_verified IS DISTINCT FROM OLD.driver_license_verified
     AND NEW.driver_license_verified IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'validation_interdite: seul un administrateur peut valider ou rejeter un document (permis)' USING ERRCODE = '42501';
  END IF;
  IF NEW.insurance_verified IS DISTINCT FROM OLD.insurance_verified
     AND NEW.insurance_verified IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'validation_interdite: seul un administrateur peut valider ou rejeter un document (assurance)' USING ERRCODE = '42501';
  END IF;
  IF NEW.vehicle_registration_verified IS DISTINCT FROM OLD.vehicle_registration_verified
     AND NEW.vehicle_registration_verified IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'validation_interdite: seul un administrateur peut valider ou rejeter un document (carte grise)' USING ERRCODE = '42501';
  END IF;
  IF NEW.technical_inspection_verified IS DISTINCT FROM OLD.technical_inspection_verified
     AND NEW.technical_inspection_verified IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'validation_interdite: seul un administrateur peut valider ou rejeter un document (visite technique)' USING ERRCODE = '42501';
  END IF;

  -- 1bis. « Dossier valide » : tenu a jour par le serveur seulement (096)
  IF NEW.is_verified IS DISTINCT FROM OLD.is_verified THEN
    RAISE EXCEPTION 'validation_interdite: le dossier validé est calculé par le serveur' USING ERRCODE = '42501';
  END IF;

  -- 1ter. Date de naissance : seulement par la fonction de la CIN (097)
  IF NEW.birth_date IS DISTINCT FROM OLD.birth_date THEN
    RAISE EXCEPTION 'validation_interdite: la date de naissance se modifie avec la carte d''identité' USING ERRCODE = '42501';
  END IF;

  -- 1quater. Prenom, cases du vehicule, date de premiere validation : seulement par
  -- les fonctions du serveur (099)
  IF NEW.first_name IS DISTINCT FROM OLD.first_name
     OR NEW.insurance_third_party IS DISTINCT FROM OLD.insurance_third_party
     OR NEW.not_owner IS DISTINCT FROM OLD.not_owner
     OR NEW.dossier_validated_at IS DISTINCT FROM OLD.dossier_validated_at
     OR NEW.registration_submitted_at IS DISTINCT FROM OLD.registration_submitted_at THEN
    RAISE EXCEPTION 'validation_interdite: ces informations se modifient depuis « Mes documents »' USING ERRCODE = '42501';
  END IF;

  -- 2. Dates : toute modification remet le document concerne en attente
  IF NEW.driver_license_expiry IS DISTINCT FROM OLD.driver_license_expiry THEN
    NEW.driver_license_verified := 'pending';
  END IF;
  IF NEW.insurance_expiry IS DISTINCT FROM OLD.insurance_expiry THEN
    NEW.insurance_verified := 'pending';
  END IF;
  IF NEW.vehicle_registration_expiry IS DISTINCT FROM OLD.vehicle_registration_expiry
     OR NEW.vehicle_first_service_date IS DISTINCT FROM OLD.vehicle_first_service_date THEN
    NEW.vehicle_registration_verified := 'pending';
  END IF;

  -- 2bis. Vehicule (044) : tout changement remet la carte grise en attente
  IF NEW.vehicle_category IS DISTINCT FROM OLD.vehicle_category
     OR NEW.vehicle_brand IS DISTINCT FROM OLD.vehicle_brand
     OR NEW.vehicle_model IS DISTINCT FROM OLD.vehicle_model
     OR NEW.license_plate IS DISTINCT FROM OLD.license_plate
     OR NEW.vehicle_capacity_kg IS DISTINCT FROM OLD.vehicle_capacity_kg
     OR NEW.vehicle_registration_number IS DISTINCT FROM OLD.vehicle_registration_number THEN
    NEW.vehicle_registration_verified := 'pending';
  END IF;
  IF NEW.technical_inspection_expiry IS DISTINCT FROM OLD.technical_inspection_expiry THEN
    NEW.technical_inspection_verified := 'pending';
  END IF;

  -- 2ter. Statistiques (045) : note, nombre d'avis et nombre de missions ne
  -- sont modifiables que par les automatismes de la base (triggers sur
  -- missions : fin de mission, notation), jamais directement par l'utilisateur.
  -- pg_trigger_depth() = 1 : modification directe (pas issue d'un autre trigger).
  IF pg_trigger_depth() = 1 AND (
       NEW.rating_average IS DISTINCT FROM OLD.rating_average
       OR NEW.total_reviews IS DISTINCT FROM OLD.total_reviews
       OR NEW.total_missions IS DISTINCT FROM OLD.total_missions) THEN
    RAISE EXCEPTION 'statistiques_protegees: la note, le nombre d''avis et le nombre de missions sont calcules automatiquement' USING ERRCODE = '42501';
  END IF;

  -- 3. Document non valide : chauffeur rendu indisponible (C.2)
  -- (100 : tous les documents sont suivis dans le registre ; voir
  -- refresh_driver_dossier_for ; les anciennes colonnes ne comptent plus)

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.protect_driver_insert_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Migration 096 : « dossier valide » part toujours de « non » ; le registre
  -- le met a jour juste apres la creation du chauffeur.
  NEW.is_verified := false;

  -- Systeme (non-utilisateur) et admin : aucune restriction
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF public.get_my_role() = 'admin' THEN
    RETURN NEW;
  END IF;

  NEW.driver_license_verified       := 'pending';
  NEW.vehicle_registration_verified := 'pending';
  NEW.insurance_verified            := 'pending';
  NEW.technical_inspection_verified := 'pending';
  NEW.is_available   := false;
  NEW.birth_date     := NULL;   -- 097 : par la fonction de la CIN seulement
  NEW.first_name     := NULL;   -- 099 : par les fonctions du serveur seulement
  NEW.insurance_third_party := false;
  NEW.not_owner      := false;
  NEW.dossier_validated_at  := NULL;
  NEW.registration_submitted_at := NULL;   -- 100 : par la fonction d'envoi seulement
  NEW.total_missions := 0;
  NEW.total_reviews  := 0;
  NEW.rating_average := 0;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.admin_set_document_status(p_driver_id uuid, p_document_type text, p_status verification_status)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old  public.verification_status;
  v_was  boolean;
  v_now  boolean;
  v_prof uuid;
  v_doc  uuid;
BEGIN
  -- Migration 097 : documents ranges directement dans le registre
  IF p_document_type = ANY (public.driver_registry_document_types()) THEN
    SELECT dd.id, dd.status, d.is_verified INTO v_doc, v_old, v_was
      FROM public.driver_documents dd JOIN public.drivers d ON d.id = dd.driver_id
     WHERE dd.driver_id = p_driver_id AND dd.document_type = p_document_type
       FOR UPDATE OF dd;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'document_introuvable: Ce document n''a pas encore été envoyé.';
    END IF;
    IF v_old = p_status THEN
      RAISE EXCEPTION 'deja_traite: Ce document a déjà été %.',
        CASE WHEN p_status = 'verified' THEN 'validé' ELSE 'refusé' END;
    END IF;
    UPDATE public.driver_documents
       SET status = p_status,
           rejection_reason = CASE WHEN p_status = 'rejected' THEN rejection_reason END,
           updated_at = now()
     WHERE id = v_doc;
    -- Refus : le chauffeur passe « Hors service » (decision du porteur, 24/11/2026)
    IF p_status = 'rejected' THEN
      UPDATE public.drivers SET is_available = false WHERE id = p_driver_id AND is_available;
    END IF;
    SELECT is_verified, profile_id INTO v_now, v_prof FROM public.drivers WHERE id = p_driver_id;
    RETURN jsonb_build_object('profile_id', v_prof,
                              'is_fully_verified', coalesce(v_now, false),
                              'became_fully_verified', coalesce(v_now, false) AND NOT coalesce(v_was, false));
  END IF;

  IF p_document_type = 'driver_license' THEN
    SELECT driver_license_verified, is_verified INTO v_old, v_was FROM public.drivers WHERE id = p_driver_id FOR UPDATE;
  ELSIF p_document_type = 'vehicle_registration' THEN
    SELECT vehicle_registration_verified, is_verified INTO v_old, v_was FROM public.drivers WHERE id = p_driver_id FOR UPDATE;
  ELSIF p_document_type = 'insurance' THEN
    SELECT insurance_verified, is_verified INTO v_old, v_was FROM public.drivers WHERE id = p_driver_id FOR UPDATE;
  ELSIF p_document_type = 'technical_inspection' THEN
    SELECT technical_inspection_verified, is_verified INTO v_old, v_was FROM public.drivers WHERE id = p_driver_id FOR UPDATE;
  ELSE
    RAISE EXCEPTION 'type_inconnu: Type de document inconnu.';
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'chauffeur_introuvable: Chauffeur introuvable.';
  END IF;
  IF v_old = p_status THEN
    RAISE EXCEPTION 'deja_traite: Ce document a déjà été %.',
      CASE WHEN p_status = 'verified' THEN 'validé' ELSE 'refusé' END;
  END IF;

  UPDATE public.drivers SET
    driver_license_verified       = CASE WHEN p_document_type = 'driver_license'       THEN p_status ELSE driver_license_verified END,
    vehicle_registration_verified = CASE WHEN p_document_type = 'vehicle_registration' THEN p_status ELSE vehicle_registration_verified END,
    insurance_verified            = CASE WHEN p_document_type = 'insurance'            THEN p_status ELSE insurance_verified END,
    technical_inspection_verified = CASE WHEN p_document_type = 'technical_inspection' THEN p_status ELSE technical_inspection_verified END,
    -- Refus : le chauffeur passe « Hors service » (decision du porteur, 24/11/2026)
    is_available                  = CASE WHEN p_status = 'rejected' THEN false ELSE is_available END
   WHERE id = p_driver_id
  RETURNING profile_id INTO v_prof;

  -- Migration 096 : « dossier valide » est mis a jour par le registre, a la fin
  -- de la mise a jour ci-dessus ; on le relit ensuite.
  SELECT is_verified INTO v_now FROM public.drivers WHERE id = p_driver_id;

  RETURN jsonb_build_object('profile_id', v_prof,
                            'is_fully_verified', coalesce(v_now, false),
                            'became_fully_verified', coalesce(v_now, false) AND NOT coalesce(v_was, false));
END;
$function$
;

REVOKE ALL ON FUNCTION public.mirror_driver_document(uuid, text, text, date, date, verification_status, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mirror_driver_documents_from_driver() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.sync_document_reminders() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER protect_driver_insurance_number BEFORE UPDATE ON public.drivers
  FOR EACH ROW EXECUTE FUNCTION public.insurance_number_requires_validation();

DROP TABLE public.drivers_anciennes_colonnes_archive;

COMMIT;
