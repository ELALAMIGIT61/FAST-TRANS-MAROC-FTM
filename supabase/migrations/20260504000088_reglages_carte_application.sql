-- Migration 088 — Étape « Cartes et adresses » : réglages de la carte lisibles par l'application (03/12/2026)
-- Le client n'a pas le droit de lire la table des réglages (réservée à l'administrateur).
-- Cette fonction lui donne seulement les trois valeurs dont la carte de confirmation a besoin :
--   pin_move_requery_m            : déplacement de l'épingle avant une nouvelle recherche du quartier (m)
--   pin_requery_max_per_address   : « Nombre maxi de recherches adresses par épingle »
--   pickup_dropoff_min_distance_m : distance chargement – livraison sous laquelle le client vérifie (m)
-- Même principe que rating_window_days et les montants de commission.
-- Retour arrière : supabase/rollbacks/20260504000088_reglages_carte_application_rollback.sql

CREATE OR REPLACE FUNCTION public.client_map_settings()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'pin_move_requery_m', app_setting_value('pin_move_requery_m', 500),
    'pin_requery_max_per_address', app_setting_value('pin_requery_max_per_address', 1),
    'pickup_dropoff_min_distance_m', app_setting_value('pickup_dropoff_min_distance_m', 200));
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.client_map_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_map_settings() TO authenticated, service_role;
