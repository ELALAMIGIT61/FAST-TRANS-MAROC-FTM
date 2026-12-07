-- Migration 090 — Retrait des droits des visiteurs sur quatre tables (07/12/2026)
-- Fiche de travail « Protection des tables Supabase » (v1, validée le 07/12/2026).
-- Les visiteurs non connectés (rôle anon) avaient encore tous les droits sur ces quatre
-- anciennes tables. Les règles d'accès (RLS) les bloquaient déjà : ces droits étaient inutiles.
-- Seul le rôle anon est concerné : les droits des utilisateurs connectés (authenticated)
-- et du serveur (service_role), les règles d'accès (dont wallet_update_admin), les tables,
-- les fonctions et les données ne changent pas.
-- Retour arrière : supabase/rollbacks/20260504000090_retrait_droits_visiteurs_rollback.sql

REVOKE ALL ON TABLE public.profiles           FROM anon;
REVOKE ALL ON TABLE public.wallet             FROM anon;
REVOKE ALL ON TABLE public.transactions       FROM anon;
REVOKE ALL ON TABLE public.document_reminders FROM anon;
