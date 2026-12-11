-- Migration 094 — Plafond de la capacité utile du véhicule (11/12/2026)
-- Fiche de travail « Finitions des trois catégories de VUL », version 1, validée le 11/12/2026.
-- La capacité utile saisie par le chauffeur doit être un nombre de kg de 1 à 2 000
-- (avant : seulement supérieur à 0). Même plafond dans l'application
-- (constants/vehicleCategories.ts, MAX_VEHICLE_CAPACITY_KG).
-- Refusée si un chauffeur a déjà une capacité utile supérieure à 2 000 kg.
-- Retour arrière : supabase/rollbacks/20260504000094_capacite_utile_plafond_rollback.sql

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.drivers WHERE vehicle_capacity_kg > 2000) THEN
    RAISE EXCEPTION 'migration_094_refusee: un chauffeur a une capacité utile supérieure à 2 000 kg';
  END IF;
END $$;

ALTER TABLE public.drivers DROP CONSTRAINT drivers_vehicle_capacity_kg_check;
ALTER TABLE public.drivers ADD CONSTRAINT drivers_vehicle_capacity_kg_check
  CHECK (vehicle_capacity_kg > 0 AND vehicle_capacity_kg <= 2000);
