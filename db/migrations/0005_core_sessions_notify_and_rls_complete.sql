-- ============================================================================
-- INhouseFM Migration 0005: Sessions, Refresh Token Families, Notifications,
-- Feature Flags, Seed System Permissions & Complete RLS Coverage
-- ============================================================================

BEGIN;

-- 1. Persistent Refresh Token Families (Reuse Detection + Revocation)
CREATE TABLE core_iam.refresh_token_families (
    id              UUID PRIMARY KEY,
    user_id         UUID NOT NULL REFERENCES core_iam.users(id) ON DELETE CASCADE,
    active_tenant_id UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    current_token_hash CHAR(64) NOT NULL,
    device_fp       TEXT,
    revoked_at      TIMESTAMPTZ,
    revoked_reason  TEXT,
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_rt_families_user ON core_iam.refresh_token_families(user_id, revoked_at);

CREATE TABLE core_iam.login_attempts (
    id              UUID PRIMARY KEY,
    identifier_hash CHAR(64) NOT NULL,
    ip_address      TEXT NOT NULL,
    succeeded       BOOLEAN NOT NULL,
    attempted_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_login_attempts_recent ON core_iam.login_attempts(identifier_hash, attempted_at DESC);

-- 2. Notification Registry & Delivery Logs
CREATE TABLE core_platform.notifications (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    recipient_id    UUID NOT NULL REFERENCES core_iam.users(id),
    channel         TEXT NOT NULL CHECK (channel IN ('IN_APP', 'EMAIL', 'PUSH', 'WEBHOOK')),
    title           TEXT NOT NULL,
    body            TEXT NOT NULL,
    reference_type  TEXT,
    reference_id    UUID,
    status          TEXT NOT NULL CHECK (status IN ('QUEUED', 'SENT', 'READ', 'FAILED')) DEFAULT 'QUEUED',
    read_at         TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_notifications_user_unread ON core_platform.notifications(tenant_id, recipient_id, status, created_at DESC);

-- 3. Global Config & Feature Flag Defaults
CREATE TABLE core_platform.system_configs (
    key             TEXT PRIMARY KEY,
    value_json      JSONB NOT NULL,
    description     TEXT,
    updated_by      UUID REFERENCES core_iam.users(id),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Complete RLS Enforcement on Remaining Tenant Tables from 0003
GRANT SELECT, INSERT, UPDATE ON
    core_iam.refresh_token_families,
    core_iam.login_attempts,
    core_platform.notifications,
    core_platform.system_configs
TO inhousefm_app;

ALTER TABLE core_work.work_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_work.work_comments FORCE ROW LEVEL SECURITY;
CREATE POLICY p_work_comments_iso ON core_work.work_comments FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE core_work.approval_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_work.approval_steps FORCE ROW LEVEL SECURITY;
CREATE POLICY p_approval_steps_iso ON core_work.approval_steps FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE core_work.work_item_slas ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_work.work_item_slas FORCE ROW LEVEL SECURITY;
CREATE POLICY p_work_slas_iso ON core_work.work_item_slas FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE core_platform.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY p_notifications_iso ON core_platform.notifications FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

-- Note: Worker & outbox dispatcher reads across tenants only via System role or matches tenant_id inside tenant tx
ALTER TABLE core_platform.outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.outbox_events FORCE ROW LEVEL SECURITY;
CREATE POLICY p_outbox_iso ON core_platform.outbox_events FOR ALL TO inhousefm_app
    USING (
        tenant_id = core_platform.current_tenant_id()
        OR core_platform.current_org_type() = 'PLATFORM_OPERATOR'
    )
    WITH CHECK (
        tenant_id IS NULL
        OR tenant_id = core_platform.current_tenant_id()
    );

-- 5. Seed Canonical Platform Permissions
INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('platform.tenant:provision', 'platform', 'Provision and manage tenant organizations', 'SYSTEM'),
    ('platform.flags:manage', 'platform', 'Manage global and tenant feature flags', 'SYSTEM'),
    ('org.location:manage', 'tenancy', 'Create and edit organization sites, buildings, kitchens', 'STANDARD'),
    ('org.location:read', 'tenancy', 'View organization locations', 'STANDARD'),
    ('org.contract:manage', 'tenancy', 'Manage B2B vendor-client service contracts', 'CONFIDENTIAL'),
    ('org.contract:read', 'tenancy', 'View organization B2B contracts', 'STANDARD'),
    ('iam.membership:manage', 'iam', 'Invite users, assign scoped roles and building bounds', 'CONFIDENTIAL'),
    ('iam.membership:read', 'iam', 'View organization user directory and memberships', 'STANDARD'),
    ('audit.log:read', 'audit', 'View immutable tenant security and activity audit logs', 'CONFIDENTIAL'),
    ('work.item:create', 'work', 'Create incidents, requests, and approvals', 'STANDARD'),
    ('work.item:read', 'work', 'View work items in active tenant or counterparty contract', 'STANDARD'),
    ('work.item:approve', 'work', 'Approve or reject assigned approval steps (SoD guarded)', 'STANDARD'),
    ('work.item:internal_note', 'work', 'Read and author INTERNAL_ONLY work notes', 'CONFIDENTIAL'),
    ('docs.vault:write', 'docs', 'Upload and manage private S3 vault documents', 'STANDARD'),
    ('docs.vault:read', 'docs', 'Download authorized CLEAN vault documents', 'STANDARD'),
    ('erp.ingredient:manage', 'erp', 'Manage ingredients and 3-way mappings', 'STANDARD'),
    ('erp.stock:ledger_write', 'erp', 'Record FEFO stock movements and GRNs', 'CONFIDENTIAL'),
    ('hrms.pii:read', 'hrms', 'Read confidential internal employee HR records', 'HR_RESTRICTED'),
    ('hrms.payroll:export', 'hrms', 'Export confidential internal compensation/payroll sheets', 'HR_RESTRICTED')
ON CONFLICT (key) DO NOTHING;

COMMIT;
