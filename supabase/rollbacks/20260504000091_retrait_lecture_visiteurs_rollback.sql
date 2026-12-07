-- Retour arrière de la migration 091 : redonne au rôle anon le droit de lecture
-- relevé sur la vraie base le 07/12/2026, sur les cinq tables.

GRANT SELECT ON TABLE public.missions          TO anon;
GRANT SELECT ON TABLE public.mission_offers    TO anon;
GRANT SELECT ON TABLE public.notifications     TO anon;
GRANT SELECT ON TABLE public.push_tokens       TO anon;
GRANT SELECT ON TABLE public.ecommerce_parcels TO anon;
