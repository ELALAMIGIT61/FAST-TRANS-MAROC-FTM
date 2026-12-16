-- Retour arriere de la migration 099 (lot 3, etape 3a, serveur) : prenom, cases du
-- vehicule et date de premiere validation retires de la fiche du chauffeur ; photos
-- du vehicule, procuration et CIN du proprietaire retires du registre (avec leurs
-- faces) ; page 2 de l'assurance retiree ; fonctions remises comme a la migration 098.
DROP FUNCTION IF EXISTS public.driver_set_vehicle_document_info(text, text, date, date);
DROP FUNCTION IF EXISTS public.driver_set_vehicle_options(boolean, boolean);
DROP FUNCTION IF EXISTS public.driver_set_name_and_cities(text, text[], text);

CREATE OR REPLACE FUNCTION public.driver_set_name_and_cities(p_full_name text, p_cities text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_driver  uuid := public.my_driver_id();
  v_name    text := btrim(regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g'));
  v_cities  text[];
  v_old     text;
  v_cin_reset boolean := false;
BEGIN
  IF v_driver IS NULL THEN
    RAISE EXCEPTION 'chauffeur_introuvable: Fiche du chauffeur introuvable.';
  END IF;
  IF length(v_name) < 3 OR length(v_name) > 100 THEN
    RAISE EXCEPTION 'nom_invalide: Saisissez votre nom et votre prénom, comme sur votre CIN.';
  END IF;
  SELECT coalesce(array_agg(DISTINCT c ORDER BY c), '{}') INTO v_cities
    FROM (SELECT btrim(x) AS c FROM unnest(coalesce(p_cities, '{}')) x) s
   WHERE c <> '' AND length(c) <= 60;
  IF cardinality(v_cities) = 0 OR cardinality(v_cities) > 20 THEN
    RAISE EXCEPTION 'villes_invalides: Choisissez au moins une ville d''activité (20 au plus).';
  END IF;

  SELECT p.full_name INTO v_old FROM public.profiles p JOIN public.drivers d ON d.profile_id = p.id WHERE d.id = v_driver;
  IF v_old IS DISTINCT FROM v_name THEN
    UPDATE public.profiles SET full_name = v_name
     WHERE id = (SELECT profile_id FROM public.drivers WHERE id = v_driver);
    -- Q15 : un nom corrige remet la CIN en attente (si elle existe deja)
    IF EXISTS (SELECT 1 FROM public.driver_documents WHERE driver_id = v_driver AND document_type = 'cin') THEN
      PERFORM public.registry_document_pending(v_driver, 'cin');
      v_cin_reset := true;
    END IF;
  END IF;
  UPDATE public.drivers SET activity_cities = v_cities WHERE id = v_driver;
  RETURN jsonb_build_object('full_name', v_name, 'activity_cities', v_cities, 'cin_pending', v_cin_reset);
END;
$function$;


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


DROP FUNCTION IF EXISTS public.refresh_driver_dossier_for(uuid);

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


CREATE OR REPLACE FUNCTION public.document_type_sides(p_document_type text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE p_document_type
    WHEN 'cin'                  THEN ARRAY['recto', 'verso']
    WHEN 'driver_license'       THEN ARRAY['recto', 'verso']
    WHEN 'selfies'              THEN ARRAY['visage', 'avec_cin']
    WHEN 'vehicle_registration' THEN ARRAY['recto', 'verso']
    WHEN 'vehicle_photos'       THEN ARRAY['avant', 'cote']
    WHEN 'owner_cin'            THEN ARRAY['recto', 'verso']
    ELSE ARRAY['unique'] END;
$function$;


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


DROP FUNCTION IF EXISTS public.document_optional_sides(text);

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


-- Donnees ajoutees par 099
DELETE FROM public.driver_documents WHERE document_type IN ('vehicle_photos', 'owner_authorization', 'owner_cin');
DELETE FROM public.driver_document_files WHERE side = 'page2';
ALTER TABLE public.driver_document_files DROP CONSTRAINT IF EXISTS driver_document_files_side_check;
ALTER TABLE public.driver_document_files ADD CONSTRAINT driver_document_files_side_check
  CHECK (side IN ('unique', 'recto', 'verso', 'visage', 'avec_cin', 'avant', 'cote'));
ALTER TABLE public.drivers DROP COLUMN IF EXISTS dossier_validated_at;
ALTER TABLE public.drivers DROP COLUMN IF EXISTS not_owner;
ALTER TABLE public.drivers DROP COLUMN IF EXISTS insurance_third_party;
ALTER TABLE public.drivers DROP COLUMN IF EXISTS first_name;

-- Droits comme apres la migration 098
REVOKE EXECUTE ON FUNCTION public.driver_set_name_and_cities(text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_set_name_and_cities(text, text[]) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.refresh_driver_dossier() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.refresh_driver_dossier_from_file() FROM PUBLIC, anon, authenticated;
