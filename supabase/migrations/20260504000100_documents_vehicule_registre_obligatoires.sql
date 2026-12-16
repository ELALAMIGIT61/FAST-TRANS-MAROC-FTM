-- =============================================================================
-- Migration 100 : documents du chauffeur, lot 3, etape 3b (partie serveur)
--   - carte grise, assurance et visite technique s'ecrivent directement dans le
--     registre (recopie depuis la fiche du chauffeur arretee) ; carte grise recto
--     et verso (l'ancienne photo ne suffit plus) ; assurance page 1 (page 2
--     facultative) ;
--   - nouveaux documents obligatoires : photos du vehicule (avant, cote) ;
--     procuration ou contrat et CIN du proprietaire si « pas le proprietaire » ;
--   - Q19 : une fois le dossier valide une premiere fois, les photos du vehicule
--     ne bloquent plus les missions ;
--   - Q40 : changer de vehicule retire tous les documents du vehicule (a
--     completer) ;
--   - visite technique exigee 1 an apres la 1re mise en circulation (Q37) ;
--   - « inscription envoyee » (date) : posee par le chauffeur a la derniere etape,
--     seulement si toutes les pieces obligatoires sont jointes ;
--   - « dossier valide » recalcule pour tous les chauffeurs.
-- Fiche de travail « Documents du chauffeur, lot 3 », etape 3b.
-- =============================================================================

-- 1. Fiche du chauffeur : inscription envoyee ----------------------------------
ALTER TABLE public.drivers ADD COLUMN IF NOT EXISTS registration_submitted_at timestamptz;
-- Chauffeurs deja inscrits (au moins une piece du vehicule envoyee avec l'ancienne inscription)
UPDATE public.drivers SET registration_submitted_at = created_at
 WHERE registration_submitted_at IS NULL
   AND (vehicle_registration_url IS NOT NULL OR insurance_url IS NOT NULL OR technical_inspection_url IS NOT NULL);

-- 2. Registre : tous les documents ; recopie arretee ------------------------------
CREATE OR REPLACE FUNCTION public.driver_registry_document_types()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Documents ecrits directement dans le registre (pas de recopie depuis la fiche).
  -- 100 : tous les documents (carte grise, assurance et visite technique comprises).
  SELECT ARRAY['cin', 'driver_license', 'selfies', 'vehicle_registration', 'insurance',
               'technical_inspection', 'vehicle_photos', 'owner_authorization', 'owner_cin'];
$function$;


DROP TRIGGER IF EXISTS mirror_driver_documents ON public.drivers;

-- 3. Documents obligatoires (par chauffeur) et dossier complet --------------------
CREATE OR REPLACE FUNCTION public.driver_required_document_types()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- 100 : documents obligatoires pour tous ; voir aussi driver_required_document_types_for
  SELECT ARRAY['cin', 'driver_license', 'selfies', 'vehicle_registration', 'insurance',
               'technical_inspection', 'vehicle_photos'];
$function$;


-- Q7 : procuration ou contrat et CIN du proprietaire, si « pas le proprietaire »
CREATE OR REPLACE FUNCTION public.driver_required_document_types_for(p_driver_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.driver_required_document_types()
         || CASE WHEN coalesce((SELECT not_owner FROM drivers WHERE id = p_driver_id), false)
                 THEN ARRAY['owner_authorization', 'owner_cin'] ELSE ARRAY[]::text[] END;
$function$;

CREATE OR REPLACE FUNCTION public.driver_documents_complete(p_driver_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT NOT EXISTS (
    SELECT 1 FROM unnest(public.driver_required_document_types_for(p_driver_id)) AS t(document_type)
     -- Q19 (100) : une fois le dossier valide une premiere fois, les photos du
     -- vehicule ne bloquent plus (leur reverification n'arrete pas les missions)
     WHERE NOT (t.document_type = 'vehicle_photos'
                AND (SELECT dossier_validated_at FROM drivers WHERE id = p_driver_id) IS NOT NULL)
       AND NOT EXISTS (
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


-- Toutes les pieces obligatoires jointes (etat indifferent) : verrou de l'envoi
CREATE OR REPLACE FUNCTION public.driver_documents_all_sent(p_driver_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT NOT EXISTS (
    SELECT 1 FROM unnest(public.driver_required_document_types_for(p_driver_id)) AS t(document_type)
     WHERE NOT EXISTS (
       SELECT 1 FROM driver_documents dd
        WHERE dd.driver_id = p_driver_id
          AND dd.document_type = t.document_type
          AND NOT EXISTS (
                SELECT 1 FROM unnest(public.document_required_sides(dd.document_type)) AS s(side)
                 WHERE NOT EXISTS (SELECT 1 FROM driver_document_files f
                                    WHERE f.document_id = dd.id AND f.side = s.side))));
$function$;

-- 4. Visite technique : exigee 1 an apres la 1re mise en circulation (Q37) ;
--    seuls les documents obligatoires du chauffeur comptent -------------------------
CREATE OR REPLACE FUNCTION public.driver_has_expired_documents(p_driver_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Migration 096 : dates lues dans le registre des documents (100 : documents
  -- obligatoires du chauffeur seulement)
  SELECT EXISTS (
           SELECT 1 FROM driver_documents dd
            WHERE dd.driver_id = p_driver_id
              AND dd.document_type = ANY (public.driver_required_document_types_for(p_driver_id))
              AND dd.expiry_date IS NOT NULL
              AND dd.expiry_date < CURRENT_DATE)
      OR EXISTS (
           -- Visite technique exigee 1 an apres la 1re mise en circulation (100, Q37)
           SELECT 1 FROM driver_documents cg
            WHERE cg.driver_id = p_driver_id
              AND cg.document_type = 'vehicle_registration'
              AND cg.first_service_date IS NOT NULL
              AND cg.first_service_date < (CURRENT_DATE - INTERVAL '1 year')
              AND NOT EXISTS (
                    SELECT 1 FROM driver_documents vt
                     WHERE vt.driver_id = p_driver_id
                       AND vt.document_type = 'technical_inspection'
                       AND vt.expiry_date IS NOT NULL
                       AND vt.expiry_date >= CURRENT_DATE));
$function$;


-- 5. Q40 : changer de vehicule retire les documents du vehicule ----------------
CREATE OR REPLACE FUNCTION public.reset_vehicle_documents_on_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Seulement un vehicule deja renseigne (pas la 1re saisie de l'inscription)
  IF OLD.vehicle_category IS NOT NULL AND (
       NEW.vehicle_category IS DISTINCT FROM OLD.vehicle_category
       OR NEW.vehicle_brand IS DISTINCT FROM OLD.vehicle_brand
       OR NEW.vehicle_model IS DISTINCT FROM OLD.vehicle_model
       OR NEW.license_plate IS DISTINCT FROM OLD.license_plate
       OR NEW.vehicle_capacity_kg IS DISTINCT FROM OLD.vehicle_capacity_kg) THEN
    DELETE FROM public.driver_documents
     WHERE driver_id = NEW.id
       AND document_type IN ('vehicle_registration', 'insurance', 'technical_inspection',
                             'vehicle_photos', 'owner_authorization', 'owner_cin');
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS reset_vehicle_documents_on_change ON public.drivers;
CREATE TRIGGER reset_vehicle_documents_on_change
  AFTER UPDATE OF vehicle_category, vehicle_brand, vehicle_model, license_plate, vehicle_capacity_kg
  ON public.drivers
  FOR EACH ROW EXECUTE FUNCTION public.reset_vehicle_documents_on_change();

-- 6. Envoi de l'inscription (verrou : toutes les pieces obligatoires jointes) ------
CREATE OR REPLACE FUNCTION public.driver_submit_registration()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_driver uuid := public.my_driver_id();
BEGIN
  IF v_driver IS NULL THEN
    RAISE EXCEPTION 'chauffeur_introuvable: Fiche du chauffeur introuvable.';
  END IF;
  IF (SELECT vehicle_category FROM public.drivers WHERE id = v_driver) IS NULL THEN
    RAISE EXCEPTION 'inscription_incomplete: Indiquez d''abord votre véhicule.';
  END IF;
  IF NOT public.driver_documents_all_sent(v_driver) THEN
    RAISE EXCEPTION 'inscription_incomplete: Il manque des pièces : envoyez toutes les pièces demandées.';
  END IF;
  UPDATE public.drivers SET registration_submitted_at = coalesce(registration_submitted_at, now())
   WHERE id = v_driver;
  RETURN jsonb_build_object('submitted', true);
END;
$function$;

-- 7. Protections : statuts des anciennes colonnes sans effet ; date d'envoi -------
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
  NEW.registration_submitted_at := NULL;   -- 100 : par la fonction d'envoi seulement
  NEW.total_missions := 0;
  NEW.total_reviews  := 0;
  NEW.rating_average := 0;
  RETURN NEW;
END;
$function$;


-- 8. Lecture des documents : obligatoires du chauffeur, envoi ----------------------
CREATE OR REPLACE FUNCTION public.driver_documents_json(p_driver_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'driver_id', d.id, 'full_name', p.full_name, 'first_name', d.first_name, 'phone_number', p.phone_number,
    'insurance_third_party', d.insurance_third_party, 'not_owner', d.not_owner,
    'dossier_validated_at', d.dossier_validated_at, 'registration_submitted_at', d.registration_submitted_at,
    'all_sent', public.driver_documents_all_sent(d.id),
    'birth_date', d.birth_date, 'activity_cities', to_jsonb(d.activity_cities),
    'vehicle_category', d.vehicle_category, 'vehicle_brand', d.vehicle_brand, 'vehicle_model', d.vehicle_model,
    'license_plate', d.license_plate, 'vehicle_capacity_kg', d.vehicle_capacity_kg,
    'is_verified', d.is_verified,
    'required_types', to_jsonb(public.driver_required_document_types_for(d.id)),
    'missing_types', to_jsonb(ARRAY(
       SELECT t FROM unnest(public.driver_required_document_types_for(d.id)) t
        WHERE NOT EXISTS (SELECT 1 FROM driver_documents x WHERE x.driver_id = d.id AND x.document_type = t))), 'is_available', d.is_available, 'created_at', d.created_at,
    'documents', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'document_type', dd.document_type, 'document_number', dd.document_number,
               'expiry_date', dd.expiry_date, 'first_service_date', dd.first_service_date,
               'status', dd.status, 'rejection_reason', dd.rejection_reason, 'updated_at', dd.updated_at,
               'in_registry', dd.document_type = ANY (public.driver_registry_document_types()),
               'required', dd.document_type = ANY (public.driver_required_document_types_for(d.id)),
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


-- 9. « Dossier valide » recalcule pour tous les chauffeurs -------------------------
UPDATE public.drivers d
   SET is_verified  = public.driver_documents_complete(d.id),
       is_available = d.is_available AND public.driver_documents_complete(d.id)
 WHERE d.is_verified IS DISTINCT FROM public.driver_documents_complete(d.id)
    OR (d.is_available AND NOT public.driver_documents_complete(d.id));

-- 10. Droits --------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.driver_required_document_types_for(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.driver_documents_all_sent(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.reset_vehicle_documents_on_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.driver_submit_registration() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_submit_registration() TO authenticated;
