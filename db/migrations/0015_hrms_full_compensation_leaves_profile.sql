-- ============================================================================
-- INhouseFM Migration 0015: Full HRMS 360° Employee Profile, Leave Quotas &
-- Encrypted Salary Structure Breakup (`hrms_restricted.compensation_structures`)
-- ============================================================================

BEGIN;

-- 1. Extended HR Profile Attributes on Unified Employee Master
ALTER TABLE people.unified_employees
    ADD COLUMN IF NOT EXISTS gender TEXT CHECK (gender IS NULL OR gender IN ('MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY')),
    ADD COLUMN IF NOT EXISTS date_of_birth DATE,
    ADD COLUMN IF NOT EXISTS blood_group TEXT,
    ADD COLUMN IF NOT EXISTS current_address TEXT,
    ADD COLUMN IF NOT EXISTS probation_end_date DATE;

-- 2. Extend Attendance & Leave/WFH tables to work seamlessly across ALL ecosystems
--    (Internal, Vendor & Client unified employees when HRMS is enabled)
ALTER TABLE hrms.attendance_logs
    ALTER COLUMN employee_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS unified_employee_id UUID REFERENCES people.unified_employees(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_hrms_att_unified_day
    ON hrms.attendance_logs(unified_employee_id, work_date)
    WHERE unified_employee_id IS NOT NULL;

ALTER TABLE hrms.leave_wfh_requests
    ALTER COLUMN employee_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS unified_employee_id UUID REFERENCES people.unified_employees(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS days_count NUMERIC(4,1) NOT NULL DEFAULT 1.0;

-- 3. Annual Leave Quota & Balance Ledger (`hrms.leave_balances`)
CREATE TABLE IF NOT EXISTS hrms.leave_balances (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    unified_employee_id UUID NOT NULL REFERENCES people.unified_employees(id) ON DELETE CASCADE,
    leave_year          SMALLINT NOT NULL DEFAULT EXTRACT(YEAR FROM CURRENT_DATE)::smallint,
    leave_type          TEXT NOT NULL CHECK (leave_type IN ('ANNUAL_LEAVE', 'SICK_LEAVE', 'CASUAL_LEAVE', 'WFH')),
    allocated_days      NUMERIC(5,1) NOT NULL DEFAULT 12.0,
    used_days           NUMERIC(5,1) NOT NULL DEFAULT 0.0,
    pending_days        NUMERIC(5,1) NOT NULL DEFAULT 0.0,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, unified_employee_id, leave_year, leave_type)
);

CREATE TRIGGER trg_hrms_leave_balances_updated_at
    BEFORE UPDATE ON hrms.leave_balances
    FOR EACH ROW EXECUTE FUNCTION core_platform.set_updated_at();

-- 4. Strictly Isolated Salary Breakup & Statutory Vault (`hrms_restricted.compensation_structures`)
--    Protected by KMS AES-256-GCM encryption + Dual-Gate RLS (`tenant_id` + `app.current_hr_scope = 'GRANTED'`).
CREATE TABLE IF NOT EXISTS hrms_restricted.compensation_structures (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    unified_employee_id UUID UNIQUE NOT NULL REFERENCES people.unified_employees(id) ON DELETE CASCADE,
    effective_from      DATE NOT NULL DEFAULT CURRENT_DATE,
    pay_frequency       TEXT NOT NULL CHECK (pay_frequency IN ('MONTHLY', 'BIWEEKLY', 'WEEKLY')) DEFAULT 'MONTHLY',
    currency            TEXT NOT NULL DEFAULT 'INR',
    tax_regime          TEXT NOT NULL CHECK (tax_regime IN ('NEW', 'OLD')) DEFAULT 'NEW',
    breakup_enc         BYTEA NOT NULL,
    bank_account_enc    BYTEA NOT NULL,
    ifsc_enc            BYTEA,
    pan_enc             BYTEA,
    uan_enc             BYTEA,
    esic_enc            BYTEA,
    updated_by          UUID NOT NULL REFERENCES core_iam.users(id),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Grants & Strict Row-Level Security
GRANT SELECT, INSERT, UPDATE ON
    hrms.leave_balances,
    hrms_restricted.compensation_structures
TO inhousefm_app;

ALTER TABLE hrms.leave_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms.leave_balances FORCE ROW LEVEL SECURITY;
CREATE POLICY p_hrms_leave_balances_iso ON hrms.leave_balances
    FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE hrms_restricted.compensation_structures ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms_restricted.compensation_structures FORCE ROW LEVEL SECURITY;
CREATE POLICY p_hrms_restricted_comp_struct_gate ON hrms_restricted.compensation_structures
    FOR ALL TO inhousefm_app
    USING (
        tenant_id = core_platform.current_tenant_id()
        AND current_setting('app.current_hr_scope', true) = 'GRANTED'
    )
    WITH CHECK (
        tenant_id = core_platform.current_tenant_id()
        AND current_setting('app.current_hr_scope', true) = 'GRANTED'
    );

-- 6. Grant scoped HRSD payroll permissions to Vendor/Client HR/Owner roles (within their own org only).
--    NOTE: Internal `platform_super_admin` and engineering roles remain strictly excluded.
INSERT INTO core_iam.role_permissions (role_id, permission_key)
SELECT r.id, p.perm
FROM core_iam.roles r
CROSS JOIN (VALUES ('hrms.pii:read'), ('hrms.payroll:export')) AS p(perm)
WHERE r.tenant_id IS NULL
  AND r.slug IN ('vendor_owner', 'vendor_hr_manager', 'client_corp_admin', 'client_hr_admin')
ON CONFLICT DO NOTHING;

COMMIT;
