-- Retour arrière de la migration 20260504000094 (plafond de la capacité utile) :
-- remet le contrôle d'origine (capacité utile seulement supérieure à 0).
-- A n'utiliser qu'avec le retour à l'ancienne version de l'application.

ALTER TABLE public.drivers DROP CONSTRAINT drivers_vehicle_capacity_kg_check;
ALTER TABLE public.drivers ADD CONSTRAINT drivers_vehicle_capacity_kg_check
  CHECK (vehicle_capacity_kg > 0);
