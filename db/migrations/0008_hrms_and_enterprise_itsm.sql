-- ============================================================================
-- INhouseFM Migration 0008: Internal HRMS, Strictly Scoped HR/Payroll Vault
-- (HRSD Confidentiality) & ServiceNow-Style Enterprise ITSM + SLAs + KB
-- ============================================================================

BEGIN;

-- 1. HRMS Employee Master, Org Hierarchy DAG & Lifecycle (`HRM-01`)
CREATE TABLE hrms.employees (
    id                      UUID PRIMARY KEY,
    tenant_id               UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- PLATFORM_OPERATOR
    user_id                 UUID NOT NULL REFERENCES core_iam.users(id),
    membership_id           UUID REFERENCES core_iam.org_memberships(id),
    employee_code           TEXT NOT NULL,
    full_name               TEXT NOT NULL,
    corporate_email         TEXT NOT NULL,
    department              TEXT NOT NULL,
    designation             TEXT NOT NULL,
    reporting_manager_id    UUID REFERENCES hrms.employees(id),
    work_mode               TEXT NOT NULL CHECK (work_mode IN ('OFFICE', 'REMOTE', 'HYBRID')) DEFAULT 'HYBRID',
    shift_name              TEXT NOT NULL DEFAULT 'GENERAL_IST',
    employment_status       TEXT NOT NULL CHECK (employment_status IN ('ACTIVE', 'ON_LEAVE', 'NOTICE', 'EXITED')) DEFAULT 'ACTIVE',
    hire_date               DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, employee_code),
    UNIQUE (tenant_id, user_id)
);
CREATE INDEX idx_hrms_emp_manager ON hrms.employees(tenant_id, reporting_manager_id);

-- 2. Geofenced Attendance & WFH Clock Logs (`HRM-02`)
CREATE TABLE hrms.attendance_logs (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    employee_id     UUID NOT NULL REFERENCES hrms.employees(id),
    work_date       DATE NOT NULL,
    work_mode       TEXT NOT NULL CHECK (work_mode IN ('OFFICE', 'REMOTE', 'FIELD')),
    clock_in_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    clock_out_at    TIMESTAMPTZ,
    geo_lat         NUMERIC(9,6),
    geo_lng         NUMERIC(9,6),
    status          TEXT NOT NULL CHECK (status IN ('PRESENT', 'WFH', 'HALF_DAY', 'ABSENT')) DEFAULT 'PRESENT',
    UNIQUE (employee_id, work_date)
);

-- 3. Leave & WFH Requests Bound to `core_work.work_items` (`HRM-02`)
CREATE TABLE hrms.leave_wfh_requests (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    employee_id         UUID NOT NULL REFERENCES hrms.employees(id),
    request_kind        TEXT NOT NULL CHECK (request_kind IN ('ANNUAL_LEAVE', 'SICK_LEAVE', 'CASUAL_LEAVE', 'WFH')),
    start_date          DATE NOT NULL,
    end_date            DATE NOT NULL,
    reason              TEXT NOT NULL,
    work_item_id        UUID NOT NULL REFERENCES core_work.work_items(id),
    approver_user_id    UUID REFERENCES core_iam.users(id),
    approval_status     TEXT NOT NULL CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')) DEFAULT 'PENDING',
    decided_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_dates_valid CHECK (end_date >= start_date)
);

-- 4. Strictly Isolated Confidential Compensation & Payroll Schema (`HRM-04` - HRSD Pattern)
-- Locked via KMS envelope encryption + PostgreSQL RLS requiring explicit HR scope.
CREATE TABLE hrms_restricted.compensation_records (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    employee_id         UUID UNIQUE NOT NULL REFERENCES hrms.employees(id),
    monthly_ctc_enc     BYTEA NOT NULL, -- KMS AES-256-GCM encrypted numeric string
    bank_account_enc    BYTEA NOT NULL, -- KMS AES-256-GCM encrypted
    pan_enc             BYTEA,          -- KMS AES-256-GCM encrypted
    tax_regime          TEXT NOT NULL CHECK (tax_regime IN ('NEW', 'OLD')) DEFAULT 'NEW',
    updated_by          UUID NOT NULL REFERENCES core_iam.users(id),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Enterprise ITSM / Helpdesk Extension Tables (`ITS-01`..`ITS-04`)
CREATE TABLE itsm.assignment_groups (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    name            TEXT NOT NULL,
    desk_domain     TEXT NOT NULL CHECK (desk_domain IN ('IT', 'HR', 'OPS', 'FACILITIES', 'FINANCE')),
    lead_user_id    UUID REFERENCES core_iam.users(id),
    UNIQUE (tenant_id, desk_domain, name)
);

CREATE TABLE itsm.catalog_items (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    desk_domain         TEXT NOT NULL CHECK (desk_domain IN ('IT', 'HR', 'OPS', 'FACILITIES', 'FINANCE')),
    name                TEXT NOT NULL,
    description         TEXT,
    default_priority    SMALLINT NOT NULL DEFAULT 3 CHECK (default_priority BETWEEN 1 AND 4),
    sla_hours           INTEGER NOT NULL DEFAULT 24 CHECK (sla_hours > 0),
    requires_approval   BOOLEAN NOT NULL DEFAULT false,
    is_active           BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE itsm.ticket_details (
    work_item_id            UUID PRIMARY KEY REFERENCES core_work.work_items(id) ON DELETE CASCADE,
    tenant_id               UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    desk_domain             TEXT NOT NULL CHECK (desk_domain IN ('IT', 'HR', 'OPS', 'FACILITIES', 'FINANCE')),
    category                TEXT NOT NULL,
    impact                  SMALLINT NOT NULL DEFAULT 3 CHECK (impact BETWEEN 1 AND 3),
    urgency                 SMALLINT NOT NULL DEFAULT 3 CHECK (urgency BETWEEN 1 AND 4),
    assignment_group_id     UUID REFERENCES itsm.assignment_groups(id),
    resolution_notes        TEXT,
    problem_rca_summary     TEXT,
    known_error_workaround  TEXT,
    change_risk             TEXT CHECK (change_risk IS NULL OR change_risk IN ('LOW', 'MEDIUM', 'HIGH')),
    linked_problem_id       UUID REFERENCES core_work.work_items(id)
);

CREATE TABLE itsm.kb_articles (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    title           TEXT NOT NULL,
    slug            TEXT NOT NULL,
    desk_domain     TEXT NOT NULL CHECK (desk_domain IN ('IT', 'HR', 'OPS', 'FACILITIES', 'FINANCE')),
    audience        TEXT NOT NULL CHECK (audience IN ('INTERNAL', 'EXTERNAL_AND_INTERNAL')) DEFAULT 'INTERNAL',
    body_markdown   TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED')) DEFAULT 'DRAFT',
    author_user_id  UUID NOT NULL REFERENCES core_iam.users(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, slug)
);

-- 6. Grants & Strict Row-Level Security
GRANT SELECT, INSERT, UPDATE ON
    hrms.employees, hrms.attendance_logs, hrms.leave_wfh_requests,
    hrms_restricted.compensation_records,
    itsm.assignment_groups, itsm.catalog_items, itsm.ticket_details, itsm.kb_articles
TO inhousefm_app;

-- Standard Tenant RLS on `hrms` & `itsm` tables
DO $$
DECLARE
    tbl TEXT;
    std_tables TEXT[] := ARRAY[
        'hrms.employees',
        'hrms.attendance_logs',
        'hrms.leave_wfh_requests',
        'itsm.assignment_groups',
        'itsm.catalog_items',
        'itsm.ticket_details',
        'itsm.kb_articles'
    ];
BEGIN
    FOREACH tbl IN ARRAY std_tables LOOP
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format(
            'CREATE POLICY p_workplace_iso ON %s FOR ALL TO inhousefm_app USING (tenant_id = core_platform.current_tenant_id()) WITH CHECK (tenant_id = core_platform.current_tenant_id())',
            tbl
        );
    END LOOP;
END
$$;

-- Hard Dual-Gate RLS on `hrms_restricted.compensation_records`:
-- Requires BOTH matching tenant_id AND `app.current_hr_scope = 'GRANTED'` (even Super Admin / IT Support gets 0 rows!)
ALTER TABLE hrms_restricted.compensation_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms_restricted.compensation_records FORCE ROW LEVEL SECURITY;
CREATE POLICY p_hrms_restricted_gate ON hrms_restricted.compensation_records
    FOR ALL TO inhousefm_app
    USING (
        tenant_id = core_platform.current_tenant_id()
        AND current_setting('app.current_hr_scope', true) = 'GRANTED'
    )
    WITH CHECK (
        tenant_id = core_platform.current_tenant_id()
        AND current_setting('app.current_hr_scope', true) = 'GRANTED'
    );

-- 7. Seed Internal Workplace Permissions
INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('hrms.employee:manage', 'hrms', 'Manage internal employee master, hierarchy and onboarding', 'CONFIDENTIAL'),
    ('hrms.attendance:self', 'hrms', 'Record own attendance, leave and WFH requests', 'STANDARD'),
    ('hrms.leave:approve', 'hrms', 'Approve/reject team Leave and WFH requests', 'STANDARD'),
    ('itsm.ticket:triage', 'itsm', 'Triage, assign, pause SLA and resolve ITSM tickets', 'STANDARD'),
    ('itsm.kb:publish', 'itsm', 'Author and publish enterprise Knowledge Base articles', 'STANDARD')
ON CONFLICT (key) DO NOTHING;

COMMIT;
