import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { setStockClockForTest } from "@/src/modules/vendor-erp/stock-change-audit.service";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { ensureSystemRolesSeeded, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import { createUserAccount, grantOrgMembership } from "@/src/core/iam/auth.service";
import { getLegacySessionProfile, type LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import {
  loadUserPermissionsAcrossMemberships,
  routesForPermissions,
  SYSTEM_PERMISSION_SETS,
} from "@/src/core/iam/permission-catalog";
import {
  addLegacyIssuesBatch,
  addLegacyPurchasesBatch,
  createLegacyStockDepartment,
  deleteLegacyIssue,
  deleteLegacyPurchase,
  upsertLegacyOpeningSnapshots,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";
import { assertStockViewer, assertStockWriter } from "@/src/modules/vendor-erp/stock-access";

const PASSWORD = "Saffron-Kitchen-48-Store";

function callerWith(setSlug: keyof typeof SYSTEM_PERMISSION_SETS | null, email: string): LegacyCallerContext {
  return {
    coreUserId: null,
    legacyUserId: `fs_${email}`,
    email,
    userType: "vendor_staff",
    isSuperAdmin: false,
    isAdminManager: false,
    vendorId: "vnd_1",
    companyIds: [],
    permissions: new Set(setSlug ? SYSTEM_PERMISSION_SETS[setSlug].permissions : []),
  };
}

const storeKeeper = callerWith("stock_store_keeper", "store@perm.test");
const viewer = callerWith("stock_viewer", "viewer@perm.test");
const controller = callerWith("stock_controller", "controller@perm.test");
// A vendor staff member with no stock role: the old rule (any vendor_staff may write) must not apply.
const kitchenStaff = callerWith(null, "kitchen@perm.test");

const purchase = (id: string) => ({
  id,
  date: "2026-12-17",
  ingredientId: "ing_perm_1",
  ingredientName: "Basmati Rice",
  unit: "Kg",
  qty: 10,
  rate: 90,
  amount: 900,
});

const issue = (id: string) => ({
  id,
  date: "2026-12-17",
  ingredientId: "ing_perm_1",
  ingredientName: "Basmati Rice",
  unit: "Kg",
  qty: 2,
  rate: 90,
  amount: 180,
  targetType: "vendor_department",
  issueCategory: "Main Kitchen",
});

describe("Stock permission enforcement (pre-launch)", () => {
  let vendorId: string;

  beforeAll(async () => {
    // Fixed test dates: pin "today" so they stay inside the open (no approval needed) window.
    setStockClockForTest("2026-12-17");
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();

    const vendor = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Cookhouse",
      displayName: "Cookhouse",
      slug: "perm-cookhouse",
    });
    vendorId = vendor.id;
  });

  afterAll(async () => {
    setStockClockForTest(null);
    await closeDbPools();
  });

  it("Store Keeper records purchases and issues but cannot touch opening stock, delete, or manage departments", async () => {
    await expect(addLegacyPurchasesBatch(storeKeeper, [purchase("pur_perm_1")])).resolves.toMatchObject({ count: 1 });
    await expect(addLegacyIssuesBatch(storeKeeper, [issue("iss_perm_1")])).resolves.toMatchObject({ count: 1 });

    await expect(
      upsertLegacyOpeningSnapshots(storeKeeper, [
        { effectiveDate: "2026-12-17", ingredientId: "ing_perm_1", openingQty: 5, unit: "Kg", rate: 90 },
      ])
    ).rejects.toThrow("stock.opening:edit");
    await expect(deleteLegacyPurchase(storeKeeper, "pur_perm_1")).rejects.toThrow("stock.purchase:delete");
    await expect(deleteLegacyIssue(storeKeeper, "iss_perm_1")).rejects.toThrow("stock.issue:delete");
    await expect(createLegacyStockDepartment(storeKeeper, { name: "Rogue Dept" })).rejects.toThrow(
      "stock.department:manage"
    );
  });

  it("Viewer is read-only; vendor staff without a stock role are refused entirely", async () => {
    expect(() => assertStockViewer(viewer)).not.toThrow();
    expect(() => assertStockWriter(viewer)).toThrow();
    await expect(addLegacyPurchasesBatch(viewer, [purchase("pur_perm_2")])).rejects.toThrow("stock.purchase:create");

    expect(() => assertStockViewer(kitchenStaff)).toThrow();
    await expect(addLegacyPurchasesBatch(kitchenStaff, [purchase("pur_perm_3")])).rejects.toThrow(
      "stock.purchase:create"
    );
    await expect(addLegacyIssuesBatch(kitchenStaff, [issue("iss_perm_3")])).rejects.toThrow("stock.issue:create");
  });

  it("Stock Controller can edit opening stock and delete entries; super admin bypasses checks", async () => {
    await expect(
      upsertLegacyOpeningSnapshots(controller, [
        { effectiveDate: "2026-12-17", ingredientId: "ing_perm_1", openingQty: 5, unit: "Kg", rate: 90 },
      ])
    ).resolves.toMatchObject({ count: 1 });
    await expect(deleteLegacyPurchase(controller, "pur_perm_1")).resolves.toMatchObject({ applied: true });

    const superAdmin: LegacyCallerContext = { ...kitchenStaff, isSuperAdmin: true, userType: "super_admin" };
    await expect(deleteLegacyIssue(superAdmin, "iss_perm_1")).resolves.toMatchObject({ applied: true });
  });

  it("system roles map to the right permission sets; broad vendor roles carry no stock access", async () => {
    const cases: Array<[string, string[], string[]]> = [
      ["vendor_store_keeper", ["stock.purchase:create", "stock.issue:create"], ["stock.opening:edit", "stock.purchase:delete"]],
      ["vendor_stock_viewer", ["stock.ledger:view"], ["stock.purchase:create"]],
      ["vendor_stock_controller", ["stock.opening:edit", "stock.department:manage", "stock.import:run"], []],
      ["vendor_kitchen_manager", [], ["stock.ledger:view", "stock.purchase:create"]],
      ["vendor_site_supervisor", [], ["stock.ledger:view"]],
    ];

    for (const [role, has, lacks] of cases) {
      const user = await createUserAccount({ email: `${role}@perm.test`, fullName: role, password: PASSWORD });
      await grantOrgMembership(null, { userId: user.id, tenantId: vendorId, roleSlugs: [role] });
      const perms = await withSystemTx((tx) => loadUserPermissionsAcrossMemberships(tx, user.id));
      for (const key of has) expect(perms.has(key), `${role} should have ${key}`).toBe(true);
      for (const key of lacks) expect(perms.has(key), `${role} should not have ${key}`).toBe(false);
    }
  });

  it("system roles stay unique per slug across repeated seeding", async () => {
    await Promise.all([ensureSystemRolesSeeded(), ensureSystemRolesSeeded()]);
    const dups = await withSystemTx((tx) =>
      tx.query("SELECT slug FROM core_iam.roles WHERE tenant_id IS NULL GROUP BY slug HAVING count(*) > 1")
    );
    expect(dups.rows).toEqual([]);

    await expect(
      withSystemTx((tx) =>
        tx.query(
          `INSERT INTO core_iam.roles (id, tenant_id, name, slug, org_type_scope, is_system)
           VALUES ('01900000-0000-7000-8000-0000000002f1', NULL, 'Copy', 'vendor_store_keeper', 'VENDOR', true)`
        )
      )
    ).rejects.toThrow();
  });

  it("the stock page appears in the menu exactly when a stock view permission is held", async () => {
    expect(routesForPermissions(new Set(["stock.ledger:view"]))).toContain("/admin/stock-management");
    expect(routesForPermissions(new Set(["org.location:read"]))).not.toContain("/admin/stock-management");

    const user = await createUserAccount({ email: "menu-keeper@perm.test", fullName: "Menu Keeper", password: PASSWORD });
    await grantOrgMembership(null, { userId: user.id, tenantId: vendorId, roleSlugs: ["vendor_store_keeper"] });
    const permissions = await withSystemTx((tx) => loadUserPermissionsAcrossMemberships(tx, user.id));

    const session = await getLegacySessionProfile({
      coreUserId: user.id,
      legacyUserId: "",
      email: "menu-keeper@perm.test",
      userType: "company_user",
      isSuperAdmin: false,
      isAdminManager: false,
      vendorId: "",
      companyIds: [],
      permissions,
    });
    expect(session.isSuperAdmin).toBe(false);
    expect(session.allowedRoutes).toContain("/admin/stock-management");
    expect(session.allowedRoutes).not.toContain("__ALL__");
    expect(session.profile.permissions?.["stock.purchase:create"]).toBe(true);
    expect(session.profile.permissions?.["stock.opening:edit"]).toBeUndefined();
  });
});
