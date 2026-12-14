-- =============================================================================
-- Migration 098 : documents du chauffeur, lot 2, etape 2b (partie serveur)
--   - le permis s'ecrit directement dans le registre (recto et verso) ; la
--     recopie depuis la fiche du chauffeur s'arrete pour lui ;
--   - CIN, permis recto et verso, selfies deviennent obligatoires (Q26) : le
--     dossier n'est complet que si chaque document obligatoire est verifie ET a
--     toutes ses faces (Q27 : l'ancienne photo du permis ne suffit plus) ;
--   - « dossier valide » recalcule pour tous les chauffeurs ; un chauffeur dont
--     le dossier n'est plus complet passe « Hors service » ;
--   - lecture des documents : faces manquantes et documents absents indiques.
-- Fiche de travail « Documents du chauffeur, lot 2 », etape 2b.
-- =============================================================================

-- 1. Documents du registre et documents obligatoires ---------------------------
CREATE OR REPLACE FUNCTION public.driver_registry_document_types()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Documents ecrits directement dans le registre (pas de recopie depuis la fiche).
  -- Lot 3 : documents du vehicule.
  SELECT ARRAY['cin', 'driver_license', 'selfies'];
$function$;

CREATE OR REPLACE FUNCTION public.driver_required_document_types()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Lot 3 : ajouter ici les nouveaux documents obligatoires du vehicule
  SELECT ARRAY['cin', 'driver_license', 'selfies', 'vehicle_registration', 'insurance', 'technical_inspection'];
$function$;

-- Faces exigees : toutes les faces pour les documents du registre ; aucune
-- exigence de face pour les documents encore recopies depuis la fiche (lot 3).
CREATE OR REPLACE FUNCTION public.document_required_sides(p_document_type text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN p_document_type = ANY (public.driver_registry_document_types())
              THEN public.document_type_sides(p_document_type)
              ELSE ARRAY[]::text[] END;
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
          AND dd.status = 'verified'
          -- 098 : toutes les faces exigees sont presentes
          AND NOT EXISTS (
                SELECT 1 FROM unnest(public.document_required_sides(dd.document_type)) AS s(side)
                 WHERE NOT EXISTS (SELECT 1 FROM driver_document_files f
                                    WHERE f.document_id = dd.id AND f.side = s.side))));
$function$;

-- 2. Les faces comptent aussi : mise a jour du dossier quand une face change --------
CREATE OR REPLACE FUNCTION public.refresh_driver_dossier_from_file()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_driver uuid;
  v_ok     boolean;
BEGIN
  SELECT driver_id INTO v_driver FROM public.driver_documents
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.document_id ELSE NEW.document_id END;
  IF v_driver IS NULL THEN
    RETURN NULL;
  END IF;
  v_ok := public.driver_documents_complete(v_driver);
  UPDATE public.drivers
     SET is_verified  = v_ok,
         is_available = CASE WHEN v_ok THEN is_available ELSE false END
   WHERE id = v_driver
     AND (is_verified IS DISTINCT FROM v_ok OR (NOT v_ok AND is_available));
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS refresh_driver_dossier_from_file ON public.driver_document_files;
CREATE TRIGGER refresh_driver_dossier_from_file
  AFTER INSERT OR DELETE ON public.driver_document_files
  FOR EACH ROW EXECUTE FUNCTION public.refresh_driver_dossier_from_file();

-- 3. Permis : plus de recopie depuis la fiche ; protections -------------------------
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

  -- 1ter. Date de naissance : seulement par la fonction de la CIN (097)
  IF NEW.birth_date IS DISTINCT FROM OLD.birth_date THEN
    RAISE EXCEPTION 'validation_interdite: la date de naissance se modifie avec la carte d''identité' USING ERRCODE = '42501';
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
  -- (098 : le permis est suivi dans le registre ; voir refresh_driver_dossier)
  IF NEW.insurance_verified IS DISTINCT FROM 'verified'
     OR NEW.vehicle_registration_verified IS DISTINCT FROM 'verified'
     OR NEW.technical_inspection_verified IS DISTINCT FROM 'verified' THEN
    NEW.is_available := false;
  END IF;

  RETURN NEW;
END;
$function$;

-- 4. Lecture des documents : faces manquantes, documents absents --------------------
CREATE OR REPLACE FUNCTION public.driver_documents_json(p_driver_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'driver_id', d.id, 'full_name', p.full_name, 'phone_number', p.phone_number,
    'birth_date', d.birth_date, 'activity_cities', to_jsonb(d.activity_cities),
    'vehicle_category', d.vehicle_category, 'vehicle_brand', d.vehicle_brand, 'vehicle_model', d.vehicle_model,
    'license_plate', d.license_plate, 'vehicle_capacity_kg', d.vehicle_capacity_kg,
    'is_verified', d.is_verified,
    'required_types', to_jsonb(public.driver_required_document_types()),
    'missing_types', to_jsonb(ARRAY(
       SELECT t FROM unnest(public.driver_required_document_types()) t
        WHERE NOT EXISTS (SELECT 1 FROM driver_documents x WHERE x.driver_id = d.id AND x.document_type = t))), 'is_available', d.is_available, 'created_at', d.created_at,
    'documents', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'document_type', dd.document_type, 'document_number', dd.document_number,
               'expiry_date', dd.expiry_date, 'first_service_date', dd.first_service_date,
               'status', dd.status, 'rejection_reason', dd.rejection_reason, 'updated_at', dd.updated_at,
               'in_registry', dd.document_type = ANY (public.driver_registry_document_types()),
               'required', dd.document_type = ANY (public.driver_required_document_types()),
               'missing_sides', to_jsonb(ARRAY(
                  SELECT s FROM unnest(public.document_required_sides(dd.document_type)) s
                   WHERE NOT EXISTS (SELECT 1 FROM driver_document_files f2
                                      WHERE f2.document_id = dd.id AND f2.side = s))),
               'files', coalesce((SELECT jsonb_agg(jsonb_build_object('side', f.side, 'file', f.file_url) ORDER BY f.side)
                                    FROM driver_document_files f WHERE f.document_id = dd.id), '[]'::jsonb))
             ORDER BY dd.document_type)
        FROM driver_documents dd WHERE dd.driver_id = d.id), '[]'::jsonb))
  FROM drivers d JOIN profiles p ON p.id = d.profile_id
  WHERE d.id = p_driver_id;
$function$;

-- 5. « Dossier valide » recalcule pour tous les chauffeurs ----------------------------
UPDATE public.drivers d
   SET is_verified  = public.driver_documents_complete(d.id),
       is_available = d.is_available AND public.driver_documents_complete(d.id)
 WHERE d.is_verified IS DISTINCT FROM public.driver_documents_complete(d.id)
    OR (d.is_available AND NOT public.driver_documents_complete(d.id));

-- 6. Droits -------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.document_required_sides(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.refresh_driver_dossier_from_file() FROM PUBLIC, anon, authenticated;
