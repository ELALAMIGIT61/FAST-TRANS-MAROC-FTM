-- Migration 103 : documents du chauffeur, lot 5 (etape 5a) : retrait des anciennes colonnes
-- Decisions du porteur du projet : Q55 a Q59 (17 et 18/12/2026).
-- 1. Copie de securite des 16 anciennes colonnes (table d'archive fermee a l'application, Q55)
-- 2. Regles reecrites sans les anciennes colonnes (meme comportement)
-- 3. Regle « numero d'assurance » et 3 fonctions inutiles retirees (Q57)
-- 4. Les 16 colonnes retirees
-- Retour arriere : 20260504000103_retrait_anciennes_colonnes_rollback.sql

-- 1. Archive
CREATE TABLE public.drivers_anciennes_colonnes_archive AS
  SELECT id AS driver_id, driver_license_number, driver_license_expiry, driver_license_verified, vehicle_registration_number, vehicle_registration_verified, insurance_number, insurance_expiry, insurance_verified, technical_inspection_expiry, technical_inspection_verified, driver_license_url, vehicle_registration_url, insurance_url, technical_inspection_url, vehicle_registration_expiry, vehicle_first_service_date, now() AS archived_at
    FROM public.drivers;
ALTER TABLE public.drivers_anciennes_colonnes_archive ADD PRIMARY KEY (driver_id);
ALTER TABLE public.drivers_anciennes_colonnes_archive ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.drivers_anciennes_colonnes_archive FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.drivers_anciennes_colonnes_archive IS
  'Migration 103 : anciennes colonnes des documents du chauffeur, gardees pour le retour arriere (decision Q55 du 17/12/2026). Aucune regle de lecture : fermee a l''application.';

-- 2. Regles reecrites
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

  -- (103 : les dates des documents ne sont plus dans la fiche du chauffeur ;
  -- elles se modifient dans le registre, qui remet le document en attente)

  -- Aucune information du vehicule modifiee dans la meme operation (044)
  IF NEW.vehicle_category IS DISTINCT FROM OLD.vehicle_category
     OR NEW.vehicle_brand IS DISTINCT FROM OLD.vehicle_brand
     OR NEW.vehicle_model IS DISTINCT FROM OLD.vehicle_model
     OR NEW.license_plate IS DISTINCT FROM OLD.license_plate
     OR NEW.vehicle_capacity_kg IS DISTINCT FROM OLD.vehicle_capacity_kg THEN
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

  -- 1. (103) Anciens statuts des documents retires de la fiche : voir le registre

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

  -- 2. et 2bis. (103) Dates et etat des documents : dans le registre seulement ;
  -- un changement de vehicule y remet les documents en attente
  -- (reset_vehicle_documents_on_change)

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

  -- (103) anciens statuts des documents retires de la fiche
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

  -- (103) Anciennes colonnes retirees : tous les documents sont dans le registre
  RAISE EXCEPTION 'type_inconnu: Type de document inconnu.';
END;
$function$
;

-- 3. Regle et fonctions inutiles
DROP TRIGGER IF EXISTS protect_driver_insurance_number ON public.drivers;
DROP FUNCTION public.insurance_number_requires_validation();
DROP FUNCTION public.mirror_driver_documents_from_driver();
DROP FUNCTION public.mirror_driver_document(uuid, text, text, date, date, verification_status, text);
DROP FUNCTION public.sync_document_reminders();

-- 4. Colonnes
ALTER TABLE public.drivers
  DROP COLUMN driver_license_number,
  DROP COLUMN driver_license_expiry,
  DROP COLUMN driver_license_verified,
  DROP COLUMN vehicle_registration_number,
  DROP COLUMN vehicle_registration_verified,
  DROP COLUMN insurance_number,
  DROP COLUMN insurance_expiry,
  DROP COLUMN insurance_verified,
  DROP COLUMN technical_inspection_expiry,
  DROP COLUMN technical_inspection_verified,
  DROP COLUMN driver_license_url,
  DROP COLUMN vehicle_registration_url,
  DROP COLUMN insurance_url,
  DROP COLUMN technical_inspection_url,
  DROP COLUMN vehicle_registration_expiry,
  DROP COLUMN vehicle_first_service_date;
