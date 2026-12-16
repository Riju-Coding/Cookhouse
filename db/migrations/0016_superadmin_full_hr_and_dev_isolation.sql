-- ============================================================================
-- INhouseFM Migration 0016: Grant Full HRMS/Payroll Access to Platform Super Admin
-- while keeping Developers & IT Support strictly isolated from HR/Business data.
-- ============================================================================

BEGIN;

INSERT INTO core_iam.role_permissions (role_id, permission_key)
SELECT r.id, p.perm
FROM core_iam.roles r
CROSS JOIN (VALUES ('hrms.pii:read'), ('hrms.payroll:export'), ('hrms.employee:manage'), ('hrms.leave:approve')) AS p(perm)
WHERE r.tenant_id IS NULL
  AND r.slug = 'platform_super_admin'
ON CONFLICT DO NOTHING;

COMMIT;
