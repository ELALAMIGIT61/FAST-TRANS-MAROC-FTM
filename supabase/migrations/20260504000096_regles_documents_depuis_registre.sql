-- =============================================================================
-- Migration 096 : registre des documents du chauffeur, etape 1b
-- Les regles lisent le registre des documents (migration 095) :
--   - liste des documents obligatoires et fonction « dossier complet » ;
--   - « dossier valide » (drivers.is_verified) n'est plus calcule a partir des
--     4 colonnes : il est tenu a jour a partir du registre ; protege ;
--   - passage « Disponible », document expire (et blocage de 7 h), rappels
--     d'expiration : lus dans le registre ;
--   - document obligatoire qui n'est plus verifie : chauffeur « Hors service ».
-- Inchanges : ecritures des 4 documents (fiche du chauffeur, recopie 095),
-- application, envoi des missions (lit « dossier valide »).
-- Fiche de travail « Registre des documents, etape 1b », version 1 du 14/12/2026.
-- =============================================================================

-- 1. Documents obligatoires et dossier complet ------------------------------
CREATE OR REPLACE FUNCTION public.driver_required_document_types()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Lots 2 et 3 : ajouter ici les nouveaux documents obligatoires
  SELECT ARRAY['driver_license', 'vehicle_registration', 'insurance', 'technical_inspection'];
$function$;

CREATE OR REPLACE FUNCTION public.driver_documents_complete(p_driver_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT NOT EXISTS (
    SELECT 1 FROM unnest(public.driver_required_document_types()) AS t(document_type)
     WHERE NOT EXISTS (
       SELECT 1 FROM driver_documents dd
        WHERE dd.driver_id = p_driver_id
          AND dd.document_type = t.document_type
          AND dd.status = 'verified'));
$function$;

-- 2. « Dossier valide » tenu a jour a partir du registre ---------------------
-- (rejouable : seulement si la colonne est encore calculee ; retire le calcul
-- de secours laisse par un retour arriere)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.drivers'::regclass
              AND attname = 'is_verified' AND attgenerated = 's') THEN
    ALTER TABLE public.drivers ALTER COLUMN is_verified DROP EXPRESSION;
  END IF;
END $$;
DROP TRIGGER IF EXISTS zz_compute_driver_is_verified ON public.drivers;
DROP FUNCTION IF EXISTS public.compute_driver_is_verified();
ALTER TABLE public.drivers ALTER COLUMN is_verified SET DEFAULT false;

CREATE OR REPLACE FUNCTION public.refresh_driver_dossier()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_driver uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.driver_id ELSE NEW.driver_id END;
  v_ok     boolean;
BEGIN
  -- Pas de rattrapage d'erreur : « dossier valide » doit toujours etre juste
  v_ok := public.driver_documents_complete(v_driver);
  -- Seulement si quelque chose change (pas de boucle avec la recopie 095)
  UPDATE public.drivers
     SET is_verified  = v_ok,
         is_available = CASE WHEN v_ok THEN is_available ELSE false END
   WHERE id = v_driver
     AND (is_verified IS DISTINCT FROM v_ok OR (NOT v_ok AND is_available));
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS refresh_driver_dossier ON public.driver_documents;
CREATE TRIGGER refresh_driver_dossier
  AFTER INSERT OR UPDATE OF status, document_type OR DELETE ON public.driver_documents
  FOR EACH ROW EXECUTE FUNCTION public.refresh_driver_dossier();

-- Mise a niveau des valeurs actuelles (aucun changement attendu)
UPDATE public.drivers d
   SET is_verified = public.driver_documents_complete(d.id)
 WHERE d.is_verified IS DISTINCT FROM public.driver_documents_complete(d.id);

-- 3. Rappels d'expiration a partir du registre --------------------------------
CREATE OR REPLACE FUNCTION public.sync_document_reminders_from_registry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.upsert_document_reminder(OLD.driver_id, OLD.document_type, NULL);
  ELSE
    PERFORM public.upsert_document_reminder(NEW.driver_id, NEW.document_type, NEW.expiry_date);
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS sync_document_reminders ON public.drivers;
DROP TRIGGER IF EXISTS sync_document_reminders_from_registry ON public.driver_documents;
CREATE TRIGGER sync_document_reminders_from_registry
  AFTER INSERT OR UPDATE OF expiry_date OR DELETE ON public.driver_documents
  FOR EACH ROW EXECUTE FUNCTION public.sync_document_reminders_from_registry();

-- 4. Regles lues dans le registre ---------------------------------------------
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
$function$;

CREATE OR REPLACE FUNCTION public.driver_has_expired_documents(p_driver_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Migration 096 : dates lues dans le registre des documents
  SELECT EXISTS (
           SELECT 1 FROM driver_documents dd
            WHERE dd.driver_id = p_driver_id
              AND dd.expiry_date IS NOT NULL
              AND dd.expiry_date < CURRENT_DATE)
      OR EXISTS (
           -- Visite technique exigee 5 ans apres la 1re mise en circulation
           SELECT 1 FROM driver_documents cg
            WHERE cg.driver_id = p_driver_id
              AND cg.document_type = 'vehicle_registration'
              AND cg.first_service_date IS NOT NULL
              AND cg.first_service_date < (CURRENT_DATE - INTERVAL '5 years')
              AND NOT EXISTS (
                    SELECT 1 FROM driver_documents vt
                     WHERE vt.driver_id = p_driver_id
                       AND vt.document_type = 'technical_inspection'
                       AND vt.expiry_date IS NOT NULL
                       AND vt.expiry_date >= CURRENT_DATE));
$function$;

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

-- 5. Droits : fonctions internes au serveur ------------------------------------
REVOKE EXECUTE ON FUNCTION public.driver_required_document_types() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.driver_documents_complete(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.refresh_driver_dossier() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.sync_document_reminders_from_registry() FROM PUBLIC, anon, authenticated;
