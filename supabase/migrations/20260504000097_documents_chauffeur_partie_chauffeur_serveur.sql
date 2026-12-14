-- =============================================================================
-- Migration 097 : documents du chauffeur, lot 2, etape 2a (serveur seul)
--   - fiche du chauffeur : date de naissance, villes d'activite ; categorie et
--     plaque facultatives a la creation (inscription « la personne d'abord ») ;
--   - documents ranges directement dans le registre : CIN et selfies (le permis
--     les rejoindra a l'etape 2b) ; faces de chaque document ;
--   - fonctions du chauffeur : commencer l'inscription, nom et villes, numero et
--     dates d'un document (CIN : 18 ans au moins), envoi d'une piece, lecture
--     de ses documents ;
--   - fonctions de l'administrateur : validation et refus de tout document du
--     registre, liste des chauffeurs a verifier, detail d'un chauffeur ;
--   - noms des nouveaux documents dans les messages.
-- Rien n'est encore obligatoire : la liste des documents obligatoires ne change
-- pas (etape 2b). Aucun changement visible dans l'application.
-- Fiche de travail « Documents du chauffeur, lot 2 », version 1 du 14/12/2026.
-- =============================================================================

-- 1. Fiche du chauffeur ---------------------------------------------------------
ALTER TABLE public.drivers ADD COLUMN IF NOT EXISTS birth_date date;
ALTER TABLE public.drivers ADD COLUMN IF NOT EXISTS activity_cities text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.drivers ALTER COLUMN vehicle_category DROP NOT NULL;
ALTER TABLE public.drivers ALTER COLUMN license_plate DROP NOT NULL;

-- 2. Types de documents et faces -------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_registry_document_types()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Documents ecrits directement dans le registre (pas de recopie depuis la fiche).
  -- Etape 2b : ajouter 'driver_license' ; lot 3 : documents du vehicule.
  SELECT ARRAY['cin', 'selfies'];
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

-- Chauffeur connecte (ou NULL)
CREATE OR REPLACE FUNCTION public.my_driver_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT d.id FROM drivers d JOIN profiles p ON p.id = d.profile_id
   WHERE p.user_id = auth.uid() AND p.role = 'driver';
$function$;

-- Un document passe « en attente » (motif efface) ; le cree s'il n'existe pas
CREATE OR REPLACE FUNCTION public.registry_document_pending(p_driver_id uuid, p_type text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_doc uuid;
BEGIN
  INSERT INTO public.driver_documents (driver_id, document_type, status)
  VALUES (p_driver_id, p_type, 'pending')
  ON CONFLICT (driver_id, document_type) DO UPDATE
    SET status = 'pending', rejection_reason = NULL, updated_at = now()
  RETURNING id INTO v_doc;
  RETURN v_doc;
END;
$function$;

-- 3. Fonctions du chauffeur ------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_start_registration()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_profile uuid;
  v_driver  uuid;
BEGIN
  SELECT id INTO v_profile FROM public.profiles WHERE user_id = auth.uid() AND role = 'driver';
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'acces_refuse: réservé aux chauffeurs.';
  END IF;
  SELECT id INTO v_driver FROM public.drivers WHERE profile_id = v_profile;
  IF v_driver IS NULL THEN
    INSERT INTO public.drivers (profile_id, is_available) VALUES (v_profile, false)
    RETURNING id INTO v_driver;
  END IF;
  INSERT INTO public.wallet (driver_id, balance, total_earned, total_commissions)
  VALUES (v_driver, 0, 0, 0)
  ON CONFLICT (driver_id) DO NOTHING;
  RETURN v_driver;
END;
$function$;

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

CREATE OR REPLACE FUNCTION public.driver_set_document_info(p_document_type text, p_number text, p_expiry date, p_birth_date date DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_driver uuid := public.my_driver_id();
  v_number text := upper(btrim(coalesce(p_number, '')));
  v_cur    record;
  v_birth  date;
  v_doc    uuid;
  v_change boolean;
BEGIN
  IF v_driver IS NULL THEN
    RAISE EXCEPTION 'chauffeur_introuvable: Fiche du chauffeur introuvable.';
  END IF;
  IF NOT (p_document_type = ANY (public.driver_registry_document_types()))
     OR p_document_type NOT IN ('cin', 'driver_license') THEN
    RAISE EXCEPTION 'type_inconnu: Type de document inconnu.';
  END IF;
  IF v_number = '' OR length(v_number) > 30 THEN
    RAISE EXCEPTION 'numero_invalide: Saisissez le numéro du document.';
  END IF;
  IF p_expiry IS NULL THEN
    RAISE EXCEPTION 'date_invalide: Saisissez la date d''expiration.';
  END IF;
  IF p_document_type = 'cin' THEN
    IF p_birth_date IS NULL OR p_birth_date > current_date THEN
      RAISE EXCEPTION 'date_invalide: Saisissez votre date de naissance.';
    END IF;
    IF p_birth_date > (current_date - interval '18 years')::date THEN
      RAISE EXCEPTION 'age_minimum: Vous devez avoir au moins 18 ans pour vous inscrire comme chauffeur.';
    END IF;
  END IF;

  SELECT document_number, expiry_date INTO v_cur FROM public.driver_documents
   WHERE driver_id = v_driver AND document_type = p_document_type;
  SELECT birth_date INTO v_birth FROM public.drivers WHERE id = v_driver;
  v_change := NOT FOUND OR v_cur.document_number IS DISTINCT FROM v_number
              OR v_cur.expiry_date IS DISTINCT FROM p_expiry
              OR (p_document_type = 'cin' AND v_birth IS DISTINCT FROM p_birth_date);
  IF v_change THEN
    v_doc := public.registry_document_pending(v_driver, p_document_type);
    UPDATE public.driver_documents SET document_number = v_number, expiry_date = p_expiry, updated_at = now()
     WHERE id = v_doc;
    IF p_document_type = 'cin' THEN
      UPDATE public.drivers SET birth_date = p_birth_date WHERE id = v_driver;
    END IF;
  END IF;
  RETURN jsonb_build_object('document_type', p_document_type, 'changed', v_change);
END;
$function$;

CREATE OR REPLACE FUNCTION public.driver_add_document_file(p_document_type text, p_side text, p_path text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_driver uuid := public.my_driver_id();
  v_path   text := btrim(coalesce(p_path, ''));
  v_doc    uuid;
BEGIN
  IF v_driver IS NULL THEN
    RAISE EXCEPTION 'chauffeur_introuvable: Fiche du chauffeur introuvable.';
  END IF;
  IF NOT (p_document_type = ANY (public.driver_registry_document_types())) THEN
    RAISE EXCEPTION 'type_inconnu: Type de document inconnu.';
  END IF;
  IF NOT (p_side = ANY (public.document_type_sides(p_document_type))) THEN
    RAISE EXCEPTION 'face_inconnue: Face de document inconnue.';
  END IF;
  -- Emplacement dans le dossier du chauffeur seulement (espace prive)
  IF v_path NOT LIKE v_driver::text || '/%' OR v_path LIKE '%..%' OR length(v_path) > 200 THEN
    RAISE EXCEPTION 'emplacement_invalide: Emplacement du fichier invalide.';
  END IF;
  v_doc := public.registry_document_pending(v_driver, p_document_type);
  INSERT INTO public.driver_document_files (document_id, side, file_url)
  VALUES (v_doc, p_side, v_path)
  ON CONFLICT (document_id, side) DO UPDATE SET file_url = EXCLUDED.file_url, updated_at = now();
  RETURN jsonb_build_object('document_type', p_document_type, 'side', p_side, 'status', 'pending');
END;
$function$;

-- Lecture des documents (contenu commun au chauffeur et a l'administrateur)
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
    'is_verified', d.is_verified, 'is_available', d.is_available, 'created_at', d.created_at,
    'documents', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'document_type', dd.document_type, 'document_number', dd.document_number,
               'expiry_date', dd.expiry_date, 'first_service_date', dd.first_service_date,
               'status', dd.status, 'rejection_reason', dd.rejection_reason, 'updated_at', dd.updated_at,
               'in_registry', dd.document_type = ANY (public.driver_registry_document_types()),
               'files', coalesce((SELECT jsonb_agg(jsonb_build_object('side', f.side, 'file', f.file_url) ORDER BY f.side)
                                    FROM driver_document_files f WHERE f.document_id = dd.id), '[]'::jsonb))
             ORDER BY dd.document_type)
        FROM driver_documents dd WHERE dd.driver_id = d.id), '[]'::jsonb))
  FROM drivers d JOIN profiles p ON p.id = d.profile_id
  WHERE d.id = p_driver_id;
$function$;

CREATE OR REPLACE FUNCTION public.my_driver_documents()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_driver uuid := public.my_driver_id();
BEGIN
  IF v_driver IS NULL THEN
    RAISE EXCEPTION 'chauffeur_introuvable: Fiche du chauffeur introuvable.';
  END IF;
  RETURN public.driver_documents_json(v_driver);
END;
$function$;

-- 4. Fonctions de l'administrateur -----------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_driver_documents(p_driver_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF public.get_my_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'acces_refuse: opération réservée à l''administrateur.';
  END IF;
  RETURN public.driver_documents_json(p_driver_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_document_review_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF public.get_my_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'acces_refuse: opération réservée à l''administrateur.';
  END IF;
  -- Chauffeurs ayant au moins un document en attente, les plus anciens d'abord
  RETURN coalesce((
    SELECT jsonb_agg(x.j ORDER BY x.created_at)
      FROM (SELECT d.created_at,
                   jsonb_build_object(
                     'driver_id', d.id, 'profile_id', d.profile_id, 'full_name', p.full_name,
                     'phone_number', p.phone_number, 'vehicle_category', d.vehicle_category,
                     'license_plate', d.license_plate, 'created_at', d.created_at,
                     'activity_cities', to_jsonb(d.activity_cities),
                     'statuses', (SELECT jsonb_object_agg(dd.document_type, dd.status)
                                    FROM driver_documents dd WHERE dd.driver_id = d.id)) AS j
              FROM drivers d JOIN profiles p ON p.id = d.profile_id
             WHERE EXISTS (SELECT 1 FROM driver_documents dd
                            WHERE dd.driver_id = d.id AND dd.status = 'pending')) x), '[]'::jsonb);
END;
$function$;

-- 5. Validation, refus, protections, noms ------------------------------------------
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
  NEW.birth_date     := NULL;   -- 097 : par la fonction de la CIN seulement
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
    WHEN 'cin'                  THEN 'Carte d''identité (CIN)'
    WHEN 'selfies'              THEN 'Selfie'
    WHEN 'vehicle_photos'       THEN 'Photos du véhicule'
    WHEN 'owner_authorization'  THEN 'Procuration ou contrat'
    WHEN 'owner_cin'            THEN 'CIN du propriétaire'
    ELSE p_document_type END;
$function$;

-- 6. Droits ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.driver_registry_document_types() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.document_type_sides(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.my_driver_id() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.registry_document_pending(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.driver_documents_json(uuid) FROM PUBLIC, anon, authenticated;
-- Appelables par un utilisateur connecte (controles faits dans chaque fonction)
REVOKE EXECUTE ON FUNCTION public.driver_start_registration() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.driver_set_name_and_cities(text, text[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.driver_set_document_info(text, text, date, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.driver_add_document_file(text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_driver_documents() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_driver_documents(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_document_review_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_start_registration() TO authenticated;
GRANT EXECUTE ON FUNCTION public.driver_set_name_and_cities(text, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.driver_set_document_info(text, text, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.driver_add_document_file(text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_driver_documents() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_driver_documents(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_document_review_list() TO authenticated;
