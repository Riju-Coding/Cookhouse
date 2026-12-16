-- ============================================================================
-- INhouseFM Migration 0003: Polymorphic Work Kernel, SLAs, Approvals,
-- Append-Only Partitioned Audit Log, Outbox Events & Private S3 Docs Vault
-- ============================================================================

BEGIN;

-- 1. Polymorphic Work Items (ServiceNow `task` Inheritance Pattern)
CREATE TABLE core_work.work_items (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    counterparty_org_id UUID REFERENCES core_tenancy.organizations(id), -- Validated B2B counterpart
    work_type           TEXT NOT NULL CHECK (work_type IN (
                            'INCIDENT', 'SERVICE_REQUEST', 'PROBLEM', 'CHANGE_REQUEST',
                            'MENU_REVISION', 'VENDOR_ONBOARDING', 'CAPA',
                            'HR_LEAVE_WFH', 'PROJECT_TASK', 'PURCHASE_APPROVAL'
                        )),
    ticket_number       TEXT NOT NULL,
    title               TEXT NOT NULL,
    description         TEXT,
    status              TEXT NOT NULL,
    priority            SMALLINT NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
    sensitivity         TEXT NOT NULL DEFAULT 'STANDARD' CHECK (sensitivity IN ('STANDARD', 'CONFIDENTIAL', 'HR_RESTRICTED')),
    location_id         UUID REFERENCES core_tenancy.org_locations(id),
    requester_user_id   UUID NOT NULL REFERENCES core_iam.users(id),
    assigned_group_id   UUID,
    assigned_user_id    UUID REFERENCES core_iam.users(id),
    parent_work_id      UUID REFERENCES core_work.work_items(id),
    extension_data      JSONB NOT NULL DEFAULT '{}'::jsonb,
    resolved_at         TIMESTAMPTZ,
    closed_at           TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, ticket_number)
);

CREATE INDEX idx_work_items_tenant_queue ON core_work.work_items(tenant_id, work_type, status, priority, created_at DESC);
CREATE INDEX idx_work_items_counterparty ON core_work.work_items(counterparty_org_id, status) WHERE counterparty_org_id IS NOT NULL;

-- 2. Work Comments (Separates Public Replies from Internal Work Notes — CSM Pattern)
CREATE TABLE core_work.work_comments (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    work_item_id    UUID NOT NULL REFERENCES core_work.work_items(id) ON DELETE CASCADE,
    author_user_id  UUID NOT NULL REFERENCES core_iam.users(id),
    visibility      TEXT NOT NULL CHECK (visibility IN ('PUBLIC', 'INTERNAL_ONLY')) DEFAULT 'PUBLIC',
    body            TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_work_comments_item ON core_work.work_comments(work_item_id, created_at);

-- 3. Multi-Step Approvals (Enforces Separation of Duties via CHECK)
CREATE TABLE core_work.approval_steps (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    work_item_id        UUID NOT NULL REFERENCES core_work.work_items(id) ON DELETE CASCADE,
    step_order          INTEGER NOT NULL DEFAULT 1,
    requester_user_id   UUID NOT NULL REFERENCES core_iam.users(id),
    approver_user_id    UUID REFERENCES core_iam.users(id),
    approver_role_slug  TEXT,
    decision            TEXT NOT NULL CHECK (decision IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')) DEFAULT 'PENDING',
    decision_notes      TEXT,
    decided_by_user_id  UUID REFERENCES core_iam.users(id),
    decided_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_sod_no_self_approve CHECK (decided_by_user_id IS NULL OR decided_by_user_id <> requester_user_id)
);

-- 4. SLA Clock Tracking (`Start / Pause / Resume / Stop`)
CREATE TABLE core_work.work_item_slas (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    work_item_id        UUID NOT NULL REFERENCES core_work.work_items(id) ON DELETE CASCADE,
    sla_name            TEXT NOT NULL,
    target_metric       TEXT NOT NULL CHECK (target_metric IN ('RESPONSE', 'RESOLUTION')),
    stage               TEXT NOT NULL CHECK (stage IN ('IN_PROGRESS', 'PAUSED', 'COMPLETED', 'BREACHED')) DEFAULT 'IN_PROGRESS',
    started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    paused_at           TIMESTAMPTZ,
    accumulated_pause_s INTEGER NOT NULL DEFAULT 0,
    due_at              TIMESTAMPTZ NOT NULL,
    completed_at        TIMESTAMPTZ
);
CREATE INDEX idx_work_slas_due ON core_work.work_item_slas(stage, due_at) WHERE stage = 'IN_PROGRESS';

-- 5. Partitioned Append-Only Audit Log (Zero Update/Delete for App Role)
-- Note: In PostgreSQL declarative partitioning, PRIMARY KEY must include partition column `created_at`.
CREATE TABLE core_platform.audit_logs (
    id              UUID NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    tenant_id       UUID REFERENCES core_tenancy.organizations(id),
    actor_user_id   UUID REFERENCES core_iam.users(id),
    impersonator_id UUID REFERENCES core_iam.users(id),
    action          TEXT NOT NULL,
    resource_type   TEXT NOT NULL,
    resource_id     TEXT NOT NULL,
    ip_address      INET,
    user_agent      TEXT,
    diff_json       JSONB,
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE core_platform.audit_logs_default PARTITION OF core_platform.audit_logs DEFAULT;
CREATE INDEX idx_audit_tenant_time ON core_platform.audit_logs(tenant_id, created_at DESC);

-- 6. Private S3 Document Registry & Antivirus Status
CREATE TABLE core_platform.documents (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    uploaded_by     UUID NOT NULL REFERENCES core_iam.users(id),
    module_domain   TEXT NOT NULL,
    object_key      TEXT UNIQUE NOT NULL,
    original_name   TEXT NOT NULL,
    mime_type       TEXT NOT NULL,
    byte_size       BIGINT NOT NULL CHECK (byte_size > 0),
    sha256_hex      CHAR(64),
    scan_status     TEXT NOT NULL CHECK (scan_status IN ('PENDING_SCAN', 'CLEAN', 'QUARANTINED')) DEFAULT 'PENDING_SCAN',
    sensitivity     TEXT NOT NULL DEFAULT 'STANDARD',
    expires_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Transactional Outbox Events (Guaranteed Delivery to BullMQ)
CREATE TABLE core_platform.outbox_events (
    id              UUID PRIMARY KEY,
    tenant_id       UUID REFERENCES core_tenancy.organizations(id),
    event_type      TEXT NOT NULL,
    aggregate_type  TEXT NOT NULL,
    aggregate_id    UUID NOT NULL,
    payload_json    JSONB NOT NULL,
    idempotency_key TEXT UNIQUE NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('PENDING', 'DISPATCHED', 'FAILED')) DEFAULT 'PENDING',
    attempts        INTEGER NOT NULL DEFAULT 0,
    available_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    dispatched_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_outbox_pending ON core_platform.outbox_events(status, available_at) WHERE status = 'PENDING';

-- 8. Grants & Row-Level Security
GRANT SELECT, INSERT, UPDATE ON
    core_work.work_items, core_work.work_comments,
    core_work.approval_steps, core_work.work_item_slas,
    core_platform.documents, core_platform.outbox_events
TO inhousefm_app;

-- Strictly Append-Only Audit Log Permission
GRANT SELECT, INSERT ON core_platform.audit_logs TO inhousefm_app;

ALTER TABLE core_work.work_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_work.work_items FORCE ROW LEVEL SECURITY;
CREATE POLICY p_work_items_iso ON core_work.work_items
    FOR ALL TO inhousefm_app
    USING (
        tenant_id = core_platform.current_tenant_id()
        OR counterparty_org_id = core_platform.current_tenant_id()
    )
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE core_platform.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.documents FORCE ROW LEVEL SECURITY;
CREATE POLICY p_docs_iso ON core_platform.documents
    FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE core_platform.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY p_audit_iso ON core_platform.audit_logs
    FOR ALL TO inhousefm_app
    USING (
        tenant_id = core_platform.current_tenant_id()
        OR core_platform.current_org_type() = 'PLATFORM_OPERATOR'
    )
    WITH CHECK (true);

COMMIT;
