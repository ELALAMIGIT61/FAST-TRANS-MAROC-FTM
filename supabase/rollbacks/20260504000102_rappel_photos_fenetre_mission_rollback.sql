-- Retour arriere de la migration 20260504000102 (rappel des photos dans la
-- fenetre « Nouvelle mission ») : retire la fonction ajoutee. Aucune donnee touchee.
DROP FUNCTION IF EXISTS public.driver_my_photos_reminder();
