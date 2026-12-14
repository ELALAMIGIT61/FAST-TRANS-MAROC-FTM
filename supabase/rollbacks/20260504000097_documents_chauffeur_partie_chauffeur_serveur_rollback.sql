-- Retour arriere de la migration 097 (lot 2, etape 2a). Refuse s'il existe un
-- chauffeur sans categorie ou sans plaque (inscription commencee) : a traiter avant.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.drivers WHERE vehicle_category IS NULL OR license_plate IS NULL) THEN
    RAISE EXCEPTION 'retour_impossible: un chauffeur n''a pas encore de vehicule (inscription commencee)';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.admin_document_review_list();
DROP FUNCTION IF EXISTS public.admin_driver_documents(uuid);
DROP FUNCTION IF EXISTS public.my_driver_documents();
DROP FUNCTION IF EXISTS public.driver_documents_json(uuid);
DROP FUNCTION IF EXISTS public.driver_add_document_file(text, text, text);
DROP FUNCTION IF EXISTS public.driver_set_document_info(text, text, date, date);
DROP FUNCTION IF EXISTS public.driver_set_name_and_cities(text, text[]);
DROP FUNCTION IF EXISTS public.driver_start_registration();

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
BEGIN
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
$function$;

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
  IF NEW.driver_license_verified IS DISTINCT FROM 'verified'
     OR NEW.insurance_verified IS DISTINCT FROM 'verified'
     OR NEW.vehicle_registration_verified IS DISTINCT FROM 'verified'
     OR NEW.technical_inspection_verified IS DISTINCT FROM 'verified' THEN
    NEW.is_available := false;
  END IF;

  RETURN NEW;
END;
$function$;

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
  NEW.total_missions := 0;
  NEW.total_reviews  := 0;
  NEW.rating_average := 0;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.document_label(p_document_type text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE p_document_type
    WHEN 'driver_license'       THEN 'Permis de conduire'
    WHEN 'vehicle_registration' THEN 'Carte grise'
    WHEN 'insurance'            THEN 'Assurance'
    WHEN 'technical_inspection' THEN 'Visite technique'
    ELSE p_document_type END;
$function$;

DROP FUNCTION IF EXISTS public.registry_document_pending(uuid, text);
DROP FUNCTION IF EXISTS public.my_driver_id();
DROP FUNCTION IF EXISTS public.document_type_sides(text);
DROP FUNCTION IF EXISTS public.driver_registry_document_types();

-- Documents ranges seulement dans le registre (CIN, selfies) : retires
DELETE FROM public.driver_documents WHERE document_type IN ('cin', 'selfies');

ALTER TABLE public.drivers ALTER COLUMN license_plate SET NOT NULL;
ALTER TABLE public.drivers ALTER COLUMN vehicle_category SET NOT NULL;
ALTER TABLE public.drivers DROP COLUMN IF EXISTS activity_cities;
ALTER TABLE public.drivers DROP COLUMN IF EXISTS birth_date;
