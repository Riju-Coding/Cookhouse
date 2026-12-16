-- ============================================================================
-- INhouseFM Migration 0010: No-Code Automation Flow Studio (AUT-01),
-- Enterprise BI Analytics & Async Reports (ANL-01), and Employee Mobile BFF
-- Extensions (CLI-08)
-- ============================================================================

BEGIN;

-- 1. No-Code Automation Flow Studio (`AUT-01`)
CREATE TABLE automation.flows (
    id                      UUID PRIMARY KEY,
    tenant_id               UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    name                    TEXT NOT NULL,
    trigger_event           TEXT NOT NULL,
    cron_expr               TEXT,
    status                  TEXT NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED')) DEFAULT 'DRAFT',
    dry_run_only            BOOLEAN NOT NULL DEFAULT true,
    definition_json         JSONB NOT NULL,
    outbound_webhook_url    TEXT,
    webhook_secret_enc      BYTEA,
    created_by              UUID NOT NULL REFERENCES core_iam.users(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);

CREATE TRIGGER trg_automation_flows_updated_at
    BEFORE UPDATE ON automation.flows
    FOR EACH ROW EXECUTE FUNCTION core_platform.set_updated_at();

CREATE TABLE automation.flow_executions (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    flow_id             UUID NOT NULL REFERENCES automation.flows(id) ON DELETE CASCADE,
    correlation_id      TEXT NOT NULL,
    recursion_depth     INTEGER NOT NULL CHECK (recursion_depth >= 0 AND recursion_depth <= 5),
    steps_executed      INTEGER NOT NULL CHECK (steps_executed >= 0 AND steps_executed <= 100),
    execution_mode      TEXT NOT NULL CHECK (execution_mode IN ('DRY_RUN', 'LIVE')),
    status              TEXT NOT NULL CHECK (status IN ('COMPLETED', 'BLOCKED_CYCLE', 'BLOCKED_QUOTA', 'FAILED')),
    step_trace_json     JSONB NOT NULL DEFAULT '[]'::jsonb,
    executed_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_auto_exec_cycle ON automation.flow_executions(tenant_id, flow_id, correlation_id);

-- 2. Enterprise BI Snapshots & Async Report Factory (`ANL-01`)
CREATE TABLE analytics.kpi_snapshots (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    snapshot_date       DATE NOT NULL,
    org_type            TEXT NOT NULL CHECK (org_type IN ('PLATFORM_OPERATOR', 'VENDOR', 'CLIENT')),
    domain_metrics_json JSONB NOT NULL,
    computed_by         UUID NOT NULL REFERENCES core_iam.users(id),
    computed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, snapshot_date, org_type)
);

CREATE TABLE analytics.report_jobs (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    report_type         TEXT NOT NULL CHECK (report_type IN ('VENDOR_BILLING_GST', 'CLIENT_CONSUMPTION_SUBSIDY', 'WORKPLACE_SLA_DORA', 'EXECUTIVE_PACK')),
    output_format       TEXT NOT NULL CHECK (output_format IN ('JSON', 'CSV', 'XLSX_SPEC')) DEFAULT 'CSV',
    status              TEXT NOT NULL CHECK (status IN ('QUEUED', 'COMPLETED', 'FAILED')) DEFAULT 'QUEUED',
    filters_json        JSONB NOT NULL DEFAULT '{}'::jsonb,
    row_count           INTEGER NOT NULL DEFAULT 0,
    artifact_checksum   TEXT,
    preview_payload     TEXT,
    requested_by        UUID NOT NULL REFERENCES core_iam.users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at        TIMESTAMPTZ
);

-- 3. Employee Mobile BFF Extensions (`CLI-08`)
CREATE TABLE client_meal.mobile_devices (
    id                      UUID PRIMARY KEY,
    tenant_id               UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    employee_id             UUID NOT NULL REFERENCES client_meal.client_employees(id) ON DELETE CASCADE,
    device_uuid             TEXT NOT NULL,
    platform                TEXT NOT NULL CHECK (platform IN ('ANDROID', 'IOS', 'PWA')),
    app_version             TEXT NOT NULL,
    push_token_enc          BYTEA,
    push_token_fingerprint  TEXT,
    is_active               BOOLEAN NOT NULL DEFAULT true,
    last_seen_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, employee_id, device_uuid)
);

CREATE TABLE client_meal.meal_feedback (
    id                      UUID PRIMARY KEY,
    tenant_id               UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Client Org
    employee_id             UUID NOT NULL REFERENCES client_meal.client_employees(id),
    vendor_org_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    order_id                UUID NOT NULL REFERENCES client_meal.meal_orders(id) ON DELETE CASCADE,
    rating                  INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
    comment                 TEXT,
    complaint_work_item_id  UUID REFERENCES core_work.work_items(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, order_id)
);

-- 4. Runtime Grants & Mandatory FORCE ROW LEVEL SECURITY
GRANT SELECT, INSERT, UPDATE ON
    automation.flows, automation.flow_executions,
    analytics.kpi_snapshots, analytics.report_jobs,
    client_meal.mobile_devices, client_meal.meal_feedback
TO inhousefm_app;

DO $$
DECLARE
    tbl TEXT;
    s6_private_tables TEXT[] := ARRAY[
        'automation.flows',
        'automation.flow_executions',
        'analytics.kpi_snapshots',
        'analytics.report_jobs',
        'client_meal.mobile_devices'
    ];
BEGIN
    FOREACH tbl IN ARRAY s6_private_tables LOOP
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format(
            'CREATE POLICY p_s6_tenant_iso ON %s FOR ALL TO inhousefm_app USING (tenant_id = core_platform.current_tenant_id()) WITH CHECK (tenant_id = core_platform.current_tenant_id())',
            tbl
        );
    END LOOP;
END
$$;

-- Meal feedback: Client owns/submits; assigned Vendor may read aggregated/meal satisfaction for its orders
ALTER TABLE client_meal.meal_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.meal_feedback FORCE ROW LEVEL SECURITY;
CREATE POLICY p_meal_feedback_read ON client_meal.meal_feedback FOR SELECT TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id() OR vendor_org_id = core_platform.current_tenant_id());
CREATE POLICY p_meal_feedback_write ON client_meal.meal_feedback FOR INSERT TO inhousefm_app
    WITH CHECK (tenant_id = core_platform.current_tenant_id());
CREATE POLICY p_meal_feedback_update ON client_meal.meal_feedback FOR UPDATE TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

-- 5. Seed Stage 6 Permissions
INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('automation.flow:manage', 'automation', 'Create, dry-run test, and trigger automation workflows', 'STANDARD'),
    ('automation.flow:activate', 'automation', 'Promote automation flows to ACTIVE live execution and webhooks', 'CONFIDENTIAL'),
    ('analytics.bi:read', 'analytics', 'Query read-only BI dashboards and executive KPI snapshots', 'STANDARD'),
    ('analytics.report:export', 'analytics', 'Generate CSV/JSON/XLSX executive report exports', 'CONFIDENTIAL'),
    ('client.mobile:self', 'client_meal', 'Employee mobile app self-service feed, orders, QR, wallet & feedback', 'STANDARD')
ON CONFLICT (key) DO NOTHING;

COMMIT;
