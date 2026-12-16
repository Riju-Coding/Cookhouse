import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { resetTestDatabase, closeDbPools } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { provisionOrganization, ensureSystemRolesSeeded } from "@/src/core/tenancy/organizations.service";
import {
  createUserAccount,
  grantOrgMembership,
  loginWithPassword,
  resolveTenantContextFromToken,
} from "@/src/core/iam/auth.service";
import {
  createPresignedUpload,
  getAuthorizedDownloadUrl,
  markDocumentScanResult,
} from "@/src/core/docs/vault.service";
import {
  enqueueOutboxEventInTx,
  registerOutboxHandler,
  relayPendingOutboxEvents,
} from "@/src/core/jobs/outbox-queue";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import { setTenantFeatureFlags, getTenantFeatureFlags } from "@/src/core/config/flags.service";
import { decryptSecret, encryptSecret } from "@/src/core/security/crypto";
import { toProblemDetails } from "@/src/core/errors/problem";
import { ForbiddenError, ValidationError } from "@/src/core/errors/problem";

describe("Stage 3 — Crypto Envelope, Private Vault, Outbox Queue, Flags & Error Hygiene", () => {
  let tenantId: string;
  let adminToken: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();

    await runMigrations();
    await ensureSystemRolesSeeded();

    const org = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Vault Catering Co",
      displayName: "Vault Catering",
      slug: "vault-co",
      pan: "ABCDE1234F",
    });
    tenantId = org.id;

    const u = await createUserAccount({
      email: "vault@cookhouse.in",
      fullName: "Vault Admin",
      password: "VaultPassword!2026",
    });
    await grantOrgMembership(null, { userId: u.id, tenantId, roleSlugs: ["vendor_owner"] });

    const s = await loginWithPassword({ email: "vault@cookhouse.in", password: "VaultPassword!2026" });
    if (s.status !== "AUTHENTICATED") throw new Error("Expected auth");
    adminToken = s.accessToken;
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. Encrypts and decrypts sensitive strings cleanly via AES-256-GCM envelope", () => {
    const cipher = encryptSecret("ghp_sensitive_github_app_secret_999");
    expect(cipher.toString("utf8")).not.toContain("ghp_sensitive");
    const plain = decryptSecret(cipher);
    expect(plain).toBe("ghp_sensitive_github_app_secret_999");
  });

  it("2. Blocks dangerous file MIME types and prevents downloading unscanned/quarantined S3 documents", async () => {
    const ctx = await resolveTenantContextFromToken(adminToken, { traceId: "v1" });

    // Reject executable upload
    await expect(
      createPresignedUpload(ctx, {
        moduleDomain: "compliance",
        originalName: "malware.exe",
        mimeType: "application/x-msdownload",
        byteSize: 1024,
        sensitivity: "STANDARD",
      })
    ).rejects.toThrow(ValidationError);

    // Valid PDF starts PENDING_SCAN -> blocked from download until CLEAN
    const doc = await createPresignedUpload(ctx, {
      moduleDomain: "fssai",
      originalName: "license-2026.pdf",
      mimeType: "application/pdf",
      byteSize: 4096,
      sensitivity: "STANDARD",
    });
    expect(doc.objectKey.startsWith(`${tenantId}/fssai/`)).toBe(true);

    await expect(getAuthorizedDownloadUrl(ctx, doc.documentId)).rejects.toThrow(ForbiddenError);

    await markDocumentScanResult(ctx, doc.documentId, "CLEAN", "a".repeat(64));
    const dl = await getAuthorizedDownloadUrl(ctx, doc.documentId);
    expect(dl.originalName).toBe("license-2026.pdf");
    expect(dl.expiresInSec).toBe(60);
  });

  it("3. Persists Feature Flags (Platform Admin only) and relays idempotent Transactional Outbox events", async () => {
    const vendorCtx = await resolveTenantContextFromToken(adminToken, { traceId: "v2_vendor" });

    // Vendor Owner cannot toggle platform feature flags -> Forbidden
    await expect(
      setTenantFeatureFlags(vendorCtx, { enable_dual_name_reports: true })
    ).rejects.toThrow(ForbiddenError);

    // Provision a PLATFORM_OPERATOR org & grant Platform Super Admin membership to verify flag toggle + audit persistence
    const opOrg = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM Flag Ops",
      displayName: "INhouseFM Flags",
      slug: "flags-op-org",
    });
    const sysAdmin = await createUserAccount({
      email: "flags-admin@inhouse.test",
      fullName: "Platform Flag Admin",
      password: "VaultPassword!2026",
    });
    await grantOrgMembership(null, { userId: sysAdmin.id, tenantId: opOrg.id, roleSlugs: ["platform_super_admin"] });
    const sysLogin = await loginWithPassword({ email: "flags-admin@inhouse.test", password: "VaultPassword!2026" });
    if (sysLogin.status !== "AUTHENTICATED") throw new Error("Expected auth");
    const sysCtx = await resolveTenantContextFromToken(sysLogin.accessToken, { traceId: "v2_sys" });

    const updated = await setTenantFeatureFlags(sysCtx, { enable_dual_name_reports: true });
    expect(updated.enable_dual_name_reports).toBe(true);
    const fetched = await getTenantFeatureFlags(sysCtx);
    expect(fetched.enable_dual_name_reports).toBe(true);

    let handledCount = 0;
    registerOutboxHandler("test.ping", async () => {
      handledCount++;
    });

    await withTenantTx(vendorCtx, async (tx) => {
      await enqueueOutboxEventInTx(tx, {
        tenantId,
        eventType: "test.ping",
        aggregateType: "test",
        aggregateId: tenantId,
        payload: { hello: "world" },
        idempotencyKey: "ping:unique:1",
      });
      // Duplicate idempotency key is safely deduplicated
      await enqueueOutboxEventInTx(tx, {
        tenantId,
        eventType: "test.ping",
        aggregateType: "test",
        aggregateId: tenantId,
        payload: { hello: "world" },
        idempotencyKey: "ping:unique:1",
      });
    });

    const relay = await relayPendingOutboxEvents();
    expect(relay.dispatched).toBeGreaterThanOrEqual(1);
    expect(handledCount).toBe(1);
  });

  it("4. Serializes unhandled internal DB errors cleanly as RFC 9457 Problem Details without leaking stack/SQL", () => {
    const err = new Error("select * from core_iam.users failed: connection password=leaked");
    const problem = toProblemDetails(err, "trace-123");
    expect(problem.status).toBe(500);
    expect(problem.traceId).toBe("trace-123");
    expect(problem.detail).not.toContain("core_iam.users");
    expect(problem.detail).not.toContain("password");
  });
});
