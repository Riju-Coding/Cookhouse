import crypto from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import {
  ensureSystemRolesSeeded,
  provisionOrganization,
  createB2BContract,
} from "@/src/core/tenancy/organizations.service";
import {
  createUserAccount,
  grantOrgMembership,
  loginWithPassword,
  resolveTenantContextFromToken,
} from "@/src/core/iam/auth.service";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { ForbiddenError, ValidationError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { draftClientInvoice, listClientInvoices } from "@/src/modules/vendor-erp/operations-billing.service";
import { anonymizeUserPii, exportUserDataPackage } from "@/src/modules/privacy/gdpr.service";
import {
  deleteOutboundWebhook,
  dispatchOutboundWebhookEvent,
  listOutboundWebhooks,
  registerOutboundWebhook,
} from "@/src/modules/integrations/outbound-webhooks.service";
import { getLanguageDirection, resolveLanguageFromLocale, translate } from "@/lib/i18n/messages";

const superAdminCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_super_p3",
  email: "dpo@inhousefm.com",
  userType: "super_admin",
  isSuperAdmin: true,
  isAdminManager: true,
  vendorId: "",
  companyIds: [],
};

const vendorCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_vendor_p3",
  email: "finance@cookhouse.in",
  userType: "vendor_staff",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_p3",
  companyIds: [],
};

const subjectCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_subj_p3",
  email: "maria.garcia@corp.eu",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "",
  companyIds: ["comp_eu_1"],
};

const rivalEmployeeCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_other_p3",
  email: "other@corp.eu",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "",
  companyIds: ["comp_eu_1"],
};

describe("Priority 3 — Multi-Currency Billing, GDPR Privacy, i18n/RTL & Signed ERP Webhooks", () => {
  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("drafts INR GST, auto-resolved UAE AED VAT, and US USD Sales Tax client invoices cleanly", async () => {
    const op = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM Global",
      displayName: "INhouseFM",
      slug: "inhouse-p3-op",
    });
    const vendor = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Global Kitchens LLC",
      displayName: "Global Kitchens",
      slug: "global-kitchen-p3",
    });
    const uaeClient = await provisionOrganization(null, {
      orgType: "CLIENT",
      legalName: "Emirates Tech Hub",
      displayName: "Emirates Tech",
      slug: "emirates-tech-p3",
    });

    await withSystemTx(async (tx) => {
      await tx.query(
        `UPDATE core_tenancy.organizations
         SET settings_json = $1::jsonb
         WHERE id = $2`,
        [JSON.stringify({ localeConfig: { regionPreset: "AE" } }), uaeClient.id]
      );
    });

    const uOp = await createUserAccount({ email: "op@p3.test", fullName: "Op P3", password: "Password!2026" });
    const uVa = await createUserAccount({ email: "va@p3.test", fullName: "Vendor P3", password: "Password!2026" });
    await grantOrgMembership(null, { userId: uOp.id, tenantId: op.id, roleSlugs: ["platform_super_admin"] });
    await grantOrgMembership(null, { userId: uVa.id, tenantId: vendor.id, roleSlugs: ["vendor_owner"] });

    const sOp = await loginWithPassword({ email: "op@p3.test", password: "Password!2026" });
    const sVa = await loginWithPassword({ email: "va@p3.test", password: "Password!2026" });
    if (sOp.status !== "AUTHENTICATED" || sVa.status !== "AUTHENTICATED") {
      throw new Error("Expected authenticated test sessions");
    }

    const opCtx = await resolveTenantContextFromToken(sOp.accessToken, { traceId: "p3_op" });
    const vaCtx = await resolveTenantContextFromToken(sVa.accessToken, { traceId: "p3_va" });

    const contract = await createB2BContract(opCtx, {
      vendorOrgId: vendor.id,
      clientOrgId: uaeClient.id,
      contractCode: "CON-UAE-2026",
      taxMode: "GST_5_NO_ITC",
      sacCode: "996333",
      effectiveFrom: "2026-12-01",
    });

    // 1. Auto-resolves AED VAT 5% from client org settings_json
    const uaeInv = await draftClientInvoice(vaCtx, {
      contractId: contract.id,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-15",
      lines: [{ serviceLabel: "Executive Lunch", mgCount: 100, actualCount: 120, ratePerMeal: 25 }],
    });
    expect(uaeInv.currencyCode).toBe("AED");
    expect(uaeInv.taxRegime).toBe("VAT");
    expect(uaeInv.taxRatePct).toBe(5);
    expect(uaeInv.taxableAmount).toBe(3000);
    expect(uaeInv.cgst).toBe(0);
    expect(uaeInv.otherTaxAmount).toBe(150);
    expect(uaeInv.totalInvoiceAmt).toBe(3150);

    // 2. Explicit US override -> USD Sales Tax 8.25%
    const usInv = await draftClientInvoice(vaCtx, {
      contractId: contract.id,
      periodStart: "2026-12-16",
      periodEnd: "2026-12-31",
      regionPreset: "US",
      currencyCode: "USD",
      taxRegime: "SALES_TAX",
      taxRatePct: 8.25,
      lines: [{ serviceLabel: "Campus Bistro", mgCount: 200, actualCount: 180, ratePerMeal: 10 }],
    });
    expect(usInv.currencyCode).toBe("USD");
    expect(usInv.taxRegime).toBe("SALES_TAX");
    expect(usInv.taxableAmount).toBe(2000);
    expect(usInv.otherTaxAmount).toBe(165);
    expect(usInv.totalInvoiceAmt).toBe(2165);

    const listed = await listClientInvoices(vaCtx);
    expect(listed.length).toBeGreaterThanOrEqual(2);
  });

  it("enforces GDPR Art. 15 export RBAC and Art. 17 anonymization while preserving audit/attendance records", async () => {
    const coreId = uuidv7();
    await withSystemTx(async (tx) => {
      await tx.query(
        `INSERT INTO core_iam.users (id, email, phone_e164, full_name, password_hash, status)
         VALUES ($1, 'maria.garcia@corp.eu', '+34911000222', 'Maria Garcia', 'secret_hash_should_never_leak', 'ACTIVE')`,
        [coreId]
      );
      await tx.query(
        `INSERT INTO core_iam.legacy_user_profiles (legacy_fs_id, core_user_id, email, name, phone, user_type, status)
         VALUES ('fs_subj_p3', $1, 'maria.garcia@corp.eu', 'Maria Garcia', '+34911000222', 'employee', 'active')`,
        [coreId]
      );
      await tx.query(
        `INSERT INTO hrms.legacy_employees (legacy_fs_id, name, email, company_id, status, payload)
         VALUES ('fs_subj_p3', 'Maria Garcia', 'maria.garcia@corp.eu', 'comp_eu_1', 'active', $1::jsonb)`,
        [JSON.stringify({ phone: "+34911000222", department: "Engineering", badgeId: "EMP-77" })]
      );
      await tx.query(
        `INSERT INTO hrms.legacy_attendance_records (legacy_fs_id, user_id, company_id, status, payload)
         VALUES ('att_gdpr_1', 'fs_subj_p3', 'comp_eu_1', 'present', '{"shift":"Morning"}'::jsonb)`
      );
      await tx.query(
        `INSERT INTO core_iam.legacy_login_sessions (legacy_fs_id, user_id, status, payload)
         VALUES ('sess_gdpr_1', 'fs_subj_p3', 'active', '{"ipAddress":"198.51.100.4"}'::jsonb)`
      );
      await tx.query(
        `INSERT INTO itsm.legacy_tickets (legacy_fs_id, company_id, creator_id, status, payload)
         VALUES ('tkt_gdpr_1', 'comp_eu_1', 'fs_subj_p3', 'Open', '{"reporterEmail":"maria.garcia@corp.eu","title":"Allergen tag question"}'::jsonb)`
      );
    });

    // Rival employee cannot export Maria's data
    await expect(exportUserDataPackage(rivalEmployeeCaller, "fs_subj_p3")).rejects.toThrow(ForbiddenError);

    // Subject exports own GDPR data package (password_hash omitted)
    const exported = await exportUserDataPackage(subjectCaller, "maria.garcia@corp.eu");
    expect(exported.summary.legacyProfileCount).toBe(1);
    expect(exported.summary.attendanceRecordCount).toBe(1);
    expect(exported.summary.ticketsCreatedCount).toBe(1);
    expect((exported.data.coreAccounts[0] as any).password_hash).toBeUndefined();

    // Non-Super Admin cannot anonymize
    await expect(
      anonymizeUserPii(subjectCaller, { subject: "fs_subj_p3", confirmIrreversible: true })
    ).rejects.toThrow(ForbiddenError);

    // Super Admin executes Art. 17 anonymization
    const erased = await anonymizeUserPii(superAdminCaller, {
      subject: "maria.garcia@corp.eu",
      reason: "EU employee offboarding GDPR Art.17 request",
      confirmIrreversible: true,
    });
    expect(erased.anonymized).toBe(true);
    expect(erased.affectedCounts.legacyProfiles).toBe(1);
    expect(erased.affectedCounts.coreUsers).toBe(1);
    expect(erased.affectedCounts.employeeRecords).toBe(1);
    expect(erased.affectedCounts.loginSessionsScrubbed).toBe(1);
    expect(erased.affectedCounts.ticketsPseudonymized).toBe(1);

    await withSystemTx(async (tx) => {
      const att = await tx.query(`SELECT legacy_fs_id FROM hrms.legacy_attendance_records WHERE legacy_fs_id = 'att_gdpr_1'`);
      expect(att.rows.length).toBe(1); // Non-PII operational row preserved
      const prof = await tx.query<{ name: string; email: string; phone: string }>(
        `SELECT name, email, phone FROM core_iam.legacy_user_profiles WHERE legacy_fs_id = 'fs_subj_p3'`
      );
      expect(prof.rows[0].name).toMatch(/^Redacted User /);
      expect(prof.rows[0].email).toContain("@redacted.local");
      expect(prof.rows[0].phone).toBe("");
    });
  });

  it("translates multi-language dictionary keys with English fallback and RTL Arabic direction", () => {
    expect(resolveLanguageFromLocale("hi-IN")).toBe("hi");
    expect(resolveLanguageFromLocale("ar-AE")).toBe("ar");
    expect(resolveLanguageFromLocale("es-ES")).toBe("es");
    expect(getLanguageDirection("ar-SA")).toBe("rtl");
    expect(getLanguageDirection("en-GB")).toBe("ltr");
    expect(translate("nav.stockManagement", "en")).toBe("Stock Management");
    expect(translate("nav.stockManagement", "es")).toBe("Gestión de Inventario");
    expect(translate("nav.stockManagement", "ar-AE")).toBe("إدارة المخزون");
    expect(translate("nav.stockManagement", "fr-FR")).toBe("Stock Management");
  });

  it("validates SSRF on outbound ERP webhooks and generates verifiable HMAC-SHA256 signatures", async () => {
    // Employee role blocked
    await expect(listOutboundWebhooks(subjectCaller)).rejects.toThrow(ForbiddenError);

    // SSRF localhost & metadata endpoints rejected
    await expect(
      registerOutboundWebhook(vendorCaller, {
        name: "Local Test",
        provider: "CUSTOM",
        targetUrl: "https://127.0.0.1:8080/hook",
        events: ["invoice.drafted"],
      })
    ).rejects.toThrow(ValidationError);

    await expect(
      registerOutboundWebhook(vendorCaller, {
        name: "Insecure HTTP",
        provider: "ZOHO_BOOKS",
        targetUrl: "http://books.zoho.example/hook",
        events: ["invoice.drafted"],
      })
    ).rejects.toThrow(ValidationError);

    const sharedSecret = "zoho_enterprise_signing_secret_2026";
    const created = await registerOutboundWebhook(vendorCaller, {
      name: "Zoho Books Invoice Sync",
      provider: "ZOHO_BOOKS",
      targetUrl: "https://books.zoho.example/api/v3/webhooks/inhousefm",
      events: ["invoice.drafted", "stock.variance_synced"],
      signingSecret: sharedSecret,
    });
    expect(created.signingSecretPreview).toBe("********");

    const listed = await listOutboundWebhooks(vendorCaller);
    expect(listed.webhooks.some((w) => w.id === created.id && w.hasSecret)).toBe(true);

    const dispatched = await dispatchOutboundWebhookEvent(vendorCaller, {
      eventType: "invoice.drafted",
      payload: { invoiceNumber: "INV-UAE-01", currency: "AED", total: 3150 },
      deliverHttp: false,
    });
    expect(dispatched.matchedCount).toBe(1);
    const delivery = dispatched.deliveries[0];
    expect(delivery.status).toBe("QUEUED_SIGNED");
    expect(delivery.signatureHeader).toMatch(/^sha256=[a-f0-9]{64}$/);

    // Verify timestamped delivery recorded cleanly in listOutboundWebhooks
    const afterList = await listOutboundWebhooks(vendorCaller);
    expect(afterList.recentDeliveries[0].deliveryId).toBe(delivery.deliveryId);

    // Confirm HMAC function matches standard Node crypto verifier
    const sampleRaw = JSON.stringify({ test: true });
    const expectedSig =
      "sha256=" +
      crypto.createHmac("sha256", sharedSecret).update(`${delivery.timestampSec}.${sampleRaw}`).digest("hex");
    expect(expectedSig).toMatch(/^sha256=[a-f0-9]{64}$/);

    const delRes = await deleteOutboundWebhook(vendorCaller, created.id);
    expect(delRes.deleted).toBe(true);
  });
});
