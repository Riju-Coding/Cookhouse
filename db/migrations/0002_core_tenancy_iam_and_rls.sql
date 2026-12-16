-- ============================================================================
-- INhouseFM Migration 0002: Multi-Tenant Orgs, Multi-Context IAM & FORCE RLS
-- Supports Hybrid Auth Bridge (Firebase Auth UID + OIDC + Local Argon2id)
-- ============================================================================

BEGIN;

-- 1. Organization Types & Lifecycles
CREATE TYPE core_tenancy.org_type AS ENUM ('PLATFORM_OPERATOR', 'VENDOR', 'CLIENT');
CREATE TYPE core_tenancy.org_status AS ENUM ('ONBOARDING', 'ACTIVE', 'SUSPENDED', 'ARCHIVED');

CREATE TABLE core_tenancy.organizations (
    id              UUID PRIMARY KEY,
    parent_org_id   UUID REFERENCES core_tenancy.organizations(id),
    org_type        core_tenancy.org_type NOT NULL,
    legal_name      TEXT NOT NULL,
    display_name    TEXT NOT NULL,
    slug            TEXT UNIQUE NOT NULL,
    gstin           VARCHAR(15),
    pan_encrypted   BYTEA, -- KMS Envelope-Encrypted; never plaintext
    fssai_license   VARCHAR(20),
    timezone        TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    status          core_tenancy.org_status NOT NULL DEFAULT 'ONBOARDING',
    plan_tier       TEXT NOT NULL DEFAULT 'STANDARD',
    feature_flags   JSONB NOT NULL DEFAULT '{}'::jsonb,
    settings_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_orgs_updated_at
    BEFORE UPDATE ON core_tenancy.organizations
    FOR EACH ROW EXECUTE FUNCTION core_platform.set_updated_at();

-- 2. Unified Physical & Operational Location Hierarchy
CREATE TABLE core_tenancy.org_locations (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    parent_id       UUID REFERENCES core_tenancy.org_locations(id),
    location_kind   TEXT NOT NULL CHECK (location_kind IN (
                        'SITE', 'BUILDING', 'CAFETERIA', 'COUNTER',
                        'CENTRAL_KITCHEN', 'SITE_KITCHEN', 'WAREHOUSE', 'COLD_ROOM'
                    )),
    name            TEXT NOT NULL,
    code            TEXT,
    geo_lat         NUMERIC(9,6),
    geo_lng         NUMERIC(9,6),
    geofence_m      INTEGER CHECK (geofence_m IS NULL OR geofence_m > 0),
    capacity        INTEGER CHECK (capacity IS NULL OR capacity >= 0),
    legacy_fs_id    TEXT, -- Maps original Cookhouse Firestore building/cafeteria doc ID during transition
    is_active       BOOLEAN NOT NULL DEFAULT true,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_org_locations_tenant_kind ON core_tenancy.org_locations(tenant_id, location_kind, is_active);
CREATE INDEX idx_org_locations_legacy ON core_tenancy.org_locations(tenant_id, legacy_fs_id) WHERE legacy_fs_id IS NOT NULL;

CREATE TRIGGER trg_org_locs_updated_at
    BEFORE UPDATE ON core_tenancy.org_locations
    FOR EACH ROW EXECUTE FUNCTION core_platform.set_updated_at();

-- 3. Global Human Identity (Supports Firebase UID Bridge + Native Auth + SSO)
CREATE TABLE core_iam.users (
    id                  UUID PRIMARY KEY,
    firebase_uid        TEXT UNIQUE, -- Nullable: populated during Hybrid Auth Bridge & CatterCom sync
    oidc_subject        TEXT,
    oidc_issuer         TEXT,
    email               TEXT UNIQUE,
    phone_e164          TEXT UNIQUE,
    full_name           TEXT NOT NULL,
    password_hash       TEXT, -- Argon2id; optional when Firebase/OIDC-only
    mfa_enabled         BOOLEAN NOT NULL DEFAULT false,
    mfa_secret_enc      BYTEA, -- KMS-encrypted TOTP seed
    status              TEXT NOT NULL CHECK (status IN ('INVITED', 'ACTIVE', 'LOCKED', 'DISABLED')) DEFAULT 'ACTIVE',
    last_login_at       TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (oidc_issuer, oidc_subject)
);

CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON core_iam.users
    FOR EACH ROW EXECUTE FUNCTION core_platform.set_updated_at();

-- 4. Multi-Context Organization Memberships (ABAC Building/Kitchen Bounds)
CREATE TABLE core_iam.org_memberships (
    id                  UUID PRIMARY KEY,
    user_id             UUID NOT NULL REFERENCES core_iam.users(id),
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    employee_code       TEXT,
    department          TEXT,
    designation         TEXT,
    scoped_location_ids UUID[] NOT NULL DEFAULT '{}', -- Empty array = org-wide when role permits; non-empty = restricted buildings/kitchens
    status              TEXT NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'OFFBOARDED')) DEFAULT 'ACTIVE',
    effective_from      DATE NOT NULL DEFAULT CURRENT_DATE,
    effective_to        DATE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, tenant_id)
);

CREATE INDEX idx_memberships_tenant_user ON core_iam.org_memberships(tenant_id, user_id, status);
CREATE INDEX idx_memberships_user_active ON core_iam.org_memberships(user_id, status);

-- 5. RBAC Permissions & Scoped Roles
CREATE TABLE core_iam.permissions (
    key             TEXT PRIMARY KEY, -- e.g., 'erp.menu:approve', 'hrms.payroll:export'
    domain          TEXT NOT NULL,
    description     TEXT NOT NULL,
    sensitivity     TEXT NOT NULL CHECK (sensitivity IN ('STANDARD', 'CONFIDENTIAL', 'HR_RESTRICTED', 'SYSTEM')) DEFAULT 'STANDARD'
);

CREATE TABLE core_iam.roles (
    id              UUID PRIMARY KEY,
    tenant_id       UUID REFERENCES core_tenancy.organizations(id), -- NULL = system template role
    name            TEXT NOT NULL,
    slug            TEXT NOT NULL,
    org_type_scope  core_tenancy.org_type,
    is_system       BOOLEAN NOT NULL DEFAULT false,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, slug)
);

CREATE TABLE core_iam.role_permissions (
    role_id         UUID NOT NULL REFERENCES core_iam.roles(id) ON DELETE CASCADE,
    permission_key  TEXT NOT NULL REFERENCES core_iam.permissions(key) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE core_iam.membership_roles (
    membership_id   UUID NOT NULL REFERENCES core_iam.org_memberships(id) ON DELETE CASCADE,
    role_id         UUID NOT NULL REFERENCES core_iam.roles(id) ON DELETE CASCADE,
    granted_by      UUID REFERENCES core_iam.users(id),
    granted_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (membership_id, role_id)
);

-- 6. Tri-Party B2B Service Contracts (Links Vendor Org <-> Client Org & Assigned Buildings)
CREATE TABLE core_tenancy.vendor_client_contracts (
    id              UUID PRIMARY KEY,
    vendor_org_id   UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    client_org_id   UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    contract_code   TEXT NOT NULL,
    tax_mode        TEXT NOT NULL CHECK (tax_mode IN ('GST_5_NO_ITC', 'GST_18_WITH_ITC')),
    sac_code        VARCHAR(10) NOT NULL DEFAULT '996333',
    effective_from  DATE NOT NULL,
    effective_to    DATE,
    mg_policy_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
    status          TEXT NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'SUSPENDED', 'EXPIRED')) DEFAULT 'DRAFT',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (vendor_org_id, client_org_id, contract_code)
);

CREATE TABLE core_tenancy.contract_locations (
    contract_id         UUID NOT NULL REFERENCES core_tenancy.vendor_client_contracts(id) ON DELETE CASCADE,
    client_location_id  UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    vendor_kitchen_id   UUID REFERENCES core_tenancy.org_locations(id),
    PRIMARY KEY (contract_id, client_location_id)
);

-- 7. Permissions Grants & Strict Row-Level Security
GRANT SELECT, INSERT, UPDATE ON
    core_tenancy.organizations, core_tenancy.org_locations,
    core_tenancy.vendor_client_contracts, core_tenancy.contract_locations,
    core_iam.users, core_iam.org_memberships, core_iam.roles
TO inhousefm_app;

GRANT SELECT ON core_iam.permissions, core_iam.role_permissions TO inhousefm_app;
GRANT SELECT, INSERT, DELETE ON core_iam.membership_roles TO inhousefm_app;

-- Enable & FORCE RLS on Tenant-Scoped Tables
ALTER TABLE core_tenancy.org_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_tenancy.org_locations FORCE ROW LEVEL SECURITY;

CREATE POLICY p_org_locations_iso ON core_tenancy.org_locations
    FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE core_iam.org_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.org_memberships FORCE ROW LEVEL SECURITY;

CREATE POLICY p_memberships_iso ON core_iam.org_memberships
    FOR ALL TO inhousefm_app
    USING (
        tenant_id = core_platform.current_tenant_id()
        OR user_id = core_platform.current_user_id()
    )
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE core_tenancy.vendor_client_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_tenancy.vendor_client_contracts FORCE ROW LEVEL SECURITY;

CREATE POLICY p_contracts_b2b_iso ON core_tenancy.vendor_client_contracts
    FOR SELECT TO inhousefm_app
    USING (
        vendor_org_id = core_platform.current_tenant_id()
        OR client_org_id = core_platform.current_tenant_id()
        OR core_platform.current_org_type() = 'PLATFORM_OPERATOR'
    );

COMMIT;
