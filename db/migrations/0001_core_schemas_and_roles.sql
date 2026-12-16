-- ============================================================================
-- INhouseFM Migration 0001: Schemas, Restricted App Role & RLS Context Helpers
-- PostgreSQL 16+ Required
-- Governance Rule: Migrations run ONLY as `inhousefm_migrator` (table owner).
-- Runtime web API and BullMQ workers connect strictly as `inhousefm_app`.
-- ============================================================================

BEGIN;

-- 1. Extensions (Optional in lightweight local/WASM builds; zero hard extension coupling)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pgcrypto') THEN
        CREATE EXTENSION IF NOT EXISTS "pgcrypto";
    END IF;
END
$$;

-- 2. Logical Modular-Monolith Domain Schemas
CREATE SCHEMA IF NOT EXISTS core_platform;
CREATE SCHEMA IF NOT EXISTS core_tenancy;
CREATE SCHEMA IF NOT EXISTS core_iam;
CREATE SCHEMA IF NOT EXISTS core_work;
CREATE SCHEMA IF NOT EXISTS erp_catalog;
CREATE SCHEMA IF NOT EXISTS erp_supply;
CREATE SCHEMA IF NOT EXISTS erp_ops_fin;
CREATE SCHEMA IF NOT EXISTS client_meal;
CREATE SCHEMA IF NOT EXISTS hrms;
CREATE SCHEMA IF NOT EXISTS hrms_restricted;
CREATE SCHEMA IF NOT EXISTS itsm;
CREATE SCHEMA IF NOT EXISTS projects;
CREATE SCHEMA IF NOT EXISTS itam_grc;
CREATE SCHEMA IF NOT EXISTS devops;
CREATE SCHEMA IF NOT EXISTS automation;
CREATE SCHEMA IF NOT EXISTS analytics;

-- 3. Non-Superuser, NOBYPASSRLS Runtime Role
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inhousefm_app') THEN
        CREATE ROLE inhousefm_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
END
$$;

-- Restrict default public schema usage
REVOKE ALL ON SCHEMA public FROM PUBLIC;

-- Grant explicit schema usage to runtime role (least privilege)
GRANT USAGE ON SCHEMA
    core_platform, core_tenancy, core_iam, core_work,
    erp_catalog, erp_supply, erp_ops_fin, client_meal,
    hrms, hrms_restricted, itsm, projects, itam_grc,
    devops, automation, analytics
TO inhousefm_app;

-- 4. Fail-Closed Transaction-Local Context Helpers (PgBouncer Safe)
-- Always returns NULL if unset -> RLS predicates evaluate to NULL/FALSE (0 rows).
CREATE OR REPLACE FUNCTION core_platform.current_tenant_id()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION core_platform.current_user_id()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION core_platform.current_org_type()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('app.current_org_type', true), '');
$$;

-- Helper for updated_at triggers
CREATE OR REPLACE FUNCTION core_platform.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

COMMIT;
