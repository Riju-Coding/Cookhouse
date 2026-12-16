-- ============================================================================
-- INhouseFM Migration 0011: Stage 7 Enterprise Hardening (SEC-01)
-- Closes remaining RLS partition/bridge policies + DR verification registry
-- ============================================================================

BEGIN;

-- 1. Grant read access on migration registry so runtime hardening audits can inspect schema state safely
GRANT SELECT ON core_platform.schema_migrations TO inhousefm_app;

-- 2. Seal direct partition / join / hybrid tables identified in live PG catalog audit
ALTER TABLE core_platform.audit_logs_default ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.audit_logs_default FORCE ROW LEVEL SECURITY;
CREATE POLICY p_audit_default_iso ON core_platform.audit_logs_default
    FOR ALL TO inhousefm_app
    USING (
        tenant_id = core_platform.current_tenant_id()
        OR core_platform.current_org_type() = 'PLATFORM_OPERATOR'
    )
    WITH CHECK (true);

ALTER TABLE core_iam.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.roles FORCE ROW LEVEL SECURITY;
CREATE POLICY p_roles_iso ON core_iam.roles
    FOR SELECT TO inhousefm_app
    USING (tenant_id IS NULL OR tenant_id = core_platform.current_tenant_id());
CREATE POLICY p_roles_write ON core_iam.roles
    FOR INSERT TO inhousefm_app
    WITH CHECK (tenant_id = core_platform.current_tenant_id());
CREATE POLICY p_roles_update ON core_iam.roles
    FOR UPDATE TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE core_iam.membership_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.membership_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY p_membership_roles_iso ON core_iam.membership_roles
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

ALTER TABLE core_tenancy.contract_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_tenancy.contract_locations FORCE ROW LEVEL SECURITY;
CREATE POLICY p_contract_locs_iso ON core_tenancy.contract_locations
    FOR ALL TO inhousefm_app
    USING (
        EXISTS (
            SELECT 1 FROM core_tenancy.vendor_client_contracts c
            WHERE c.id = contract_id
              AND (
                  c.vendor_org_id = core_platform.current_tenant_id()
                  OR c.client_org_id = core_platform.current_tenant_id()
                  OR core_platform.current_org_type() = 'PLATFORM_OPERATOR'
              )
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM core_tenancy.vendor_client_contracts c
            WHERE c.id = contract_id
              AND (
                  c.vendor_org_id = core_platform.current_tenant_id()
                  OR core_platform.current_org_type() = 'PLATFORM_OPERATOR'
              )
        )
    );

-- 3. Disaster Recovery & Hardening Verification Registry (`SEC-01`)
CREATE TABLE core_platform.dr_restore_drills (
    id                      UUID PRIMARY KEY,
    tenant_id               UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    drill_kind              TEXT NOT NULL CHECK (drill_kind IN ('RLS_CATALOG_AUDIT', 'PITR_RESTORE_DRILL', 'OWASP_ASVS_SCAN', 'FAILOVER_DRILL')),
    verified_migrations     INTEGER NOT NULL DEFAULT 0,
    verified_tables         INTEGER NOT NULL DEFAULT 0,
    unprotected_tenant_tbls INTEGER NOT NULL DEFAULT 0,
    rpo_minutes             INTEGER CHECK (rpo_minutes IS NULL OR rpo_minutes >= 0),
    rto_minutes             INTEGER CHECK (rto_minutes IS NULL OR rto_minutes >= 0),
    findings_json           JSONB NOT NULL DEFAULT '[]'::jsonb,
    status                  TEXT NOT NULL CHECK (status IN ('PASSED', 'WARNINGS', 'FAILED')),
    executed_by             UUID NOT NULL REFERENCES core_iam.users(id),
    executed_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT ON core_platform.dr_restore_drills TO inhousefm_app;

ALTER TABLE core_platform.dr_restore_drills ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.dr_restore_drills FORCE ROW LEVEL SECURITY;
CREATE POLICY p_dr_drills_iso ON core_platform.dr_restore_drills
    FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

-- 4. Seed Stage 7 SecOps Hardening Permission
INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('secops.hardening:audit', 'core_platform', 'Run enterprise RLS/OWASP security audits and log DR restore drills', 'SYSTEM')
ON CONFLICT (key) DO NOTHING;

COMMIT;
