-- ============================================================================
-- INhouseFM Migration 0012: Unified Standard Employee HRMS Architecture &
-- Strict Ecosystem Role-Separation Firewall (`PLATFORM_OPERATOR` / `VENDOR` / `CLIENT`)
-- ============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS people;
GRANT USAGE ON SCHEMA people TO inhousefm_app;

-- 1. Organization-Level Standard HRMS Configuration (Opt-in toggle for Client/Vendor HRMS)
CREATE TABLE people.org_hrms_settings (
    tenant_id             UUID PRIMARY KEY REFERENCES core_tenancy.organizations(id),
    hrms_enabled          BOOLEAN NOT NULL DEFAULT true,
    attendance_mode       TEXT NOT NULL CHECK (attendance_mode IN ('GEOFENCED', 'BIOMETRIC', 'SHIFT_ONLY', 'DISABLED')) DEFAULT 'GEOFENCED',
    leave_wfh_enabled     BOOLEAN NOT NULL DEFAULT true,
    payroll_vault_enabled BOOLEAN NOT NULL DEFAULT false,
    employee_code_prefix  TEXT NOT NULL DEFAULT 'EMP',
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_org_hrms_settings_updated_at
    BEFORE UPDATE ON people.org_hrms_settings
    FOR EACH ROW EXECUTE FUNCTION core_platform.set_updated_at();

-- 2. Canonical Unified Employee Format Across Internal, Vendor & Client Workforces
CREATE TABLE people.unified_employees (
    id                      UUID PRIMARY KEY,
    tenant_id               UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    ecosystem_type          TEXT NOT NULL CHECK (ecosystem_type IN ('PLATFORM_OPERATOR', 'VENDOR', 'CLIENT')),
    user_id                 UUID REFERENCES core_iam.users(id),
    membership_id           UUID REFERENCES core_iam.org_memberships(id),
    employee_code           TEXT NOT NULL,
    full_name               TEXT NOT NULL,
    official_email          TEXT,
    phone_e164              TEXT,
    department              TEXT NOT NULL DEFAULT 'General',
    designation             TEXT NOT NULL DEFAULT 'Staff',
    reporting_manager_id    UUID REFERENCES people.unified_employees(id),
    work_location_id        UUID REFERENCES core_tenancy.org_locations(id),
    shift_name              TEXT NOT NULL DEFAULT 'GENERAL_IST',
    employment_type         TEXT NOT NULL CHECK (employment_type IN ('FULL_TIME', 'CONTRACT', 'PART_TIME', 'THIRD_PARTY')) DEFAULT 'FULL_TIME',
    work_mode               TEXT NOT NULL CHECK (work_mode IN ('OFFICE', 'ONSITE_KITCHEN', 'FIELD', 'REMOTE', 'HYBRID')) DEFAULT 'OFFICE',
    joining_date            DATE NOT NULL DEFAULT CURRENT_DATE,
    lifecycle_status        TEXT NOT NULL CHECK (lifecycle_status IN ('INVITED', 'ACTIVE', 'ON_LEAVE', 'NOTICE', 'OFFBOARDED')) DEFAULT 'ACTIVE',
    emergency_contact_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
    kyc_summary_json        JSONB NOT NULL DEFAULT '{}'::jsonb,
    hrms_employee_id        UUID REFERENCES hrms.employees(id),
    vendor_crew_id          UUID REFERENCES erp_vendor.vendor_crew(id),
    client_employee_id      UUID REFERENCES client_meal.client_employees(id),
    legacy_fs_id            TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, employee_code)
);

CREATE INDEX idx_unified_emp_tenant_eco ON people.unified_employees(tenant_id, ecosystem_type, lifecycle_status);
CREATE UNIQUE INDEX idx_unified_emp_email ON people.unified_employees(tenant_id, lower(official_email)) WHERE official_email IS NOT NULL;
CREATE INDEX idx_unified_emp_legacy ON people.unified_employees(tenant_id, legacy_fs_id) WHERE legacy_fs_id IS NOT NULL;

CREATE TRIGGER trg_unified_employees_updated_at
    BEFORE UPDATE ON people.unified_employees
    FOR EACH ROW EXECUTE FUNCTION core_platform.set_updated_at();

-- 3. Strict Database Role-Separation Firewall (`PLATFORM_OPERATOR` != `VENDOR` != `CLIENT`)
CREATE OR REPLACE FUNCTION core_iam.enforce_role_org_scope()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core_iam, core_tenancy, pg_catalog
AS $$
DECLARE
    v_org_type TEXT;
    v_role_scope TEXT;
    v_role_slug TEXT;
BEGIN
    SELECT o.org_type::text
      INTO v_org_type
      FROM core_iam.org_memberships m
      JOIN core_tenancy.organizations o ON o.id = m.tenant_id
     WHERE m.id = NEW.membership_id;

    SELECT r.org_type_scope::text, r.slug
      INTO v_role_scope, v_role_slug
      FROM core_iam.roles r
     WHERE r.id = NEW.role_id;

    IF v_role_scope IS NOT NULL AND v_org_type IS NOT NULL AND v_role_scope <> v_org_type THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = format(
                'ROLE_SCOPE_MISMATCH: Role "%s" (%s) cannot be granted inside %s organization.',
                v_role_slug, v_role_scope, v_org_type
            );
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_enforce_role_org_firewall
    BEFORE INSERT OR UPDATE ON core_iam.membership_roles
    FOR EACH ROW EXECUTE FUNCTION core_iam.enforce_role_org_scope();

-- 4. Grants & Strict FORCE ROW LEVEL SECURITY
GRANT SELECT, INSERT, UPDATE ON
    people.org_hrms_settings,
    people.unified_employees
TO inhousefm_app;

ALTER TABLE people.org_hrms_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE people.org_hrms_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY p_org_hrms_settings_iso ON people.org_hrms_settings
    FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE people.unified_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE people.unified_employees FORCE ROW LEVEL SECURITY;
CREATE POLICY p_unified_employees_iso ON people.unified_employees
    FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

-- 5. Seed Unified People & Role Permissions
INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('people.directory:read', 'people', 'View standardized employee directory, hierarchy and org roles', 'STANDARD'),
    ('people.directory:manage', 'people', 'Create, bulk-import, offboard standard employees and assign scoped roles', 'CONFIDENTIAL'),
    ('people.hrms_config:manage', 'people', 'Configure organization-level standard HRMS module settings', 'CONFIDENTIAL')
ON CONFLICT (key) DO NOTHING;

COMMIT;
