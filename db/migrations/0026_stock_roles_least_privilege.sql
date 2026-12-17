-- ============================================================================
-- INhouseFM Migration 0026: Stock access is granted only by explicit stock roles
--   * New permission stock.department:manage (issue departments master data)
--   * 0025 seeding linked stock permission sets to broad vendor roles
--     (Kitchen Manager, Executive Chef, Site Supervisor). Those roles are held by
--     most vendor staff, so stock access must come from the dedicated roles
--     instead: Stock Viewer, Store Keeper, Stock Controller (seeded in code),
--     plus Vendor Owner / Procurement & Accounts.
-- ============================================================================

BEGIN;

INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('stock.department:manage', 'stock', 'Create, rename and remove stock issue departments', 'CONFIDENTIAL')
ON CONFLICT (key) DO NOTHING;

DELETE FROM core_iam.role_permission_sets rps
USING core_iam.roles r, core_iam.permission_sets s
WHERE rps.role_id = r.id
  AND rps.set_id = s.id
  AND r.tenant_id IS NULL
  AND r.slug IN ('vendor_kitchen_manager', 'vendor_executive_chef', 'vendor_site_supervisor')
  AND s.tenant_id IS NULL
  AND s.slug IN ('stock_viewer', 'stock_store_keeper', 'stock_controller');

COMMIT;
