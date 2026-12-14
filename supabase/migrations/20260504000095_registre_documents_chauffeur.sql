-- Migration 095 — Registre des documents du chauffeur, étape 1a (14/12/2026)
-- Fiche de conception « Documents demandés au chauffeur », version 3 (Q1, Q12, Q13, Q14),
-- et fiche de travail de l'étape 1a. Étape invisible : rien ne change dans l'application.
-- 1. Deux registres : driver_documents (une ligne par document, un seul état) et
--    driver_document_files (une ligne par face ou photo).
-- 2. Recopie des 4 documents actuels (permis, carte grise, assurance, visite technique).
-- 3. Recopie automatique : chaque changement de la fiche du chauffeur (drivers) est
--    reporté dans les registres ; chaque motif de refus envoyé au chauffeur est noté.
-- La fiche du chauffeur reste la référence ; aucune fonction existante n'est modifiée.
-- Les registres ne sont lisibles par aucun utilisateur de l'application à cette étape.
-- Retour arrière : supabase/rollbacks/20260504000095_registre_documents_chauffeur_rollback.sql

CREATE TABLE public.driver_documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id          uuid NOT NULL REFERENCES public.drivers(id) ON DELETE CASCADE,
  document_type      text NOT NULL CHECK (document_type IN (
                       'cin', 'driver_license', 'selfies', 'vehicle_registration', 'insurance',
                       'technical_inspection', 'vehicle_photos', 'owner_authorization', 'owner_cin')),
  document_number    text,
  expiry_date        date,
  first_service_date date,
  status             public.verification_status NOT NULL DEFAULT 'pending',
  rejection_reason   text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (driver_id, document_type)
);

CREATE TABLE public.driver_document_files (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.driver_documents(id) ON DELETE CASCADE,
  side        text NOT NULL CHECK (side IN ('unique', 'recto', 'verso', 'visage', 'avec_cin', 'avant', 'cote')),
  file_url    text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, side)
);

ALTER TABLE public.driver_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_document_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.driver_documents, public.driver_document_files FROM PUBLIC, anon, authenticated;

-- Report d'un document de la fiche du chauffeur vers les registres
CREATE OR REPLACE FUNCTION public.mirror_driver_document(
  p_driver_id uuid, p_type text, p_number text, p_expiry date, p_first_service date,
  p_status public.verification_status, p_url text)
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
$function$;

CREATE OR REPLACE FUNCTION public.mirror_driver_documents_from_driver()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM public.mirror_driver_document(NEW.id, 'driver_license', NEW.driver_license_number,
    NEW.driver_license_expiry, NULL, NEW.driver_license_verified, NEW.driver_license_url);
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

CREATE TRIGGER mirror_driver_documents
  AFTER INSERT OR UPDATE ON public.drivers
  FOR EACH ROW EXECUTE FUNCTION public.mirror_driver_documents_from_driver();

-- Motif de refus : noté dans le registre quand le message de refus part au chauffeur
CREATE OR REPLACE FUNCTION public.mirror_document_rejection_reason()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.driver_documents dd
     SET rejection_reason = NEW.data ->> 'reason', updated_at = now()
    FROM public.drivers d
   WHERE d.profile_id = NEW.profile_id AND dd.driver_id = d.id
     AND dd.document_type = NEW.data ->> 'document_type';
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'mirror_document_rejection_reason: motif non note (%)', SQLERRM;
  RETURN NULL;
END;
$function$;

CREATE TRIGGER mirror_document_rejection_reason
  AFTER INSERT ON public.notifications
  FOR EACH ROW WHEN (NEW.type = 'document_rejected')
  EXECUTE FUNCTION public.mirror_document_rejection_reason();

REVOKE EXECUTE ON FUNCTION public.mirror_driver_document(uuid, text, text, date, date, public.verification_status, text),
                           public.mirror_driver_documents_from_driver(),
                           public.mirror_document_rejection_reason() FROM PUBLIC, anon, authenticated;

-- Recopie des documents existants
DO $$
DECLARE d record;
BEGIN
  FOR d IN SELECT * FROM public.drivers LOOP
    PERFORM public.mirror_driver_document(d.id, 'driver_license', d.driver_license_number, d.driver_license_expiry,
      NULL, d.driver_license_verified, d.driver_license_url);
    PERFORM public.mirror_driver_document(d.id, 'vehicle_registration', d.vehicle_registration_number,
      d.vehicle_registration_expiry, d.vehicle_first_service_date, d.vehicle_registration_verified,
      d.vehicle_registration_url);
    PERFORM public.mirror_driver_document(d.id, 'insurance', d.insurance_number, d.insurance_expiry,
      NULL, d.insurance_verified, d.insurance_url);
    PERFORM public.mirror_driver_document(d.id, 'technical_inspection', NULL, d.technical_inspection_expiry,
      NULL, d.technical_inspection_verified, d.technical_inspection_url);
  END LOOP;
END $$;
