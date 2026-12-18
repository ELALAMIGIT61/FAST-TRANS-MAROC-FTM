-- Migration 104 : la marque BiniBinak (fiche du 18/12/2026, decision Q63)
-- Messages renvoyes a un client suspendu : « Contactez le service BiniBinak. »
-- au lieu de « Fast Trans Maroc ». Texte seulement : la regle ne change pas.
-- Retour arriere : rollbacks/20260504000104_marque_binibinak_compte_suspendu_rollback.sql

CREATE OR REPLACE FUNCTION public.block_suspended_client()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Automatismes et fonctions du serveur : aucun controle
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF NOT public.current_client_is_suspended() THEN
    RETURN NEW;
  END IF;

  -- Un bloc par table : les champs de NEW ne sont lus que pour la bonne table
  IF TG_TABLE_NAME = 'missions' THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'compte_suspendu: votre compte est suspendu, vous ne pouvez pas créer de mission. Contactez le service BiniBinak.' USING ERRCODE = '42501';
    END IF;
    IF NEW.rating_punctuality IS DISTINCT FROM OLD.rating_punctuality
       OR NEW.rating_care IS DISTINCT FROM OLD.rating_care
       OR NEW.rating_service IS DISTINCT FROM OLD.rating_service
       OR NEW.client_rating IS DISTINCT FROM OLD.client_rating
       OR NEW.client_review IS DISTINCT FROM OLD.client_review THEN
      RAISE EXCEPTION 'compte_suspendu: votre compte est suspendu, vous ne pouvez pas noter de chauffeur. Contactez le service BiniBinak.' USING ERRCODE = '42501';
    END IF;
  ELSIF TG_TABLE_NAME = 'mission_offers' THEN
    IF NEW.offered_price IS DISTINCT FROM OLD.offered_price
       OR (NEW.client_accepted IS TRUE AND OLD.client_accepted IS NOT TRUE) THEN
      RAISE EXCEPTION 'compte_suspendu: votre compte est suspendu, vous ne pouvez pas accepter d''offre ni proposer de prix. Contactez le service BiniBinak.' USING ERRCODE = '42501';
    END IF;
  ELSIF TG_TABLE_NAME = 'ecommerce_parcels' THEN
    RAISE EXCEPTION 'compte_suspendu: votre compte est suspendu, vous ne pouvez pas créer de colis. Contactez le service BiniBinak.' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$
;
