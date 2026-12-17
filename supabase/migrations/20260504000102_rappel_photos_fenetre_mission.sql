-- Migration 20260504000102 - documents du chauffeur, lot 3, suite de l'etape 3c :
-- rappel des photos du vehicule visible dans la fenetre « Nouvelle mission »
-- (decision du porteur du 17/12/2026, options (c) + (b)).
--
-- Constat de la seance du 17/12/2026 : le rappel ajoute en 101 a la fin de la
-- notification « Nouvelle mission » est bien envoye, mais il est cache par la
-- coupure du texte (volet du telephone, liste des notifications).
--
-- 1. driver_my_photos_reminder() : vrai si le chauffeur connecte doit voir le
--    rappel (meme regle qu'en 101 : dossier valide depuis moins de 7 jours et
--    photos du vehicule manquantes ou refusees). L'application l'affiche dans la
--    fenetre « Nouvelle mission », au-dessus de « Proposer ce prix ».
-- La notification elle-meme ne change pas. Aucune table modifiee.

CREATE OR REPLACE FUNCTION public.driver_my_photos_reminder()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce((
    SELECT public.driver_photos_reminder_due(d.id)
    FROM drivers d
    JOIN profiles p ON p.id = d.profile_id
    WHERE p.user_id = auth.uid()
  ), false);
$function$;

REVOKE EXECUTE ON FUNCTION public.driver_my_photos_reminder() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_my_photos_reminder() TO authenticated;
