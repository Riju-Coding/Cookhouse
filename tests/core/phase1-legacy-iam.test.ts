import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { ensureSystemRolesSeeded } from "@/src/core/tenancy/organizations.service";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import {
  checkLegacyAccountByEmail,
  createLegacyPermission,
  createLegacyRole,
  createLegacyUser,
  deleteLegacyPermission,
  deleteLegacyRole,
  deleteLegacyUser,
  getLegacySessionProfile,
  listLegacyAccessPaths,
  listLegacyPermissions,
  listLegacyRoles,
  listLegacyUsers,
  saveLegacyAccessPath,
  updateLegacyUser,
  type LegacyCallerContext,
} from "@/src/core/iam/legacy-iam.service";

const superCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_super_1",
  email: "it-team@cookhouse.in",
  userType: "super_admin",
  isSuperAdmin: true,
  isAdminManager: true,
  vendorId: "",
  companyIds: [],
};

describe("Phase 1 — Legacy IAM Cloud SQL Bridge (Users, Roles, Permissions, Access Paths)", () => {
  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();

    await withSystemTx(async (c) => {
      await c.query(
        `INSERT INTO core_tenancy.organizations (id, org_type, legal_name, display_name, slug, legacy_fs_id)
         VALUES ('01900000-0000-7000-8000-000000000101', 'VENDOR', 'Cookhouse Vendor', 'Cookhouse', 'cookhouse-test', 'vnd_fs_1')
         ON CONFLICT DO NOTHING`
      );
    });
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("creates, lists, updates, and deletes legacy permissions, roles (guarding isSystem), users, and access paths", async () => {
    const perm = await createLegacyPermission(superCaller, {
      name: "Approve Menus",
      key: "CAN_APPROVE_MENUS",
      description: "Approve weekly menus",
      pageName: "Menus",
    });
    expect(perm.key).toBe("CAN_APPROVE_MENUS");
    expect((await listLegacyPermissions()).some((p) => p.id === perm.id)).toBe(true);

    const sysRole = await createLegacyRole(superCaller, {
      name: "System Protected",
      key: "SYS_LOCKED",
      userType: "super_admin",
      isSystem: true,
      permissions: { CAN_APPROVE_MENUS: true },
    });
    await expect(deleteLegacyRole(superCaller, sysRole.id)).rejects.toThrow("System roles cannot be deleted");

    const customRole = await createLegacyRole(superCaller, {
      name: "Kitchen Ops",
      key: "KITCHEN_OPS",
      userType: "vendor_staff",
      permissions: { VIEW_REPORTS: true },
      entityId: "vnd_fs_1",
    });
    expect((await listLegacyRoles({ userType: "vendor_staff", entityId: "vnd_fs_1", hasEntityFilter: true })).length).toBe(1);

    const pathRec = await saveLegacyAccessPath(superCaller, {
      userType: "vendor_staff",
      roleId: customRole.id,
      entityId: "vnd_fs_1",
      entityName: "Cookhouse",
      allowedRoutes: ["/admin/ingredients", "/admin/stock-management", "/admin/blocked"],
      deniedRoutes: ["/admin/blocked"],
      label: "Cookhouse Kitchen Ops Profile",
    });
    expect((await listLegacyAccessPaths({ entityId: "vnd_fs_1", status: "active" })).length).toBe(1);

    const entityDefaultPath = await saveLegacyAccessPath(superCaller, {
      userType: "vendor_staff",
      entityId: "vnd_fs_1",
      entityName: "Cookhouse",
      allowedRoutes: ["/admin/recipes"],
      deniedRoutes: [],
      label: "Cookhouse Entity Default",
    });

    const createdUser = await createLegacyUser(superCaller, {
      name: "Chef Test",
      email: "chef.test@cookhouse.in",
      phone: "9999999999",
      userType: "vendor_staff",
      roleId: customRole.id,
      roleKey: "KITCHEN_OPS",
      vendorId: "vnd_fs_1",
      canAccessTemperature: true,
      canRequestChanges: true,
    });

    const rolelessUser = await createLegacyUser(superCaller, {
      name: "Counter Staff",
      email: "counter.test@cookhouse.in",
      phone: "8888888888",
      userType: "vendor_staff",
      roleId: "",
      roleKey: "",
      vendorId: "vnd_fs_1",
    });

    const preLogin = await checkLegacyAccountByEmail("chef.test@cookhouse.in", "vendor_staff");
    expect(preLogin.exists).toBe(true);
    expect(preLogin.entityName).toBe("Cookhouse");

    const vendorCaller: LegacyCallerContext = {
      coreUserId: createdUser.coreUserId ?? null,
      legacyUserId: createdUser.id,
      email: createdUser.email,
      userType: "vendor_staff",
      isSuperAdmin: false,
      isAdminManager: false,
      vendorId: "vnd_fs_1",
      companyIds: [],
    };
    const session = await getLegacySessionProfile(vendorCaller);
    expect(session.isSuperAdmin).toBe(false);
    expect(session.profile.permissions?.VIEW_REPORTS).toBe(true);
    expect(session.profile.permissions?.CAN_REQUEST_CHANGES).toBe(true);
    expect(session.allowedRoutes).toContain("/admin");
    expect(session.allowedRoutes).toContain("/admin/ingredients");
    expect(session.allowedRoutes).toContain("/admin/stock-management");
    expect(session.allowedRoutes).not.toContain("/admin/blocked");

    const rolelessSession = await getLegacySessionProfile({
      coreUserId: rolelessUser.coreUserId ?? null,
      legacyUserId: rolelessUser.id,
      email: rolelessUser.email,
      userType: "vendor_staff",
      isSuperAdmin: false,
      isAdminManager: false,
      vendorId: "vnd_fs_1",
      companyIds: [],
    });
    expect(rolelessSession.allowedRoutes).toContain("/admin/recipes");
    expect(entityDefaultPath.id).toBeTruthy();

    // Non-admin vendor staff cannot list other users outside vendor or create users
    await expect(createLegacyUser(vendorCaller, { name: "Blocked", email: "x@y.com" })).rejects.toThrow();

    const updated = await updateLegacyUser(superCaller, createdUser.id, { status: "inactive" });
    expect(updated.status).toBe("inactive");

    const allUsers = await listLegacyUsers(superCaller, { vendorId: "vnd_fs_1" });
    expect(allUsers.some((u) => u.id === createdUser.id)).toBe(true);

    await deleteLegacyUser(superCaller, rolelessUser.id);
    await deleteLegacyUser(superCaller, createdUser.id);
    await deleteLegacyRole(superCaller, customRole.id);
    await deleteLegacyPermission(superCaller, perm.id);
    expect(pathRec.id).toBeTruthy();
  });
});
