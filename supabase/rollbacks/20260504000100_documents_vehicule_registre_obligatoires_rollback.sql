-- Retour arriere de la migration 100 (lot 3, etape 3b, partie serveur) : carte grise,
-- assurance et visite technique reviennent a la recopie depuis la fiche du chauffeur
-- (recopiees aussitot depuis les colonnes : ce qui a ete envoye depuis la 100 est
-- remplace par le contenu des colonnes) ; photos du vehicule et documents du
-- proprietaire ne sont plus obligatoires ; visite technique 5 ans ; « inscription
-- envoyee » retiree ; « dossier valide » recalcule. Fonctions comme a la migration 099.
DROP FUNCTION IF EXISTS public.driver_submit_registration();
DROP TRIGGER IF EXISTS reset_vehicle_documents_on_change ON public.drivers;
DROP FUNCTION IF EXISTS public.reset_vehicle_documents_on_change();

CREATE OR REPLACE FUNCTION public.driver_registry_document_types()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Documents ecrits directement dans le registre (pas de recopie depuis la fiche).
  -- 099 : photos du vehicule, procuration ou contrat, CIN du proprietaire (nouveaux,
  -- jamais dans la fiche). Etape 3b : carte grise, assurance, visite technique.
  SELECT ARRAY['cin', 'driver_license', 'selfies', 'vehicle_photos', 'owner_authorization', 'owner_cin'];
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
     OR NEW.dossier_validated_at IS DISTINCT FROM OLD.dossier_validated_at THEN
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
  -- (098 : le permis est suivi dans le registre ; voir refresh_driver_dossier)
  IF NEW.insurance_verified IS DISTINCT FROM 'verified'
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
  NEW.birth_date     := NULL;   -- 097 : par la fonction de la CIN seulement
  NEW.first_name     := NULL;   -- 099 : par les fonctions du serveur seulement
  NEW.insurance_third_party := false;
  NEW.not_owner      := false;
  NEW.dossier_validated_at  := NULL;
  NEW.total_missions := 0;
  NEW.total_reviews  := 0;
  NEW.rating_average := 0;
  RETURN NEW;
END;
$function$;


CREATE OR REPLACE FUNCTION public.driver_documents_json(p_driver_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'driver_id', d.id, 'full_name', p.full_name, 'first_name', d.first_name, 'phone_number', p.phone_number,
    'insurance_third_party', d.insurance_third_party, 'not_owner', d.not_owner,
    'dossier_validated_at', d.dossier_validated_at,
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
               'optional_sides', to_jsonb(public.document_optional_sides(dd.document_type)),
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


DROP FUNCTION IF EXISTS public.driver_documents_all_sent(uuid);
DROP FUNCTION IF EXISTS public.driver_required_document_types_for(uuid);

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


DROP TRIGGER IF EXISTS mirror_driver_documents ON public.drivers;
CREATE TRIGGER mirror_driver_documents
  AFTER INSERT OR UPDATE ON public.drivers
  FOR EACH ROW EXECUTE FUNCTION public.mirror_driver_documents_from_driver();

-- Recopie immediate depuis la fiche du chauffeur
DO $$
DECLARE d record;
BEGIN
  FOR d IN SELECT * FROM public.drivers LOOP
    PERFORM public.mirror_driver_document(d.id, 'vehicle_registration', d.vehicle_registration_number,
      d.vehicle_registration_expiry, d.vehicle_first_service_date, d.vehicle_registration_verified,
      d.vehicle_registration_url);
    PERFORM public.mirror_driver_document(d.id, 'insurance', d.insurance_number, d.insurance_expiry,
      NULL, d.insurance_verified, d.insurance_url);
    PERFORM public.mirror_driver_document(d.id, 'technical_inspection', NULL, d.technical_inspection_expiry,
      NULL, d.technical_inspection_verified, d.technical_inspection_url);
  END LOOP;
END $$;

ALTER TABLE public.drivers DROP COLUMN IF EXISTS registration_submitted_at;

UPDATE public.drivers d
   SET is_verified  = public.driver_documents_complete(d.id),
       is_available = d.is_available AND public.driver_documents_complete(d.id)
 WHERE d.is_verified IS DISTINCT FROM public.driver_documents_complete(d.id)
    OR (d.is_available AND NOT public.driver_documents_complete(d.id));
