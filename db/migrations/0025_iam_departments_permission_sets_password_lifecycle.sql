-- ============================================================================
-- INhouseFM Migration 0025: Streamlined IAM (Stage L1)
--   * Password lifecycle (forced change on first login)
--   * Departments as real records (replaces free-text org_memberships.department)
--   * Permission Sets: reusable bundles of permissions, attached to roles
--   * Time-boxed exception grants (a permission or set for one person, with expiry)
--   * Role assignments can expire
--   * Stock module permission catalog (first module on the new model)
-- Permissions only ever ADD access (no deny rules). Effective access =
--   role permissions + role permission sets + unexpired direct grants.
-- ============================================================================

BEGIN;

-- 1. Password lifecycle -------------------------------------------------------
ALTER TABLE core_iam.users
    ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS password_changed_at  TIMESTAMPTZ;

-- 2. Departments ----------------------------------------------------------------
CREATE TABLE core_iam.departments (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    parent_id       UUID REFERENCES core_iam.departments(id),
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    is_active       BOOLEAN NOT NULL DEFAULT true,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, code)
);

CREATE INDEX idx_departments_tenant ON core_iam.departments(tenant_id, is_active);

CREATE TRIGGER trg_departments_updated_at
    BEFORE UPDATE ON core_iam.departments
    FOR EACH ROW EXECUTE FUNCTION core_platform.set_updated_at();

ALTER TABLE core_iam.org_memberships
    ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES core_iam.departments(id);

-- 3. Permission Sets (bundles) ---------------------------------------------------
CREATE TABLE core_iam.permission_sets (
    id              UUID PRIMARY KEY,
    tenant_id       UUID REFERENCES core_tenancy.organizations(id), -- NULL = system template
    slug            TEXT NOT NULL,
    name            TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    is_system       BOOLEAN NOT NULL DEFAULT false,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- NULL tenant_id would make a plain UNIQUE(tenant_id, slug) allow duplicate system sets.
CREATE UNIQUE INDEX uq_permission_sets_tenant_slug
    ON core_iam.permission_sets (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), slug);

CREATE TRIGGER trg_permission_sets_updated_at
    BEFORE UPDATE ON core_iam.permission_sets
    FOR EACH ROW EXECUTE FUNCTION core_platform.set_updated_at();

CREATE TABLE core_iam.permission_set_items (
    set_id          UUID NOT NULL REFERENCES core_iam.permission_sets(id) ON DELETE CASCADE,
    permission_key  TEXT NOT NULL REFERENCES core_iam.permissions(key) ON DELETE CASCADE,
    PRIMARY KEY (set_id, permission_key)
);

CREATE TABLE core_iam.role_permission_sets (
    role_id         UUID NOT NULL REFERENCES core_iam.roles(id) ON DELETE CASCADE,
    set_id          UUID NOT NULL REFERENCES core_iam.permission_sets(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, set_id)
);

-- 4. Expiring role assignments + time-boxed exception grants ----------------------
ALTER TABLE core_iam.membership_roles
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

CREATE TABLE core_iam.membership_permission_grants (
    id              UUID PRIMARY KEY,
    membership_id   UUID NOT NULL REFERENCES core_iam.org_memberships(id) ON DELETE CASCADE,
    permission_key  TEXT REFERENCES core_iam.permissions(key) ON DELETE CASCADE,
    set_id          UUID REFERENCES core_iam.permission_sets(id) ON DELETE CASCADE,
    reason          TEXT NOT NULL,
    expires_at      TIMESTAMPTZ,
    granted_by      UUID REFERENCES core_iam.users(id),
    granted_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((permission_key IS NULL) <> (set_id IS NULL))
);

CREATE INDEX idx_membership_grants_membership ON core_iam.membership_permission_grants(membership_id);

-- 5. Grants & RLS -------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON core_iam.departments TO inhousefm_app;
GRANT SELECT ON core_iam.permission_sets, core_iam.permission_set_items, core_iam.role_permission_sets TO inhousefm_app;
GRANT SELECT, INSERT, DELETE ON core_iam.membership_permission_grants TO inhousefm_app;

ALTER TABLE core_iam.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.departments FORCE ROW LEVEL SECURITY;

CREATE POLICY p_departments_iso ON core_iam.departments
    FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

-- System sets (tenant_id NULL) are visible to every tenant; tenant sets only to their owner.
ALTER TABLE core_iam.permission_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.permission_sets FORCE ROW LEVEL SECURITY;

CREATE POLICY p_permission_sets_iso ON core_iam.permission_sets
    FOR SELECT TO inhousefm_app
    USING (tenant_id IS NULL OR tenant_id = core_platform.current_tenant_id());

-- Exception grants follow their membership, like membership_roles.
ALTER TABLE core_iam.membership_permission_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.membership_permission_grants FORCE ROW LEVEL SECURITY;

CREATE POLICY p_membership_grants_iso ON core_iam.membership_permission_grants
    FOR ALL TO inhousefm_app
    USING (
        EXISTS (
            SELECT 1 FROM core_iam.org_memberships m
            WHERE m.id = membership_id
              AND (m.tenant_id = core_platform.current_tenant_id() OR m.user_id = core_platform.current_user_id())
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM core_iam.org_memberships m
            WHERE m.id = membership_id
              AND m.tenant_id = core_platform.current_tenant_id()
        )
    );

-- 6. Stock module permission catalog (module.feature:action) -----------------------
INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('stock.opening:view',    'stock', 'View opening stock snapshots', 'STANDARD'),
    ('stock.opening:edit',    'stock', 'Set or correct opening stock', 'CONFIDENTIAL'),
    ('stock.purchase:view',   'stock', 'View store purchases', 'STANDARD'),
    ('stock.purchase:create', 'stock', 'Record store purchases', 'STANDARD'),
    ('stock.purchase:edit',   'stock', 'Edit recorded store purchases', 'STANDARD'),
    ('stock.purchase:delete', 'stock', 'Delete recorded store purchases', 'CONFIDENTIAL'),
    ('stock.issue:view',      'stock', 'View stock issues to kitchens, departments and sites', 'STANDARD'),
    ('stock.issue:create',    'stock', 'Record stock issues', 'STANDARD'),
    ('stock.issue:edit',      'stock', 'Edit recorded stock issues', 'STANDARD'),
    ('stock.issue:delete',    'stock', 'Delete recorded stock issues', 'CONFIDENTIAL'),
    ('stock.ledger:view',     'stock', 'View opening / purchase / issue / closing ledger', 'STANDARD'),
    ('stock.import:run',      'stock', 'Import stock workbooks (Excel)', 'CONFIDENTIAL'),
    ('stock.report:export',   'stock', 'Export stock reports', 'CONFIDENTIAL'),
    ('iam.access:manage',     'iam',   'Manage roles, permission sets, departments and exception grants', 'SYSTEM')
ON CONFLICT (key) DO NOTHING;

COMMIT;
