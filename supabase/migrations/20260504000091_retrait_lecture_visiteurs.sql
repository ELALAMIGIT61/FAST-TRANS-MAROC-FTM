-- Migration 091 — Retrait de la lecture des visiteurs sur cinq tables (07/12/2026)
-- Fiche de travail « Protection des tables Supabase » (v2, validée le 07/12/2026).
-- Les visiteurs non connectés (rôle anon) gardaient le droit de lire ces cinq tables :
-- un reste des migrations 029 à 049, qui avaient retiré seulement les droits de modifier.
-- Les règles d'accès (RLS) exigent déjà un utilisateur connecté. Le suivi public d'un colis
-- passe par la fonction get_public_parcel_tracking, qui n'a pas besoin de ce droit.
-- Seul le droit de lecture du rôle anon est retiré ; rien d'autre ne change.
-- Retour arrière : supabase/rollbacks/20260504000091_retrait_lecture_visiteurs_rollback.sql

REVOKE SELECT ON TABLE public.missions          FROM anon;
REVOKE SELECT ON TABLE public.mission_offers    FROM anon;
REVOKE SELECT ON TABLE public.notifications     FROM anon;
REVOKE SELECT ON TABLE public.push_tokens       FROM anon;
REVOKE SELECT ON TABLE public.ecommerce_parcels FROM anon;
