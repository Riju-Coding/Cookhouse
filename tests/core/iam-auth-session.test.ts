import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { resetTestDatabase, closeDbPools } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { provisionOrganization, ensureSystemRolesSeeded } from "@/src/core/tenancy/organizations.service";
import {
  createUserAccount,
  enrollUserMfa,
  grantOrgMembership,
  loginWithPassword,
  exchangeFirebaseIdToken,
  rotateRefreshToken,
  switchActiveOrganization,
  resolveTenantContextFromToken,
} from "@/src/core/iam/auth.service";
import { setFirebaseVerifierForTest } from "@/src/core/iam/firebase-bridge";
import { computeTotpCode } from "@/src/core/security/crypto";
import { ForbiddenError, RateLimitError, UnauthorizedError } from "@/src/core/errors/problem";

describe("Stage 3 — Hybrid IAM Auth Bridge, MFA, Token Rotation & Context Switch", () => {
  let org1Id: string;
  let org2Id: string;
  let unjoinedOrgId: string;
  let userId: string;
  let totpSecret: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();

    await runMigrations();
    await ensureSystemRolesSeeded();

    const o1 = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Cookhouse Primary",
      displayName: "Cookhouse Primary",
      slug: "cookhouse-1",
    });
    const o2 = await provisionOrganization(null, {
      orgType: "CLIENT",
      legalName: "Client One",
      displayName: "Client One",
      slug: "client-1",
    });
    const o3 = await provisionOrganization(null, {
      orgType: "CLIENT",
      legalName: "Unjoined Stranger Org",
      displayName: "Stranger Org",
      slug: "stranger-org",
    });

    org1Id = o1.id;
    org2Id = o2.id;
    unjoinedOrgId = o3.id;

    const u = await createUserAccount({
      email: "hybrid@cookhouse.in",
      fullName: "Hybrid Auth Admin",
      password: "UltraStrong!Pass2026",
    });
    userId = u.id;

    const mfa = await enrollUserMfa(userId);
    totpSecret = mfa.secretBase32;

    await grantOrgMembership(null, { userId, tenantId: org1Id, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId, tenantId: org2Id, roleSlugs: ["client_corp_admin"] });
  });

  afterAll(async () => {
    setFirebaseVerifierForTest(null);
    await closeDbPools();
  });

  it("1. Enforces TOTP MFA challenge and validates 6-digit RFC 6238 code", async () => {
    const step1 = await loginWithPassword({
      email: "hybrid@cookhouse.in",
      password: "UltraStrong!Pass2026",
    });
    expect(step1.status).toBe("MFA_REQUIRED");

    const validCode = computeTotpCode(totpSecret);
    const step2 = await loginWithPassword({
      email: "hybrid@cookhouse.in",
      password: "UltraStrong!Pass2026",
      totpCode: validCode,
    });
    expect(step2.status).toBe("AUTHENTICATED");
  });

  it("2. Bridges verified Firebase ID Token to PostgreSQL Session WITHOUT trusting unprovisioned UIDs", async () => {
    setFirebaseVerifierForTest(async (token) => {
      if (token === "valid-firebase-token") {
        return { uid: "fb_uid_hybrid_01", email: "hybrid@cookhouse.in", emailVerified: true };
      }
      if (token === "stranger-firebase-token") {
        return { uid: "fb_uid_stranger", email: "stranger@evil.test", emailVerified: true };
      }
      throw new Error("Bad token");
    });

    // Valid provisioned email maps & binds firebase_uid cleanly
    const session = await exchangeFirebaseIdToken({ idToken: "valid-firebase-token" });
    expect(session.status).toBe("AUTHENTICATED");
    expect(session.availableTenants.length).toBe(2);

    // Unprovisioned Firebase user rejected server-side
    await expect(
      exchangeFirebaseIdToken({ idToken: "stranger-firebase-token" })
    ).rejects.toThrow(ForbiddenError);
  });

  it("3. Detects Refresh Token Reuse theft and immediately revokes the whole token family", async () => {
    setFirebaseVerifierForTest(async () => ({
      uid: "fb_uid_hybrid_01",
      email: "hybrid@cookhouse.in",
      emailVerified: true,
    }));

    const session = await exchangeFirebaseIdToken({ idToken: "valid-firebase-token" });
    const oldRefresh = session.refreshToken;

    // Legitimate rotation succeeds
    const rotated = await rotateRefreshToken(oldRefresh, "10.0.0.1");
    expect(rotated.accessToken).toBeTruthy();

    // Thief replays old already-spent refresh token -> REVOKED + entire family killed
    await expect(rotateRefreshToken(oldRefresh, "203.0.113.9")).rejects.toThrow(UnauthorizedError);

    // Even the legitimate new token from that compromised family is now rejected!
    await expect(rotateRefreshToken(rotated.refreshToken, "10.0.0.1")).rejects.toThrow(UnauthorizedError);
  });

  it("4. Allows switching only to DB-verified memberships and blocks unauthorized org switching", async () => {
    const code = computeTotpCode(totpSecret);
    const login = await loginWithPassword({
      email: "hybrid@cookhouse.in",
      password: "UltraStrong!Pass2026",
      totpCode: code,
      preferredTenantId: org1Id,
    });
    if (login.status !== "AUTHENTICATED") throw new Error("Expected auth");

    // Valid switch to Org 2
    const switched = await switchActiveOrganization(login.accessToken, org2Id);
    expect(switched.activeTenant.tenantId).toBe(org2Id);

    // Attempt switching to Stranger Org 3 -> Blocked + Security Audited
    await expect(switchActiveOrganization(switched.accessToken, unjoinedOrgId)).rejects.toThrow(ForbiddenError);
  });

  it("5. Immediately revokes active Access Token effect when membership is OFFBOARDED", async () => {
    const code = computeTotpCode(totpSecret);
    const login = await loginWithPassword({
      email: "hybrid@cookhouse.in",
      password: "UltraStrong!Pass2026",
      totpCode: code,
      preferredTenantId: org2Id,
    });
    if (login.status !== "AUTHENTICATED") throw new Error("Expected auth");

    // Offboard membership in DB
    await withSystemTx((tx) =>
      tx.query("UPDATE core_iam.org_memberships SET status = 'OFFBOARDED' WHERE user_id = $1 AND tenant_id = $2", [
        userId,
        org2Id,
      ])
    );

    // Existing valid-signature JWT immediately fails server authorization
    await expect(
      resolveTenantContextFromToken(login.accessToken, { traceId: "offboard_check" })
    ).rejects.toThrow(ForbiddenError);
  });

  it("6. Enforces sliding-window login brute-force rate limit (5 failures -> 429)", async () => {
    const bruteUser = await createUserAccount({
      email: "brute@cookhouse.in",
      fullName: "Target",
      password: "VeryHardPassword!1",
    });
    await grantOrgMembership(null, { userId: bruteUser.id, tenantId: org1Id, roleSlugs: ["vendor_owner"] });

    for (let i = 0; i < 5; i++) {
      await expect(
        loginWithPassword({ email: "brute@cookhouse.in", password: "WrongPassword!9" })
      ).rejects.toThrow(UnauthorizedError);
    }

    // 6th attempt -> RateLimitError (HTTP 429)
    await expect(
      loginWithPassword({ email: "brute@cookhouse.in", password: "VeryHardPassword!1" })
    ).rejects.toThrow(RateLimitError);
  });
});
