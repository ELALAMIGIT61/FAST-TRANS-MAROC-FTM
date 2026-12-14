-- Retour arrière de la migration 20260504000095 (registre des documents, étape 1a) :
-- retire la recopie automatique et les deux registres. La fiche du chauffeur (drivers),
-- restée la référence, n'est pas touchée.

DROP TRIGGER IF EXISTS mirror_document_rejection_reason ON public.notifications;
DROP TRIGGER IF EXISTS mirror_driver_documents ON public.drivers;
DROP FUNCTION IF EXISTS public.mirror_document_rejection_reason();
DROP FUNCTION IF EXISTS public.mirror_driver_documents_from_driver();
DROP FUNCTION IF EXISTS public.mirror_driver_document(uuid, text, text, date, date, public.verification_status, text);
DROP TABLE IF EXISTS public.driver_document_files;
DROP TABLE IF EXISTS public.driver_documents;
