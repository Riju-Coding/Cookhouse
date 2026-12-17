import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { ForbiddenError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import {
  createLegacyRole,
  createLegacyUser,
  deleteLegacyUser,
  parseLegacyUserType,
  updateLegacyRole,
  updateLegacyUser,
  type LegacyCallerContext,
} from "@/src/core/iam/legacy-iam.service";

const superAdmin: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_root",
  email: "root@cookhouse.in",
  userType: "super_admin",
  isSuperAdmin: true,
  isAdminManager: true,
  vendorId: "",
  companyIds: [],
};

/** A vendor key-account manager: manages users, but must not be able to mint super admins. */
const kam: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_kam",
  email: "kam@cookhouse.in",
  userType: "vendor_staff",
  isSuperAdmin: false,
  isAdminManager: true,
  vendorId: "vnd_1",
  companyIds: ["comp_1"],
};

describe("legacy IAM privilege guards", () => {
  let staffId = "";
  let staffCaller: LegacyCallerContext;

  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    delete process.env.REDIS_URL;
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();

    const staff = await createLegacyUser(superAdmin, {
      name: "Plain Staff",
      email: "plain.staff@cookhouse.in",
      userType: "vendor_staff",
      vendorId: "vnd_1",
      companyIds: ["comp_1"],
    });
    staffId = staff.id;
    staffCaller = {
      coreUserId: null,
      legacyUserId: staffId,
      email: "plain.staff@cookhouse.in",
      userType: "vendor_staff",
      isSuperAdmin: false,
      isAdminManager: false,
      vendorId: "vnd_1",
      companyIds: ["comp_1"],
    };
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. a user cannot make themselves super admin or admin manager", async () => {
    await expect(updateLegacyUser(staffCaller, staffId, { userType: "super_admin" })).rejects.toBeInstanceOf(
      ForbiddenError
    );
    await expect(updateLegacyUser(staffCaller, staffId, { canApproveRequests: true })).rejects.toBeInstanceOf(
      ForbiddenError
    );
    await expect(updateLegacyUser(staffCaller, staffId, { companyIds: ["comp_2"] })).rejects.toBeInstanceOf(
      ForbiddenError
    );
  });

  it("2. a user can still edit personal and device fields on their own profile", async () => {
    const updated = await updateLegacyUser(staffCaller, staffId, { name: "Plain Staff 2", fcmToken: "tok" });
    expect(updated.name).toBe("Plain Staff 2");
    expect(updated.userType).toBe("vendor_staff");
  });

  it("3. an admin manager cannot create or promote to privileged user types", async () => {
    await expect(
      createLegacyUser(kam, { name: "X", email: "x1@cookhouse.in", userType: "super_admin" })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      createLegacyUser(kam, { name: "X", email: "x2@cookhouse.in", userType: "employee" })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateLegacyUser(kam, staffId, { userType: "super_admin" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("4. an admin manager stays inside their own vendor and companies", async () => {
    await expect(
      createLegacyUser(kam, { name: "X", email: "x3@cookhouse.in", userType: "vendor_staff", vendorId: "vnd_2" })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      createLegacyUser(kam, { name: "X", email: "x4@cookhouse.in", userType: "company_user", companyIds: ["comp_9"] })
    ).rejects.toBeInstanceOf(ForbiddenError);

    const own = await createLegacyUser(kam, { name: "Own", email: "own@cookhouse.in", userType: "vendor_staff" });
    expect(own.vendorId).toBe("vnd_1");
    const client = await createLegacyUser(kam, {
      name: "Client",
      email: "client@cookhouse.in",
      userType: "company_user",
      companyIds: ["comp_1"],
    });
    expect(client.userType).toBe("company_user");

    const other = await createLegacyUser(superAdmin, {
      name: "Other",
      email: "other@cookhouse.in",
      userType: "vendor_staff",
      vendorId: "vnd_2",
    });
    await expect(updateLegacyUser(kam, other.id, { name: "Hacked" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteLegacyUser(kam, other.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("5. an admin manager cannot edit or delete a privileged user in their vendor", async () => {
    const internal = await createLegacyUser(superAdmin, {
      name: "Internal",
      email: "internal@cookhouse.in",
      userType: "employee",
      vendorId: "vnd_1",
    });
    await expect(updateLegacyUser(kam, internal.id, { name: "Changed" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteLegacyUser(kam, internal.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("6. unknown user types are rejected", async () => {
    expect(() => parseLegacyUserType("root")).toThrow(ValidationError);
    await expect(
      createLegacyUser(superAdmin, { name: "X", email: "x5@cookhouse.in", userType: "root" })
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("7. roles need an explicit user type and privileged roles are super-admin only", async () => {
    await expect(createLegacyRole(kam, { name: "No Type", key: "NO_TYPE" })).rejects.toBeInstanceOf(ValidationError);
    await expect(
      createLegacyRole(kam, { name: "Boss", key: "BOSS", userType: "super_admin" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    const vendorRole = await createLegacyRole(kam, { name: "Cook", key: "COOK", userType: "vendor_staff" });
    expect(vendorRole.userType).toBe("vendor_staff");
    await expect(updateLegacyRole(kam, vendorRole.id, { userType: "super_admin" })).rejects.toBeInstanceOf(
      ForbiddenError
    );

    const adminRole = await createLegacyRole(superAdmin, { name: "Ops", key: "OPS", userType: "super_admin" });
    await expect(updateLegacyRole(kam, adminRole.id, { name: "Mine" })).rejects.toBeInstanceOf(ForbiddenError);
  });
});
