-- Prepare a plain PostgreSQL + PostGIS database to receive supabase/migrations/.
--
-- The migrations were written for Supabase, which ships a schema `extensions`
-- and four roles that the migrations name (`anon`, `authenticated`) or that the
-- app's PostgREST access relies on (`service_role`, `authenticator`). A bare
-- PostgreSQL has none of them, so the RLS migration fails with
-- `role "anon" does not exist`. This file creates them, once, before the first
-- migration. It is idempotent.
--
-- Run as the database owner (the POSTGRES_USER of the container), with the
-- PostgREST login password passed as a psql variable:
--
--   psql -v ON_ERROR_STOP=1 -v authenticator_password="$PW" -f db/bootstrap.sql
--
-- Privilege model: tighter than Supabase's defaults, on purpose.
--   * anon / authenticated: SELECT only. They cannot write even if a policy is
--     ever loosened, because the table privilege is missing.
--   * service_role: full DML, BYPASSRLS. Used only by the authenticated admin
--     routes and the ingestion runners, through a JWT that never reaches a browser.
--   * authenticator: the only LOGIN role. PostgREST connects as it and switches
--     to anon or service_role per request, according to the JWT.

CREATE SCHEMA IF NOT EXISTS extensions;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    CREATE ROLE authenticator LOGIN NOINHERIT;
  END IF;
END
$$;

-- psql variables are not interpolated inside a DO block, hence a separate statement.
ALTER ROLE authenticator WITH PASSWORD :'authenticator_password';

GRANT anon, authenticated, service_role TO authenticator;

GRANT USAGE ON SCHEMA public, extensions TO anon, authenticated, service_role;

-- Privileges for objects the migrations are about to create. They apply to
-- objects created by the role running the migrations, which is this one.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;

-- PostGIS and pg_trgm functions are called unqualified by the migrations' RPCs.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET search_path TO public, extensions', current_database());
END
$$;

-- Ledger of applied migrations, so the apply script can skip what already ran
-- instead of replaying non-idempotent CREATE TABLE statements.
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version    text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.schema_migrations FROM anon, authenticated;
