-- Retour arrière de la migration 092 : supprime la fonction de synthèse de la
-- consommation des SMS (aucune donnée n'est touchée).

DROP FUNCTION IF EXISTS public.sms_usage_summary();
