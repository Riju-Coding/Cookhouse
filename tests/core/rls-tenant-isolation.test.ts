import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { resetTestDatabase, closeDbPools } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx, withTenantTx, withUnscopedAppRoleTx } from "@/src/core/db/tenant-tx";
import {
  provisionOrganization,
  createLocation,
  listLocations,
  createB2BContract,
  listB2BContracts,
  ensureSystemRolesSeeded,
} from "@/src/core/tenancy/organizations.service";
import {
  createUserAccount,
  grantOrgMembership,
  loginWithPassword,
  resolveTenantContextFromToken,
} from "@/src/core/iam/auth.service";
import { createWorkItem, decideApprovalStep, listWorkItems } from "@/src/core/work/work.service";
import { ForbiddenError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";

describe("Stage 3 — PostgreSQL FORCE ROW LEVEL SECURITY & Tenant Isolation", () => {
  let vendorATenantId: string;
  let vendorBTenantId: string;
  let clientCTenantId: string;
  let operatorTenantId: string;

  let vendorAToken: string;
  let vendorBToken: string;
  let clientCToken: string;
  let operatorAdminToken: string;
  let hrExecToken: string;

  let vendorAUserId: string;
  let buildingAdminId: string;
  let restrictedBldgAId: string;
  let restrictedBldgBId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();

    const migrationResult = await runMigrations();
    expect(migrationResult.applied.length).toBeGreaterThanOrEqual(5);
    await ensureSystemRolesSeeded();

    // Provision Operator, Vendor A, Vendor B, Client C
    const op = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM HQ",
      displayName: "INhouseFM HQ",
      slug: "inhousefm-ops",
    });
    operatorTenantId = op.id;

    const va = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Vendor Alpha Catering",
      displayName: "Vendor Alpha",
      slug: "vendor-alpha",
    });
    vendorATenantId = va.id;

    const vb = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Vendor Beta Hospitality",
      displayName: "Vendor Beta",
      slug: "vendor-beta",
    });
    vendorBTenantId = vb.id;

    const cc = await provisionOrganization(null, {
      orgType: "CLIENT",
      legalName: "Client Charlie Corp",
      displayName: "Client Charlie",
      slug: "client-charlie",
    });
    clientCTenantId = cc.id;

    // Create users across ecosystems
    const uVa = await createUserAccount({ email: "owner@alpha.test", fullName: "Alpha Owner", password: "StrongPassword!1" });
    vendorAUserId = uVa.id;
    const uVb = await createUserAccount({ email: "owner@beta.test", fullName: "Beta Owner", password: "StrongPassword!1" });
    const uCc = await createUserAccount({ email: "admin@charlie.test", fullName: "Charlie Admin", password: "StrongPassword!1" });
    buildingAdminId = uCc.id;
    const uOp = await createUserAccount({ email: "sysadmin@inhouse.test", fullName: "Platform Super Admin", password: "StrongPassword!1" });
    const uHr = await createUserAccount({ email: "hr@inhouse.test", fullName: "HR Director", password: "StrongPassword!1" });

    await grantOrgMembership(null, { userId: uVa.id, tenantId: vendorATenantId, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: uVb.id, tenantId: vendorBTenantId, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: uCc.id, tenantId: clientCTenantId, roleSlugs: ["client_corp_admin"] });
    await grantOrgMembership(null, { userId: uOp.id, tenantId: operatorTenantId, roleSlugs: ["platform_super_admin"] });
    await grantOrgMembership(null, { userId: uHr.id, tenantId: operatorTenantId, roleSlugs: ["internal_hr_exec"] });

    const sVa = await loginWithPassword({ email: "owner@alpha.test", password: "StrongPassword!1" });
    const sVb = await loginWithPassword({ email: "owner@beta.test", password: "StrongPassword!1" });
    const sCc = await loginWithPassword({ email: "admin@charlie.test", password: "StrongPassword!1" });
    const sOp = await loginWithPassword({ email: "sysadmin@inhouse.test", password: "StrongPassword!1" });
    const sHr = await loginWithPassword({ email: "hr@inhouse.test", password: "StrongPassword!1" });

    if (sVa.status !== "AUTHENTICATED" || sVb.status !== "AUTHENTICATED" || sCc.status !== "AUTHENTICATED" || sOp.status !== "AUTHENTICATED" || sHr.status !== "AUTHENTICATED") {
      throw new Error("Unexpected MFA response during fixture setup");
    }

    vendorAToken = sVa.accessToken;
    vendorBToken = sVb.accessToken;
    clientCToken = sCc.accessToken;
    operatorAdminToken = sOp.accessToken;
    hrExecToken = sHr.accessToken;
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. Fails CLOSED (0 rows returned) when running as `inhousefm_app` without tenant context", async () => {
    const ctxVa = await resolveTenantContextFromToken(vendorAToken, { traceId: "t1" });
    await createLocation(ctxVa, { locationKind: "CENTRAL_KITCHEN", name: "Alpha Central Kitchen" });

    const rows = await withUnscopedAppRoleTx(async (tx) => {
      const res = await tx.query("SELECT * FROM core_tenancy.org_locations");
      return res.rows;
    });
    expect(rows.length).toBe(0);
  });

  it("2. Strictly isolates locations & ingredients between Vendor A and Vendor B even on unfiltered raw SELECTs", async () => {
    const ctxVa = await resolveTenantContextFromToken(vendorAToken, { traceId: "t2a" });
    const ctxVb = await resolveTenantContextFromToken(vendorBToken, { traceId: "t2b" });

    // Insert private ingredient directly inside Vendor A transaction
    await withTenantTx(ctxVa, async (tx) => {
      await tx.query(
        `INSERT INTO erp_catalog.ingredients (
           id, tenant_id, canonical_name, category, base_uom, purchase_uom, uom_factor, storage_condition
         ) VALUES ($1, $2, 'Alpha Secret Paneer', 'Dairy', 'g', 'kg', 1000, 'CHILLER')`,
        [uuidv7(), vendorATenantId]
      );
    });

    // Vendor B queries raw table WITHOUT any WHERE tenant_id filter -> RLS guarantees 0 rows visible from Alpha
    const vbLocs = await listLocations(ctxVb);
    expect(vbLocs.some((l: any) => l.name === "Alpha Central Kitchen")).toBe(false);

    const vbIngredients = await withTenantTx(ctxVb, async (tx) => {
      const res = await tx.query("SELECT * FROM erp_catalog.ingredients");
      return res.rows;
    });
    expect(vbIngredients.length).toBe(0);
  });

  it("3. PostgreSQL RLS blocks forging another tenant_id on INSERT inside Vendor A session", async () => {
    const ctxVa = await resolveTenantContextFromToken(vendorAToken, { traceId: "t3" });

    await expect(
      withTenantTx(ctxVa, async (tx) => {
        // Attempt cross-tenant INSERT using Vendor B's UUID while logged in as Vendor A
        await tx.query(
          `INSERT INTO core_tenancy.org_locations (id, tenant_id, location_kind, name)
           VALUES ($1, $2, 'WAREHOUSE', 'Forged Cross-Tenant Warehouse')`,
          [uuidv7(), vendorBTenantId]
        );
      })
    ).rejects.toThrow(/row-level security policy/i);
  });

  it("4. Enforces ABAC geographical building scope boundaries (Building Admin bound to Bldg A cannot touch Bldg B)", async () => {
    const ctxCc = await resolveTenantContextFromToken(clientCToken, { traceId: "t4_setup" });
    const b1 = await createLocation(ctxCc, { locationKind: "BUILDING", name: "Charlie Tower 1" });
    const b2 = await createLocation(ctxCc, { locationKind: "BUILDING", name: "Charlie Tower 2" });
    restrictedBldgAId = b1.id;
    restrictedBldgBId = b2.id;

    const uScoped = await createUserAccount({
      email: "bldg1@charlie.test",
      fullName: "Tower 1 Supervisor",
      password: "StrongPassword!1",
    });
    await grantOrgMembership(null, {
      userId: uScoped.id,
      tenantId: clientCTenantId,
      roleSlugs: ["client_building_admin"],
      scopedLocationIds: [restrictedBldgAId],
    });
    const loginScoped = await loginWithPassword({ email: "bldg1@charlie.test", password: "StrongPassword!1" });
    if (loginScoped.status !== "AUTHENTICATED") throw new Error("Expected auth");

    const scopedCtx = await resolveTenantContextFromToken(loginScoped.accessToken, { traceId: "t4_test" });

    // Allowed in Tower 1
    const okWork = await createWorkItem(scopedCtx, {
      workType: "MENU_REVISION",
      title: "Tower 1 Menu Swap",
      locationId: restrictedBldgAId,
    });
    expect(okWork.id).toBeTruthy();

    // Denied in Tower 2
    await expect(
      createWorkItem(scopedCtx, {
        workType: "MENU_REVISION",
        title: "Unauthorized Tower 2 Swap",
        locationId: restrictedBldgBId,
      })
    ).rejects.toThrow(ForbiddenError);
  });

  it("5. Enforces HRSD Confidentiality: Developers & Non-HR Staff cannot access HR_RESTRICTED records while Super Admin & HR Exec can", async () => {
    const hrCtx = await resolveTenantContextFromToken(hrExecToken, { traceId: "t5_hr" });
    const saCtx = await resolveTenantContextFromToken(operatorAdminToken, { traceId: "t5_sa" });

    const devUser = await createUserAccount({ email: "dev@inhouse.test", fullName: "Lead Dev", password: "StrongPassword!1" });
    await grantOrgMembership(null, { userId: devUser.id, tenantId: operatorTenantId, roleSlugs: ["internal_lead_developer"] });
    const devLogin = await loginWithPassword({ email: "dev@inhouse.test", password: "StrongPassword!1" });
    if (devLogin.status !== "AUTHENTICATED") throw new Error("Expected dev auth");
    const devCtx = await resolveTenantContextFromToken(devLogin.accessToken, { traceId: "t5_dev" });

    await createWorkItem(hrCtx, {
      workType: "HR_LEAVE_WFH",
      title: "Confidential Payroll Adjustment & Medical Leave",
      sensitivity: "HR_RESTRICTED",
    });

    // Developers & Non-HR Staff MUST NOT be allowed to create or view HR_RESTRICTED items
    await expect(
      createWorkItem(devCtx, {
        workType: "HR_LEAVE_WFH",
        title: "Developer Probing Restricted HR",
        sensitivity: "HR_RESTRICTED",
      })
    ).rejects.toThrow(ForbiddenError);

    const devItems = await listWorkItems(devCtx);
    expect(devItems.some((i: any) => i.sensitivity === "HR_RESTRICTED")).toBe(false);

    const saItems = await listWorkItems(saCtx);
    expect(saItems.some((i: any) => i.sensitivity === "HR_RESTRICTED")).toBe(true);

    const hrItems = await listWorkItems(hrCtx);
    expect(hrItems.some((i: any) => i.sensitivity === "HR_RESTRICTED")).toBe(true);
  });

  it("6. Enforces Separation of Duties (SoD) via both policy guard and DB CHECK constraint", async () => {
    const ctxVa = await resolveTenantContextFromToken(vendorAToken, { traceId: "t6" });

    // Create second approver in Vendor A
    const approver = await createUserAccount({ email: "ops2@alpha.test", fullName: "Ops 2", password: "StrongPassword!1" });
    await grantOrgMembership(null, { userId: approver.id, tenantId: vendorATenantId, roleSlugs: ["vendor_owner"] });
    const approverLogin = await loginWithPassword({ email: "ops2@alpha.test", password: "StrongPassword!1" });
    if (approverLogin.status !== "AUTHENTICATED") throw new Error("Expected auth");
    const approverCtx = await resolveTenantContextFromToken(approverLogin.accessToken, { traceId: "t6_app" });

    const created = await createWorkItem(ctxVa, {
      workType: "PURCHASE_APPROVAL",
      title: "Approve Paneer PO #1001",
      approverUserId: approver.id,
    });

    // Same requester tries to self-approve -> BLOCKED
    await expect(decideApprovalStep(ctxVa, created.id, "APPROVED")).rejects.toThrow(/Separation of Duties/i);

    // Even direct DB attempt bypassing service policy fails via CHECK `chk_sod_no_self_approve`
    await expect(
      withTenantTx(ctxVa, (tx) =>
        tx.query(
          "UPDATE core_work.approval_steps SET decided_by_user_id = $2, decision = 'APPROVED' WHERE work_item_id = $1",
          [created.id, vendorAUserId]
        )
      )
    ).rejects.toThrow(/chk_sod_no_self_approve/i);

    // Distinct peer approves -> SUCCEEDS
    const approved = await decideApprovalStep(approverCtx, created.id, "APPROVED", "Verified quote");
    expect(approved.status).toBe("APPROVED");
  });

  it("7. Enforces append-only Audit Logs (inhousefm_app cannot UPDATE or DELETE audit history)", async () => {
    const ctxVa = await resolveTenantContextFromToken(vendorAToken, { traceId: "t7" });

    await expect(
      withTenantTx(ctxVa, (tx) => tx.query("DELETE FROM core_platform.audit_logs"))
    ).rejects.toThrow(/permission denied/i);

    await expect(
      withTenantTx(ctxVa, (tx) => tx.query("UPDATE core_platform.audit_logs SET action = 'tampered'"))
    ).rejects.toThrow(/permission denied/i);
  });

  it("8. Enforces B2B Contract Visibility ONLY between Vendor A <-> Client C (hidden from Vendor B)", async () => {
    const opCtx = await resolveTenantContextFromToken(operatorAdminToken, { traceId: "t8_op" });
    const ctxVa = await resolveTenantContextFromToken(vendorAToken, { traceId: "t8_va" });
    const ctxVb = await resolveTenantContextFromToken(vendorBToken, { traceId: "t8_vb" });
    const ctxCc = await resolveTenantContextFromToken(clientCToken, { traceId: "t8_cc" });

    await createB2BContract(opCtx, {
      vendorOrgId: vendorATenantId,
      clientOrgId: clientCTenantId,
      contractCode: "CON-ALPHA-CHARLIE-01",
      taxMode: "GST_5_NO_ITC",
      sacCode: "996333",
      effectiveFrom: "2026-12-01",
    });

    const vaContracts = await listB2BContracts(ctxVa);
    const ccContracts = await listB2BContracts(ctxCc);
    const vbContracts = await listB2BContracts(ctxVb);

    expect(vaContracts.some((c: any) => c.contract_code === "CON-ALPHA-CHARLIE-01")).toBe(true);
    expect(ccContracts.some((c: any) => c.contract_code === "CON-ALPHA-CHARLIE-01")).toBe(true);
    expect(vbContracts.length).toBe(0);
  });
});
