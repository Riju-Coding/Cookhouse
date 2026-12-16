import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { resetTestDatabase, closeDbPools } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import {
  provisionOrganization,
  createLocation,
  createB2BContract,
  ensureSystemRolesSeeded,
} from "@/src/core/tenancy/organizations.service";
import {
  createUserAccount,
  grantOrgMembership,
  loginWithPassword,
  resolveTenantContextFromToken,
} from "@/src/core/iam/auth.service";
import {
  createAutomationFlow,
  activateAutomationFlow,
  executeAutomationFlow,
  listAutomationFlows,
} from "@/src/modules/automation/flow-studio.service";
import {
  computeAndStoreKpiSnapshot,
  queryExecutiveBiDashboard,
  generateAsyncReportJob,
} from "@/src/modules/analytics/bi-analytics.service";
import { createMenuCatalogItem, submitCompanyMenuForApproval, decideCompanyMenu } from "@/src/modules/client-meal/menu-governance.service";
import { upsertClientEmployee, offboardClientEmployee, topupEmployeeWallet, redeemQrCouponAtCounter } from "@/src/modules/client-meal/dining-qr.service";
import {
  registerMobileDevice,
  getMobileBootstrapFeed,
  updateMobileFoodPreferences,
  placeMobileMealOrder,
  submitMobileMealFeedback,
} from "@/src/modules/client-meal/mobile-bff.service";
import { ConflictError, ForbiddenError, ValidationError } from "@/src/core/errors/problem";
import { withTenantTx } from "@/src/core/db/tenant-tx";

describe("Stage 6 — Automation Flow Studio (AUT-01), Enterprise BI Analytics (ANL-01) & Mobile BFF (CLI-08)", () => {
  let opTenantId: string;
  let vendorId: string;
  let clientId: string;
  let bldgId: string;
  let slotId: string;
  let emp1RecordId: string;

  let opAdminToken: string;
  let itSupportToken: string;
  let vendorToken: string;
  let clientAdminToken: string;
  let emp1Token: string;
  let emp2Token: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();

    const mig = await runMigrations();
    expect(mig.applied.length).toBeGreaterThanOrEqual(10);
    await ensureSystemRolesSeeded();

    const op = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM Stage 6 Ops",
      displayName: "INhouseFM",
      slug: "op-s6",
    });
    const vendor = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Cookhouse Kitchens S6",
      displayName: "Cookhouse S6",
      slug: "vendor-s6",
    });
    const client = await provisionOrganization(null, {
      orgType: "CLIENT",
      legalName: "Acme Global S6",
      displayName: "Acme S6",
      slug: "client-s6",
    });

    opTenantId = op.id;
    vendorId = vendor.id;
    clientId = client.id;

    const uOp = await createUserAccount({ email: "op-admin@s6.test", fullName: "Ops Admin", password: "Password!2026" });
    const uIt = await createUserAccount({ email: "it-sup@s6.test", fullName: "IT Support", password: "Password!2026" });
    const uVendor = await createUserAccount({ email: "vendor@s6.test", fullName: "Vendor Owner", password: "Password!2026" });
    const uClientAdm = await createUserAccount({ email: "client-adm@s6.test", fullName: "Client Admin", password: "Password!2026" });
    const uEmp1 = await createUserAccount({ email: "emp1@s6.test", fullName: "Emp One", password: "Password!2026" });
    const uEmp2 = await createUserAccount({ email: "emp2@s6.test", fullName: "Emp Two", password: "Password!2026" });

    await grantOrgMembership(null, { userId: uOp.id, tenantId: opTenantId, roleSlugs: ["platform_super_admin"] });
    await grantOrgMembership(null, { userId: uIt.id, tenantId: opTenantId, roleSlugs: ["internal_it_support"] });
    await grantOrgMembership(null, { userId: uVendor.id, tenantId: vendorId, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: uClientAdm.id, tenantId: clientId, roleSlugs: ["client_corp_admin"] });
    const emp1Mem = await grantOrgMembership(null, { userId: uEmp1.id, tenantId: clientId, roleSlugs: ["client_employee"] });
    const emp2Mem = await grantOrgMembership(null, { userId: uEmp2.id, tenantId: clientId, roleSlugs: ["client_employee"] });

    const [lOp, lIt, lV, lCa, lE1, lE2] = await Promise.all([
      loginWithPassword({ email: "op-admin@s6.test", password: "Password!2026" }),
      loginWithPassword({ email: "it-sup@s6.test", password: "Password!2026" }),
      loginWithPassword({ email: "vendor@s6.test", password: "Password!2026" }),
      loginWithPassword({ email: "client-adm@s6.test", password: "Password!2026" }),
      loginWithPassword({ email: "emp1@s6.test", password: "Password!2026" }),
      loginWithPassword({ email: "emp2@s6.test", password: "Password!2026" }),
    ]);

    if (
      lOp.status !== "AUTHENTICATED" ||
      lIt.status !== "AUTHENTICATED" ||
      lV.status !== "AUTHENTICATED" ||
      lCa.status !== "AUTHENTICATED" ||
      lE1.status !== "AUTHENTICATED" ||
      lE2.status !== "AUTHENTICATED"
    ) {
      throw new Error("Expected direct authenticated test users");
    }

    opAdminToken = lOp.accessToken;
    itSupportToken = lIt.accessToken;
    vendorToken = lV.accessToken;
    clientAdminToken = lCa.accessToken;
    emp1Token = lE1.accessToken;
    emp2Token = lE2.accessToken;

    // Seed location, B2B contract, published menu slot & client employees
    const opCtxInit = await resolveTenantContextFromToken(opAdminToken, { traceId: "s6_init_op" });
    const vCtx = await resolveTenantContextFromToken(vendorToken, { traceId: "s6_init_v" });
    const caCtx = await resolveTenantContextFromToken(clientAdminToken, { traceId: "s6_init_c" });

    const bldg = await createLocation(caCtx, {
      name: "Tower B Cafeteria",
      locationKind: "BUILDING",
      code: "BLDG-B",
    });
    bldgId = bldg.id;

    const contract = await createB2BContract(opCtxInit, {
      vendorOrgId: vendorId,
      clientOrgId: clientId,
      contractCode: "CNT-S6-01",
      taxMode: "GST_5_NO_ITC",
      sacCode: "996333",
      effectiveFrom: "2026-12-01",
    });

    const dish = await createMenuCatalogItem(vCtx, {
      name: "Healthy Millet Bowl",
      dietaryTag: "VEGAN",
      allergens: [],
      defaultPriceInr: 150,
    });

    const menuSub = await submitCompanyMenuForApproval(vCtx, {
      contractId: contract.id,
      buildingLocId: bldgId,
      serviceDate: "2026-12-06",
      slots: [
        {
          serviceName: "Lunch",
          mealPlanName: "Wellness",
          menuItemId: dish.id,
          mgHeadcount: 200,
          sellingPriceInr: 150,
        },
      ],
    });
    await decideCompanyMenu(caCtx, menuSub.menuId, "APPROVED", "Published for S6");
    slotId = menuSub.slotIds[0];

    const e1 = await upsertClientEmployee(caCtx, {
      userId: uEmp1.id,
      membershipId: emp1Mem.membershipId,
      employeeCode: "ACME-001",
      corporateEmail: "emp1@acme.test",
      fullName: "Emp One",
      homeBuildingId: bldgId,
      dietaryPreference: "VEG",
    });
    emp1RecordId = e1.id;

    const e2 = await upsertClientEmployee(caCtx, {
      userId: uEmp2.id,
      membershipId: emp2Mem.membershipId,
      employeeCode: "ACME-002",
      corporateEmail: "emp2@acme.test",
      fullName: "Emp Two",
      homeBuildingId: bldgId,
      dietaryPreference: "NON_VEG",
    });

    await topupEmployeeWallet(caCtx, { employeeId: e1.id, amountInr: 1000, idempotencyKey: "s6-topup-1" });
    await topupEmployeeWallet(caCtx, { employeeId: e2.id, amountInr: 1000, idempotencyKey: "s6-topup-2" });
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. AUT-01 Flow Studio: Enforces SSRF Blocklist, Sandbox Dry-Run, Live Outbox & Cycle/Quota Limits", async () => {
    const opCtx = await resolveTenantContextFromToken(opAdminToken, { traceId: "s6_t1_op" });
    const caCtx = await resolveTenantContextFromToken(clientAdminToken, { traceId: "s6_t1_ca" });

    // SSRF Guard blocks metadata/loopback outbound webhook endpoints
    await expect(
      createAutomationFlow(opCtx, {
        name: "Unsafe SSRF Flow",
        triggerEvent: "work_item.created",
        outboundWebhookUrl: "https://169.254.169.254/latest/meta-data",
        steps: [{ stepId: "s1", kind: "OUTBOUND_WEBHOOK", config: {} }],
      })
    ).rejects.toThrow(ValidationError);

    // Safe DRAFT flow creation with signed outbound webhook + work item + notification
    const flow = await createAutomationFlow(opCtx, {
      name: "P1 Incident Auto Escalate",
      triggerEvent: "work_item.created",
      outboundWebhookUrl: "https://hooks.partner-enterprise.example/ingest",
      webhookSecret: "whsec_automation_secret_2026",
      steps: [
        { stepId: "cond1", kind: "CONDITION", config: { field: "priority", equals: 1 } },
        { stepId: "wi1", kind: "CREATE_WORK_ITEM", config: { title: "Auto Escalation Task", workType: "PROJECT_TASK" } },
        { stepId: "wh1", kind: "OUTBOUND_WEBHOOK", config: {} },
      ],
    });
    expect(flow.status).toBe("DRAFT");

    // Draft flow runs strictly in DRY_RUN simulation even if dryRun:false requested
    const simRun = await executeAutomationFlow(opCtx, {
      flowId: flow.flowId,
      correlationId: "corr-dry-001",
      recursionDepth: 0,
      dryRun: false,
      eventPayload: { priority: 1 },
    });
    expect(simRun.executionMode).toBe("DRY_RUN");
    expect(simRun.status).toBe("COMPLETED");

    // Client Admin without `automation.flow:activate` cannot activate live flows
    const clientDraft = await createAutomationFlow(caCtx, {
      name: "Client Draft Flow",
      triggerEvent: "meal_order.created",
      steps: [{ stepId: "n1", kind: "QUEUE_NOTIFICATION", config: { title: "Hi" } }],
    });
    await expect(activateAutomationFlow(caCtx, clientDraft.flowId)).rejects.toThrow(ForbiddenError);

    // Platform Admin activates live flow -> LIVE execution creates work item + signed outbox webhook
    await activateAutomationFlow(opCtx, flow.flowId);
    const liveRun = await executeAutomationFlow(opCtx, {
      flowId: flow.flowId,
      correlationId: "corr-live-001",
      recursionDepth: 0,
      dryRun: false,
      eventPayload: { priority: 1 },
    });
    expect(liveRun.executionMode).toBe("LIVE");
    expect(liveRun.status).toBe("COMPLETED");
    expect(String(liveRun.stepTrace[2].signatureHeader)).toMatch(/^sha256=/);

    // Cycle Detection: same correlationId blocked
    const cycleDup = await executeAutomationFlow(opCtx, {
      flowId: flow.flowId,
      correlationId: "corr-live-001",
      recursionDepth: 1,
      eventPayload: { priority: 1 },
    });
    expect(cycleDup.status).toBe("BLOCKED_CYCLE");

    // Recursion Depth Cap (> 5) blocked
    const deepBlock = await executeAutomationFlow(opCtx, {
      flowId: flow.flowId,
      correlationId: "corr-deep-002",
      recursionDepth: 6,
      eventPayload: { priority: 1 },
    });
    expect(deepBlock.status).toBe("BLOCKED_CYCLE");

    // Step Quota Cap (> 100) blocked
    const quotaBlock = await executeAutomationFlow(opCtx, {
      flowId: flow.flowId,
      correlationId: "corr-quota-003",
      recursionDepth: 0,
      overrideStepCountForQuotaCheck: 105,
      eventPayload: { priority: 1 },
    });
    expect(quotaBlock.status).toBe("BLOCKED_QUOTA");

    // Secret never exposed in listed flow DTOs
    const listed = await listAutomationFlows(opCtx);
    expect(JSON.stringify(listed)).not.toContain("whsec_automation_secret_2026");
  });

  it("2. ANL-01 Enterprise BI: Enforces Read-Only Snapshot Queries, Blind-Cost & Role Boundaries & CSV Injection Defense", async () => {
    const opCtx = await resolveTenantContextFromToken(opAdminToken, { traceId: "s6_t2_op" });
    const itCtx = await resolveTenantContextFromToken(itSupportToken, { traceId: "s6_t2_it" });
    const vCtx = await resolveTenantContextFromToken(vendorToken, { traceId: "s6_t2_v" });
    const caCtx = await resolveTenantContextFromToken(clientAdminToken, { traceId: "s6_t2_ca" });

    // Compute tenant-scoped snapshots across all 3 ecosystems
    const vSnap = await computeAndStoreKpiSnapshot(vCtx, "2026-12-06");
    expect(vSnap.orgType).toBe("VENDOR");
    const cSnap = await computeAndStoreKpiSnapshot(caCtx, "2026-12-06");
    expect(cSnap.orgType).toBe("CLIENT");
    const opSnap = await computeAndStoreKpiSnapshot(opCtx, "2026-12-06");
    expect(opSnap.orgType).toBe("PLATFORM_OPERATOR");

    // Query Read-Replica isolated BI Dashboard (Client never sees vendor/operator snapshots via RLS)
    const caDash = await queryExecutiveBiDashboard(caCtx);
    expect(caDash.readReplicaIsolated).toBe(true);
    expect(caDash.snapshots.every((s) => s.org_type === "CLIENT")).toBe(true);

    // Client Admin cannot export Vendor billing GST or Operator SLA/DORA reports
    await expect(
      generateAsyncReportJob(caCtx, { reportType: "VENDOR_BILLING_GST", outputFormat: "CSV" })
    ).rejects.toThrow(ForbiddenError);
    await expect(
      generateAsyncReportJob(caCtx, { reportType: "WORKPLACE_SLA_DORA", outputFormat: "CSV" })
    ).rejects.toThrow(ForbiddenError);

    // IT Support without `analytics.bi:read` cannot query BI dashboard
    await expect(queryExecutiveBiDashboard(itCtx)).rejects.toThrow(ForbiddenError);

    // CSV Formula Injection Defense: insert work item titled `=CMD|'/C calc'!A0` and export CSV
    await withTenantTx(opCtx, (tx) =>
      tx.query(
        `INSERT INTO core_work.work_items (
           id, tenant_id, work_type, ticket_number, title, status, priority, requester_user_id
         ) VALUES ('00000000-0000-7000-8000-000000000601', $1, 'INCIDENT', 'INC-CSV-1', '=CMD|''/C calc''!A0', 'OPEN', 2, $2)`,
        [opTenantId, opCtx.userId]
      )
    );
    const csvJob = await generateAsyncReportJob(opCtx, {
      reportType: "WORKPLACE_SLA_DORA",
      outputFormat: "CSV",
    });
    expect(csvJob.status).toBe("COMPLETED");
    expect(csvJob.previewPayload).toContain(`"'=CMD|'/C calc'!A0"`);
  });

  it("3. CLI-08 Mobile BFF: Enforces ETag 304 Delta, Self-Order QR, Feedback Complaint IDOR & Offboard Lock", async () => {
    const vCtx = await resolveTenantContextFromToken(vendorToken, { traceId: "s6_t3_v" });
    const caCtx = await resolveTenantContextFromToken(clientAdminToken, { traceId: "s6_t3_ca" });
    const e1Ctx = await resolveTenantContextFromToken(emp1Token, { traceId: "s6_t3_e1" });
    const e2Ctx = await resolveTenantContextFromToken(emp2Token, { traceId: "s6_t3_e2" });

    // Bind push-enabled device cleanly (never returns raw FCM token)
    const dev = await registerMobileDevice(e1Ctx, {
      deviceUuid: "pixel-9-emp1-uuid",
      platform: "ANDROID",
      appVersion: "2.4.0",
      pushToken: "fcm_super_secret_device_token_987654",
    });
    expect(dev.pushRegistered).toBe(true);
    expect(dev.pushTokenFingerprint).toBe("fcm_su...7654");

    // Update dietary preference
    const prefs = await updateMobileFoodPreferences(e1Ctx, {
      dietaryPreference: "VEGAN",
      homeBuildingId: bldgId,
    });
    expect(prefs.dietaryPreference).toBe("VEGAN");

    // Fetch Mobile Bootstrap Feed -> receives published slots + strong ETag
    const feed1 = await getMobileBootstrapFeed(e1Ctx);
    expect(feed1.notModified).toBe(false);
    if (feed1.notModified) throw new Error("Expected full feed on first call");
    expect(feed1.publishedMenuSlots.length).toBeGreaterThan(0);

    // Delta ETag Check: second poll with matching If-None-Match short-circuits to 304
    const feed304 = await getMobileBootstrapFeed(e1Ctx, feed1.etag);
    expect(feed304.notModified).toBe(true);

    // Employee places meal order strictly under token-derived employee ID -> gets signed QR
    const order = await placeMobileMealOrder(e1Ctx, {
      menuSlotId: slotId,
      idempotencyKey: "s6-mob-order-1",
    });
    expect(order.signedQrToken).toBeTruthy();

    // Vendor counter redeems QR once; double-scan blocked with 409 Conflict
    const redeemed = await redeemQrCouponAtCounter(vCtx, order.signedQrToken);
    expect(redeemed.status).toBe("REDEEMED");
    await expect(redeemQrCouponAtCounter(vCtx, order.signedQrToken)).rejects.toThrow(ConflictError);

    // IDOR Defense: Emp2 cannot submit feedback on Emp1's order
    await expect(
      submitMobileMealFeedback(e2Ctx, { orderId: order.orderId, rating: 1, comment: "Spoofed" })
    ).rejects.toThrow(ForbiddenError);

    // Emp1 low-rating feedback automatically creates linked COMPLAINT work item
    const fb = await submitMobileMealFeedback(e1Ctx, {
      orderId: order.orderId,
      rating: 2,
      comment: "Soup arrived lukewarm",
      raiseComplaint: true,
    });
    expect(fb.complaintWorkItemId).toBeTruthy();

    // Instant Offboarding Revocation: offboarding Emp1 locks Mobile BFF immediately
    await offboardClientEmployee(caCtx, emp1RecordId);
    await expect(getMobileBootstrapFeed(e1Ctx)).rejects.toThrow(ForbiddenError);
  });
});
