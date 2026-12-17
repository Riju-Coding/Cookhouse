import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { ensureSystemRolesSeeded, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import {
  changePasswordWithCurrent,
  createUserAccount,
  grantOrgMembership,
  loginWithPassword,
  resolveTenantContextFromToken,
} from "@/src/core/iam/auth.service";
import { uuidv7 } from "@/src/core/security/crypto";
import { describePasswordProblems } from "@/src/core/security/password-policy";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";

const TEMP = "Temp-Pass-2026-xY";
const NEW_PASSWORD = "Saffron-Kitchen-48-Store";
const meta = { traceId: "t-l1" };

async function membershipIdFor(userId: string, tenantId: string): Promise<string> {
  const res = await withSystemTx((tx) =>
    tx.query<{ id: string }>("SELECT id FROM core_iam.org_memberships WHERE user_id = $1 AND tenant_id = $2", [
      userId,
      tenantId,
    ])
  );
  return res.rows[0].id;
}

async function contextFor(email: string, password: string) {
  const login = await loginWithPassword({ email, password });
  if (login.status !== "AUTHENTICATED") throw new Error(`unexpected ${login.status}`);
  return resolveTenantContextFromToken(login.accessToken, meta);
}

describe("L1: forced password change, password policy and permission sets", () => {
  let vendorId: string;
  let adminId: string;
  let ownerEmail: string;
  let supervisorEmail: string;
  let supervisorId: string;

  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();

    const op = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM",
      displayName: "INhouseFM",
      slug: "l1-operator",
    });
    const vendor = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Cookhouse",
      displayName: "Cookhouse",
      slug: "l1-cookhouse",
    });
    vendorId = vendor.id;

    const admin = await createUserAccount({ email: "it-team@l1.test", fullName: "IT Team", password: TEMP });
    adminId = admin.id;
    await grantOrgMembership(null, { userId: adminId, tenantId: op.id, roleSlugs: ["platform_super_admin"] });
    await withSystemTx((tx) =>
      tx.query("UPDATE core_iam.users SET must_change_password = true WHERE id = $1", [adminId])
    );

    ownerEmail = "owner@l1.test";
    const owner = await createUserAccount({ email: ownerEmail, fullName: "Owner", password: NEW_PASSWORD });
    await grantOrgMembership(null, { userId: owner.id, tenantId: vendorId, roleSlugs: ["vendor_owner"] });

    supervisorEmail = "supervisor@l1.test";
    const sup = await createUserAccount({ email: supervisorEmail, fullName: "Supervisor", password: NEW_PASSWORD });
    supervisorId = sup.id;
    await grantOrgMembership(null, { userId: supervisorId, tenantId: vendorId, roleSlugs: ["vendor_site_supervisor"] });
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. a temporary password is verified but never opens a session", async () => {
    const result = await loginWithPassword({ email: "it-team@l1.test", password: TEMP });
    expect(result.status).toBe("PASSWORD_CHANGE_REQUIRED");
    const fams = await withSystemTx((tx) =>
      tx.query("SELECT 1 FROM core_iam.refresh_token_families WHERE user_id = $1", [adminId])
    );
    expect(fams.rowCount).toBe(0);
    await expect(loginWithPassword({ email: "it-team@l1.test", password: "wrong-password" })).rejects.toBeInstanceOf(
      UnauthorizedError
    );
  });

  it("2. the password policy rejects weak and personal passwords", async () => {
    expect(describePasswordProblems("short")).not.toHaveLength(0);
    expect(describePasswordProblems("alllowercaseletters")).not.toHaveLength(0);
    expect(describePasswordProblems("Cookhouse-2026-Rocks")).not.toHaveLength(0);
    expect(describePasswordProblems("Itteam-Secret-991", { email: "itteam@x.in" })).not.toHaveLength(0);
    expect(describePasswordProblems(NEW_PASSWORD, { email: "it-team@l1.test" })).toHaveLength(0);

    await expect(
      changePasswordWithCurrent({ email: "it-team@l1.test", currentPassword: TEMP, newPassword: "weakpass" })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      changePasswordWithCurrent({ email: "it-team@l1.test", currentPassword: TEMP, newPassword: TEMP })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      changePasswordWithCurrent({ email: "it-team@l1.test", currentPassword: "not-it", newPassword: NEW_PASSWORD })
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("3. changing the temporary password opens a session and retires the old password", async () => {
    const changed = await changePasswordWithCurrent({
      email: "IT-Team@l1.test",
      currentPassword: TEMP,
      newPassword: NEW_PASSWORD,
    });
    expect(changed.status).toBe("AUTHENTICATED");

    const row = await withSystemTx((tx) =>
      tx.query<{ must_change_password: boolean; password_changed_at: string | null }>(
        "SELECT must_change_password, password_changed_at FROM core_iam.users WHERE id = $1",
        [adminId]
      )
    );
    expect(row.rows[0].must_change_password).toBe(false);
    expect(row.rows[0].password_changed_at).not.toBeNull();

    await expect(loginWithPassword({ email: "it-team@l1.test", password: TEMP })).rejects.toBeInstanceOf(
      UnauthorizedError
    );
    const again = await loginWithPassword({ email: "it-team@l1.test", password: NEW_PASSWORD });
    expect(again.status).toBe("AUTHENTICATED");
  });

  it("4. a password change revokes the user's other sessions", async () => {
    const first = await loginWithPassword({ email: ownerEmail, password: NEW_PASSWORD });
    if (first.status !== "AUTHENTICATED") throw new Error("expected session");
    await changePasswordWithCurrent({ email: ownerEmail, currentPassword: NEW_PASSWORD, newPassword: "Tandoor-Basmati-77-Rack" });
    await expect(resolveTenantContextFromToken(first.accessToken, meta)).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("5. the platform super admin holds every permission, including the new stock ones", async () => {
    const ctx = await contextFor("it-team@l1.test", NEW_PASSWORD);
    expect(ctx.roleSlugs).toContain("platform_super_admin");
    for (const key of ["stock.purchase:create", "stock.opening:edit", "stock.ledger:view", "iam.access:manage"]) {
      expect(ctx.permissions.has(key)).toBe(true);
    }
  });

  it("6. roles get stock permissions through their permission sets", async () => {
    const owner = await contextFor(ownerEmail, "Tandoor-Basmati-77-Rack");
    expect(owner.permissions.has("stock.purchase:delete")).toBe(true);
    expect(owner.permissions.has("stock.import:run")).toBe(true);

    // Least privilege (0026): site supervisors get no stock access unless granted.
    const sup = await contextFor(supervisorEmail, NEW_PASSWORD);
    expect(sup.permissions.has("stock.ledger:view")).toBe(false);
    expect(sup.permissions.has("stock.purchase:create")).toBe(false);
  });

  it("7. time-boxed grants and role assignments stop working when they expire", async () => {
    const membershipId = await membershipIdFor(supervisorId, vendorId);
    await withSystemTx(async (tx) => {
      await tx.query(
        `INSERT INTO core_iam.membership_permission_grants (id, membership_id, permission_key, reason, expires_at)
         VALUES ($1, $2, 'stock.purchase:create', 'covering store keeper leave', now() + interval '1 day')`,
        [uuidv7(), membershipId]
      );
      await tx.query(
        `INSERT INTO core_iam.membership_permission_grants (id, membership_id, permission_key, reason, expires_at)
         VALUES ($1, $2, 'stock.purchase:delete', 'expired cover', now() - interval '1 day')`,
        [uuidv7(), membershipId]
      );
      const set = await tx.query<{ id: string }>(
        "SELECT id FROM core_iam.permission_sets WHERE tenant_id IS NULL AND slug = 'stock_controller'"
      );
      await tx.query(
        `INSERT INTO core_iam.membership_permission_grants (id, membership_id, set_id, reason, expires_at)
         VALUES ($1, $2, $3, 'month-end close', now() - interval '1 hour')`,
        [uuidv7(), membershipId, set.rows[0].id]
      );
    });

    const sup = await contextFor(supervisorEmail, NEW_PASSWORD);
    expect(sup.permissions.has("stock.purchase:create")).toBe(true);
    expect(sup.permissions.has("stock.purchase:delete")).toBe(false);
    expect(sup.permissions.has("stock.import:run")).toBe(false);

    await withSystemTx((tx) =>
      tx.query("UPDATE core_iam.membership_roles SET expires_at = now() - interval '1 minute' WHERE membership_id = $1", [
        membershipId,
      ])
    );
    const expired = await contextFor(supervisorEmail, NEW_PASSWORD);
    expect(expired.roleSlugs).not.toContain("vendor_site_supervisor");
    expect(expired.permissions.has("stock.ledger:view")).toBe(false);
    expect(expired.permissions.has("stock.purchase:create")).toBe(true);
  });
});
