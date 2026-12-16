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
  createMenuCatalogItem,
  submitCompanyMenuForApproval,
  decideCompanyMenu,
  listClientMenusForBuilding,
} from "@/src/modules/client-meal/menu-governance.service";
import {
  upsertClientEmployee,
  offboardClientEmployee,
  createSubsidyPolicy,
  topupEmployeeWallet,
  placeMealOrderWithQr,
  redeemQrCouponAtCounter,
} from "@/src/modules/client-meal/dining-qr.service";
import { importCookhouseThreeWaySnapshot } from "@/src/modules/vendor-erp/cookhouse-etl";
import { getThreeWayReconciliationView } from "@/src/modules/vendor-erp/catalog.service";
import { ConflictError, ForbiddenError } from "@/src/core/errors/problem";

describe("Stage 4B — Client Org Hierarchy, Menu Approvals, Subsidies, QR Coupons & Cookhouse ETL", () => {
  let opToken: string;
  let vendorAToken: string;
  let vendorBToken: string;
  let clientAdminToken: string;
  let bldg1AdminToken: string;
  let empUserToken: string;

  let vendorAId: string;
  let clientId: string;
  let contractId: string;
  let bldg1Id: string;
  let bldg2Id: string;
  let counter1Id: string;
  let employeeId: string;
  let empUserId: string;
  let empMembershipId: string;
  let publishedSlotId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();

    const mig = await runMigrations();
    expect(mig.applied.length).toBeGreaterThanOrEqual(7);
    await ensureSystemRolesSeeded();

    const op = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM Ops",
      displayName: "INhouseFM",
      slug: "op-4b",
    });
    const va = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Cookhouse Primary Vendor",
      displayName: "Cookhouse",
      slug: "va-4b",
    });
    const vb = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Uncontracted Vendor B",
      displayName: "Vendor B",
      slug: "vb-4b",
    });
    const cc = await provisionOrganization(null, {
      orgType: "CLIENT",
      legalName: "Infosys Pune Client",
      displayName: "Infosys Pune",
      slug: "infy-4b",
    });
    vendorAId = va.id;
    clientId = cc.id;

    const uOp = await createUserAccount({ email: "op@4b.test", fullName: "Op", password: "Password!2026" });
    const uVa = await createUserAccount({ email: "va@4b.test", fullName: "Vendor A", password: "Password!2026" });
    const uVb = await createUserAccount({ email: "vb@4b.test", fullName: "Vendor B", password: "Password!2026" });
    const uCa = await createUserAccount({ email: "ca@4b.test", fullName: "Client Corp", password: "Password!2026" });
    const uB1 = await createUserAccount({ email: "b1@4b.test", fullName: "Bldg1 Admin", password: "Password!2026" });
    const uEmp = await createUserAccount({ email: "emp@4b.test", fullName: "Priya Employee", password: "Password!2026" });
    empUserId = uEmp.id;

    await grantOrgMembership(null, { userId: uOp.id, tenantId: op.id, roleSlugs: ["platform_super_admin"] });
    await grantOrgMembership(null, { userId: uVa.id, tenantId: va.id, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: uVb.id, tenantId: vb.id, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: uCa.id, tenantId: cc.id, roleSlugs: ["client_corp_admin"] });
    const empMem = await grantOrgMembership(null, { userId: uEmp.id, tenantId: cc.id, roleSlugs: ["client_employee"] });
    empMembershipId = empMem.membershipId;

    const sOp = await loginWithPassword({ email: "op@4b.test", password: "Password!2026" });
    const sVa = await loginWithPassword({ email: "va@4b.test", password: "Password!2026" });
    const sVb = await loginWithPassword({ email: "vb@4b.test", password: "Password!2026" });
    const sCa = await loginWithPassword({ email: "ca@4b.test", password: "Password!2026" });
    const sEmp = await loginWithPassword({ email: "emp@4b.test", password: "Password!2026" });

    if (
      sOp.status !== "AUTHENTICATED" ||
      sVa.status !== "AUTHENTICATED" ||
      sVb.status !== "AUTHENTICATED" ||
      sCa.status !== "AUTHENTICATED" ||
      sEmp.status !== "AUTHENTICATED"
    ) {
      throw new Error("Expected direct auth");
    }

    opToken = sOp.accessToken;
    vendorAToken = sVa.accessToken;
    vendorBToken = sVb.accessToken;
    clientAdminToken = sCa.accessToken;
    empUserToken = sEmp.accessToken;

    const opCtx = await resolveTenantContextFromToken(opToken, { traceId: "4b_op" });
    const caCtx = await resolveTenantContextFromToken(clientAdminToken, { traceId: "4b_ca" });
    const vaCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "4b_va" });

    const b1 = await createLocation(caCtx, { locationKind: "BUILDING", name: "Building 1" });
    const b2 = await createLocation(caCtx, { locationKind: "BUILDING", name: "Building 2" });
    bldg1Id = b1.id;
    bldg2Id = b2.id;

    const cnt = await createLocation(vaCtx, { locationKind: "COUNTER", name: "Vendor Counter 1" });
    counter1Id = cnt.id;

    await grantOrgMembership(null, {
      userId: uB1.id,
      tenantId: clientId,
      roleSlugs: ["client_building_admin"],
      scopedLocationIds: [bldg1Id], // ABAC scoped strictly to Building 1
    });
    const sB1 = await loginWithPassword({ email: "b1@4b.test", password: "Password!2026" });
    if (sB1.status !== "AUTHENTICATED") throw new Error("Expected b1 auth");
    bldg1AdminToken = sB1.accessToken;

    const contract = await createB2BContract(opCtx, {
      vendorOrgId: vendorAId,
      clientOrgId: clientId,
      contractCode: "CON-INFY-2026",
      taxMode: "GST_5_NO_ITC",
      sacCode: "996333",
      effectiveFrom: "2026-11-01",
    });
    contractId = contract.id;
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. Enforces B2B Menu Submission -> ABAC Building-Scoped Approval -> Published 5-Tier Menu", async () => {
    const vaCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "4b_t1_v" });
    const vbCtx = await resolveTenantContextFromToken(vendorBToken, { traceId: "4b_t1_vb" });
    const b1Ctx = await resolveTenantContextFromToken(bldg1AdminToken, { traceId: "4b_t1_b1" });
    const empCtx = await resolveTenantContextFromToken(empUserToken, { traceId: "4b_t1_e" });

    const dish = await createMenuCatalogItem(vaCtx, {
      name: "Dal Makhani Executive Thali",
      dietaryTag: "VEG",
      allergens: ["milk"],
      defaultPriceInr: 120,
    });

    // Uncontracted Vendor B cannot submit a menu under Vendor A's contract
    await expect(
      submitCompanyMenuForApproval(vbCtx, {
        contractId,
        buildingLocId: bldg1Id,
        serviceDate: "2026-12-05",
        slots: [
          {
            serviceName: "Lunch",
            mealPlanName: "Executive Thali",
            menuItemId: dish.id,
            mgHeadcount: 400,
            sellingPriceInr: 120,
          },
        ],
      })
    ).rejects.toThrow(ForbiddenError);

    // Vendor A submits Building 1 and Building 2 menus cleanly
    const subB1 = await submitCompanyMenuForApproval(vaCtx, {
      contractId,
      buildingLocId: bldg1Id,
      serviceDate: "2026-12-05",
      slots: [
        {
          serviceName: "Lunch",
          subServiceName: "Main Line",
          mealPlanName: "Executive",
          subMealPlanName: "North Indian",
          menuItemId: dish.id,
          mgHeadcount: 400,
          sellingPriceInr: 120,
        },
      ],
    });
    const subB2 = await submitCompanyMenuForApproval(vaCtx, {
      contractId,
      buildingLocId: bldg2Id,
      serviceDate: "2026-12-05",
      slots: [
        {
          serviceName: "Lunch",
          mealPlanName: "Executive",
          menuItemId: dish.id,
          mgHeadcount: 250,
          sellingPriceInr: 120,
        },
      ],
    });
    publishedSlotId = subB1.slotIds[0];

    // Before approval, publishedOnly view shows 0 menus to corporate employee
    expect((await listClientMenusForBuilding(empCtx, { buildingLocId: bldg1Id, publishedOnly: true })).length).toBe(0);

    // Building 1 Admin CANNOT approve Building 2's menu (ABAC Location Bound)
    await expect(decideCompanyMenu(b1Ctx, subB2.menuId, "APPROVED")).rejects.toThrow(ForbiddenError);

    // Building 1 Admin approves Building 1 menu -> PUBLISHED
    const pub = await decideCompanyMenu(b1Ctx, subB1.menuId, "APPROVED", "Approved for floor launch");
    expect(pub.workflowStatus).toBe("PUBLISHED");

    const visible = await listClientMenusForBuilding(empCtx, { buildingLocId: bldg1Id, publishedOnly: true });
    expect(visible.length).toBe(1);
    expect(visible[0].item_name).toBe("Dal Makhani Executive Thali");
  });

  it("2. Computes Subsidies & Wallet Co-Pay, Blocks Concurrent QR Double-Redemption & Wrong-Vendor Scans", async () => {
    const caCtx = await resolveTenantContextFromToken(clientAdminToken, { traceId: "4b_t2_ca" });
    const empCtx = await resolveTenantContextFromToken(empUserToken, { traceId: "4b_t2_e" });
    const vaCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "4b_t2_va" });
    const vbCtx = await resolveTenantContextFromToken(vendorBToken, { traceId: "4b_t2_vb" });

    const emp = await upsertClientEmployee(caCtx, {
      userId: empUserId,
      membershipId: empMembershipId,
      employeeCode: "INFY-1001",
      corporateEmail: "emp@4b.test",
      fullName: "Priya Employee",
      homeBuildingId: bldg1Id,
      dietaryPreference: "VEG",
    });
    employeeId = emp.id;

    // Org subsidy: Company pays up to ₹80 on every meal (so ₹120 meal -> ₹80 subsidy + ₹40 co-pay)
    await createSubsidyPolicy(caCtx, {
      policyName: "Standard ₹80 Lunch Subsidy",
      subsidyMode: "FIXED_CAP_INR",
      maxSubsidyInr: 80,
      dailyMealLimit: 2,
    });

    // Wallet has ₹0 -> ₹40 co-pay blocked cleanly
    await expect(
      placeMealOrderWithQr(empCtx, {
        employeeId,
        menuSlotId: publishedSlotId,
        idempotencyKey: "ord-insufficient-1",
      })
    ).rejects.toThrow(ConflictError);

    // Top-up ₹100 -> book meal -> subsidy ₹80, co-pay ₹40, net wallet balance ₹60
    await topupEmployeeWallet(empCtx, { employeeId, amountInr: 100, idempotencyKey: "topup-1" });
    const order = await placeMealOrderWithQr(empCtx, {
      employeeId,
      menuSlotId: publishedSlotId,
      idempotencyKey: "ord-valid-1",
    });
    expect(order.grossAmount).toBe(120);
    expect(order.subsidyAmount).toBe(80);
    expect(order.copayAmount).toBe(40);
    expect(order.signedQrToken).toBeTruthy();

    // Idempotent retry returns exact same coupon without double-charging wallet
    const replay = await placeMealOrderWithQr(empCtx, {
      employeeId,
      menuSlotId: publishedSlotId,
      idempotencyKey: "ord-valid-1",
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.couponId).toBe(order.couponId);

    // Rival Vendor B cannot redeem Vendor A's signed QR coupon!
    await expect(redeemQrCouponAtCounter(vbCtx, order.signedQrToken)).rejects.toThrow(ForbiddenError);

    // Concurrent race at Vendor A's counters: strictly ONE succeeds, second gets COUPON_ALREADY_REDEEMED
    const [scan1, scan2] = await Promise.allSettled([
      redeemQrCouponAtCounter(vaCtx, order.signedQrToken, counter1Id),
      redeemQrCouponAtCounter(vaCtx, order.signedQrToken, counter1Id),
    ]);
    const fulfilled = [scan1, scan2].filter((r) => r.status === "fulfilled");
    const rejected = [scan1, scan2].filter((r) => r.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
  });

  it("3. Immediately Revokes Subsidized Meal Ordering & Membership Upon Employee Offboarding", async () => {
    const caCtx = await resolveTenantContextFromToken(clientAdminToken, { traceId: "4b_t3_ca" });
    const empCtx = await resolveTenantContextFromToken(empUserToken, { traceId: "4b_t3_e" });

    await offboardClientEmployee(caCtx, employeeId);

    // Ordering fails immediately for offboarded employee
    await expect(
      placeMealOrderWithQr(empCtx, {
        employeeId,
        menuSlotId: publishedSlotId,
        idempotencyKey: "ord-after-offboard",
      })
    ).rejects.toThrow(ForbiddenError);

    // Token context re-validation ALSO blocks further API calls immediately
    await expect(
      resolveTenantContextFromToken(empUserToken, { traceId: "4b_t3_recheck" })
    ).rejects.toThrow(ForbiddenError);
  });

  it("4. Migrates Cookhouse Firestore 3-Way Ingredient + Rate Sheet + SQL Snapshots into PostgreSQL Idempotently", async () => {
    const vaCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "4b_t4_va" });

    const stats = await importCookhouseThreeWaySnapshot(vaCtx, {
      ingredients: [
        { id: "fs_ing_01", name: "Basmati Rice Royal", category: "Grains", unit: "kg", storageCondition: "AMBIENT" },
        { id: "fs_ing_02", name: "Pure Cow Ghee", category: "Dairy", unit: "ltr", storageCondition: "AMBIENT", allergens: ["milk"] },
      ],
      rateMappings: [
        { sheetItemId: "nov_105", sheetItemName: "Rice Basmati 25kg Bag", sheetRate: 112, masterIngredientId: "fs_ing_01", masterIngredientName: "Basmati Rice Royal" },
      ],
      sqlLinks: [
        { sqlKey: "sql_213", sqlName: "RICE BASMATI OLD BILLING", masterIngredientId: "fs_ing_01" },
      ],
    });

    expect(stats).toEqual({ importedIngredients: 2, linkedRates: 1, linkedSql: 1 });

    const sqlView = await getThreeWayReconciliationView(vaCtx, "LEGACY_SQL");
    const rice = sqlView.find((i) => i.canonical_name === "Basmati Rice Royal");
    expect(rice?.toggledDisplayName).toBe("RICE BASMATI OLD BILLING");
    expect(Number(rice?.store_unit_rate)).toBe(112);
  });
});
