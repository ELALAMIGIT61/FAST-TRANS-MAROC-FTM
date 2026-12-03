-- Retour arrière de la migration 088 : retire la fonction client_map_settings.
DROP FUNCTION IF EXISTS public.client_map_settings();
