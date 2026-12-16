-- ============================================================================
-- INhouseFM Migration 0018: Phase 1 Legacy IAM Bridge (Auth, Users, Roles, Access Paths)
-- Stores legacy Cookhouse IAM records 1:1 in PostgreSQL so Admin UI, login
-- flows, and RBAC route checks run on Cloud SQL without breaking Phases 2-4.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS core_iam.legacy_permissions (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    key             TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    page_name       TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core_iam.legacy_roles (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    key             TEXT NOT NULL DEFAULT '',
    user_type       TEXT NOT NULL DEFAULT 'super_admin',
    permissions     JSONB NOT NULL DEFAULT '{}'::jsonb,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    is_system       BOOLEAN NOT NULL DEFAULT false,
    entity_id       TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core_iam.legacy_access_paths (
    legacy_fs_id    TEXT PRIMARY KEY,
    user_type       TEXT NOT NULL DEFAULT 'company_user',
    role_id         TEXT,
    user_id         TEXT,
    entity_id       TEXT,
    entity_name     TEXT,
    allowed_routes  JSONB NOT NULL DEFAULT '[]'::jsonb,
    denied_routes   JSONB NOT NULL DEFAULT '[]'::jsonb,
    label           TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    updated_by      TEXT NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core_iam.legacy_user_profiles (
    legacy_fs_id    TEXT PRIMARY KEY,
    core_user_id    UUID REFERENCES core_iam.users(id) ON DELETE SET NULL,
    email           TEXT,
    firebase_uid    TEXT,
    name            TEXT NOT NULL DEFAULT '',
    phone           TEXT NOT NULL DEFAULT '',
    user_type       TEXT NOT NULL DEFAULT 'company_user',
    role_id         TEXT NOT NULL DEFAULT '',
    role_key        TEXT NOT NULL DEFAULT '',
    vendor_id       TEXT NOT NULL DEFAULT '',
    company_ids     JSONB NOT NULL DEFAULT '[]'::jsonb,
    building_ids    JSONB NOT NULL DEFAULT '[]'::jsonb,
    cafeteria_ids   JSONB NOT NULL DEFAULT '[]'::jsonb,
    manager_id      TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    flags           JSONB NOT NULL DEFAULT '{}'::jsonb,
    extra           JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_user_profiles_email
    ON core_iam.legacy_user_profiles (lower(email))
    WHERE email IS NOT NULL AND email <> '';

CREATE INDEX IF NOT EXISTS idx_legacy_user_profiles_fb_uid
    ON core_iam.legacy_user_profiles (firebase_uid)
    WHERE firebase_uid IS NOT NULL AND firebase_uid <> '';

CREATE INDEX IF NOT EXISTS idx_legacy_user_profiles_vendor
    ON core_iam.legacy_user_profiles (vendor_id);

CREATE INDEX IF NOT EXISTS idx_legacy_access_paths_lookup
    ON core_iam.legacy_access_paths (status, user_type, entity_id);

ALTER TABLE core_tenancy.organizations
    ADD COLUMN IF NOT EXISTS legacy_profile JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE core_tenancy.org_locations
    ADD COLUMN IF NOT EXISTS legacy_profile JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Fail-closed security: these tables are accessed strictly by server APIs via withSystemTx;
-- revoke public access explicitly and enable RLS without public permissive policies.
REVOKE ALL ON TABLE
    core_iam.legacy_permissions,
    core_iam.legacy_roles,
    core_iam.legacy_access_paths,
    core_iam.legacy_user_profiles
FROM PUBLIC;

ALTER TABLE core_iam.legacy_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.legacy_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.legacy_access_paths ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.legacy_user_profiles ENABLE ROW LEVEL SECURITY;

COMMIT;
