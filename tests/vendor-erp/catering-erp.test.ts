import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  calculateIngredientCost,
  getEffectiveIngredientPrice,
  normalizePackRateToStandard,
  parsePackSizeFromText,
} from "@/lib/ingredient-pricing";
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
  createCanonicalIngredient,
  upsertThreeWayMapping,
  getThreeWayReconciliationView,
  createRecipeWithBom,
  computeRecipeCostingAndAllergens,
} from "@/src/modules/vendor-erp/catalog.service";
import {
  createSupplier,
  createPurchaseOrder,
  approvePurchaseOrder,
  recordGoodsReceipt,
  issueStockFefo,
  verifyAndRecordSupplierInvoice,
} from "@/src/modules/vendor-erp/supply.service";
import {
  createProductionPlanWithPpq,
  draftClientInvoice,
  listClientInvoices,
} from "@/src/modules/vendor-erp/operations-billing.service";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import { ConflictError, ForbiddenError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";

describe("Stage 4 — Vendor & Catering ERP End-to-End (3-Way Map, Costing, FEFO, 3-Way Match, PPQ/MG, GST)", () => {
  let vendorAToken: string;
  let vendorAApproverToken: string;
  let vendorBToken: string;
  let clientCToken: string;
  let opToken: string;

  let vendorAId: string;
  let vendorKitchenId: string;
  let paneerId: string;
  let oilId: string;
  let recipeVersionId: string;
  let contractId: string;
  let supplierId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();

    const mig = await runMigrations();
    expect(mig.applied.length).toBeGreaterThanOrEqual(6);
    await ensureSystemRolesSeeded();

    const op = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM Ops",
      displayName: "INhouseFM",
      slug: "inhouse-op-s4",
    });
    const va = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Cookhouse Kitchens",
      displayName: "Cookhouse",
      slug: "cookhouse-va",
    });
    const vb = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Rival Caterers",
      displayName: "Rival",
      slug: "rival-vb",
    });
    const cc = await provisionOrganization(null, {
      orgType: "CLIENT",
      legalName: "Amdocs Pune",
      displayName: "Amdocs",
      slug: "amdocs-cc",
    });
    vendorAId = va.id;

    const uOp = await createUserAccount({ email: "op@s4.test", fullName: "Op", password: "Password!2026" });
    const uVa1 = await createUserAccount({ email: "va1@s4.test", fullName: "VA Creator", password: "Password!2026" });
    const uVa2 = await createUserAccount({ email: "va2@s4.test", fullName: "VA Approver", password: "Password!2026" });
    const uVb = await createUserAccount({ email: "vb@s4.test", fullName: "VB Owner", password: "Password!2026" });
    const uCc = await createUserAccount({ email: "cc@s4.test", fullName: "CC Admin", password: "Password!2026" });

    await grantOrgMembership(null, { userId: uOp.id, tenantId: op.id, roleSlugs: ["platform_super_admin"] });
    await grantOrgMembership(null, { userId: uVa1.id, tenantId: va.id, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: uVa2.id, tenantId: va.id, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: uVb.id, tenantId: vb.id, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: uCc.id, tenantId: cc.id, roleSlugs: ["client_corp_admin"] });

    const [sOp, sVa1, sVa2, sVb, sCc] = await Promise.all([
      loginWithPassword({ email: "op@s4.test", password: "Password!2026" }),
      loginWithPassword({ email: "va1@s4.test", password: "Password!2026" }),
      loginWithPassword({ email: "va2@s4.test", password: "Password!2026" }),
      loginWithPassword({ email: "vb@s4.test", password: "Password!2026" }),
      loginWithPassword({ email: "cc@s4.test", password: "Password!2026" }),
    ]);

    if (
      sOp.status !== "AUTHENTICATED" ||
      sVa1.status !== "AUTHENTICATED" ||
      sVa2.status !== "AUTHENTICATED" ||
      sVb.status !== "AUTHENTICATED" ||
      sCc.status !== "AUTHENTICATED"
    ) {
      throw new Error("Expected direct auth");
    }

    opToken = sOp.accessToken;
    vendorAToken = sVa1.accessToken;
    vendorAApproverToken = sVa2.accessToken;
    vendorBToken = sVb.accessToken;
    clientCToken = sCc.accessToken;

    const opCtx = await resolveTenantContextFromToken(opToken, { traceId: "s4_op" });
    const vaCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "s4_va" });

    const loc = await createLocation(vaCtx, { locationKind: "CENTRAL_KITCHEN", name: "Hinjewadi Commissary" });
    vendorKitchenId = loc.id;

    const contract = await createB2BContract(opCtx, {
      vendorOrgId: va.id,
      clientOrgId: cc.id,
      contractCode: "CON-AMDOCS-2026",
      taxMode: "GST_5_NO_ITC",
      sacCode: "996333",
      effectiveFrom: "2026-11-01",
    });
    contractId = contract.id;
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. Preserves Immutable Master while supporting 3-Way Mapping & Toggled Legacy SQL / Store Rate Display", async () => {
    const vaCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "s4_t1" });
    const vbCtx = await resolveTenantContextFromToken(vendorBToken, { traceId: "s4_t1b" });

    const paneer = await createCanonicalIngredient(vaCtx, {
      canonicalName: "Malai Paneer Fresh Block",
      category: "Dairy",
      baseUom: "g",
      purchaseUom: "kg",
      uomFactor: 1000,
      storageCondition: "CHILLER",
      allergens: ["milk"],
    });
    paneerId = paneer.id;

    const oil = await createCanonicalIngredient(vaCtx, {
      canonicalName: "Refined Sunflower Oil",
      category: "Oils",
      baseUom: "ml",
      purchaseUom: "ltr",
      uomFactor: 1000,
      storageCondition: "AMBIENT",
    });
    oilId = oil.id;

    await upsertThreeWayMapping(vaCtx, {
      ingredientId: paneerId,
      sourceSystem: "LEGACY_SQL",
      externalCode: "sql_paneer_01",
      externalName: "PANEER FRESH BLOCK (OLD BILLING)",
    });
    await upsertThreeWayMapping(vaCtx, {
      ingredientId: paneerId,
      sourceSystem: "STORE_RATE_LIST",
      externalCode: "nov_14",
      externalName: "Paneer Dairy Rate 01 Nov",
      unitRate: 360, // ₹360/kg -> ₹0.36/g
    });
    await upsertThreeWayMapping(vaCtx, {
      ingredientId: oilId,
      sourceSystem: "STORE_RATE_LIST",
      externalCode: "nov_22",
      externalName: "Sun Oil 15L Tin Rate",
      unitRate: 140, // ₹140/ltr -> ₹0.14/ml
    });

    const masterView = await getThreeWayReconciliationView(vaCtx, "MASTER");
    const sqlView = await getThreeWayReconciliationView(vaCtx, "LEGACY_SQL");

    expect(masterView.find((i) => i.id === paneerId)?.toggledDisplayName).toBe("Malai Paneer Fresh Block");
    expect(sqlView.find((i) => i.id === paneerId)?.toggledDisplayName).toBe("PANEER FRESH BLOCK (OLD BILLING)");

    // Rival Vendor B sees 0 of Vendor A's ingredients via RLS
    const vbView = await getThreeWayReconciliationView(vbCtx, "MASTER");
    expect(vbView.length).toBe(0);
  });

  it("2. Calculates Deterministic Recipe BOM Food Costing (with Prep Loss) & Allergens Rollup", async () => {
    const vaCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "s4_t2" });

    // 100 portions: Paneer 10,000g (0% loss -> 10kg * ₹360 = ₹3600) + Oil 2,000ml (0% loss -> 2L * ₹140 = ₹280) = ₹3880 / 100 = ₹38.80/portion
    const rec = await createRecipeWithBom(vaCtx, {
      recipeCode: "REC-PM-01",
      name: "Paneer Masala",
      dietaryTag: "VEG",
      standardPortions: 100,
      portionWeightG: 150,
      bomLines: [
        { ingredientId: paneerId, qtyBaseUom: 10000, prepLossPct: 0 },
        { ingredientId: oilId, qtyBaseUom: 2000, prepLossPct: 0 },
      ],
    });
    recipeVersionId = rec.recipeVersionId;

    const costing = await computeRecipeCostingAndAllergens(vaCtx, recipeVersionId);
    expect(costing.totalBatchCostInr).toBe(3880);
    expect(costing.costPerPortionInr).toBe(38.8);
    expect(costing.allergens).toEqual(["milk"]);
  });

  it("3. Enforces PO SoD Approval, Atomic GRN, Strict Unexpired FEFO Picking & 3-Way Match", async () => {
    const creatorCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "s4_t3a" });
    const approverCtx = await resolveTenantContextFromToken(vendorAApproverToken, { traceId: "s4_t3b" });

    const sup = await createSupplier(creatorCtx, { legalName: "Fresh Dairy Suppliers LLP", paymentTermsDays: 15 });
    supplierId = sup.id;

    // Create PO for 10,000g Paneer @ ₹0.36/g (₹3600)
    const po = await createPurchaseOrder(creatorCtx, {
      supplierId,
      deliveryLocId: vendorKitchenId,
      lines: [{ ingredientId: paneerId, orderedQtyBase: 10000, unitPriceBase: 0.36, gstRatePct: 0 }],
    });

    // Creator cannot self-approve own PO (Separation of Duties)
    await expect(approvePurchaseOrder(creatorCtx, po.poId)).rejects.toThrow(ForbiddenError);

    // Second Vendor Owner approves
    await approvePurchaseOrder(approverCtx, po.poId);

    // Receive two FEFO batches on GRN: Batch-Soon (3000g expiring 2026-12-10) + Batch-Later (7000g expiring 2026-12-20)
    const grn = await recordGoodsReceipt(creatorCtx, {
      poId: po.poId,
      arrivalTempC: 3.5,
      lines: [
        {
          poLineId: po.lineIds[0],
          acceptedQtyBase: 3000,
          batchNumber: "BATCH-SOON",
          expiryDate: "2026-12-10",
        },
        {
          poLineId: po.lineIds[0],
          acceptedQtyBase: 7000,
          batchNumber: "BATCH-LATER",
          expiryDate: "2026-12-20",
        },
      ],
    });
    expect(grn.createdBatchIds.length).toBe(2);

    // Also insert an EXPIRED batch (`2026-11-25`) directly to prove FEFO skips expired lots!
    await withTenantTx(creatorCtx, (tx) =>
      tx.query(
        `INSERT INTO erp_supply.inventory_batches (
           id, tenant_id, location_id, ingredient_id, batch_number, expiry_date, unit_cost_base, qty_initial_base, qty_remaining_base, status
         ) VALUES ($1, $2, $3, $4, 'BATCH-EXPIRED', '2026-11-25', 0.36, 5000, 5000, 'ACTIVE')`,
        [uuidv7(), vendorAId, vendorKitchenId, paneerId]
      )
    );

    // Issue 4500g FEFO relative to service date 2026-12-03:
    // Must ignore BATCH-EXPIRED (5000g), drain BATCH-SOON (3000g), and take 1500g from BATCH-LATER!
    const issued = await issueStockFefo(creatorCtx, {
      locationId: vendorKitchenId,
      ingredientId: paneerId,
      requiredQtyBase: 4500,
      referenceId: uuidv7(),
      referenceDate: "2026-12-03",
    });
    expect(issued.picks.map((p) => `${p.batchNumber}:${p.pickedQty}`)).toEqual([
      "BATCH-SOON:3000",
      "BATCH-LATER:1500",
    ]);

    // 3-Way Match: Trying to bill ₹4200 against ₹3600 accepted GRN fails cleanly!
    await expect(
      verifyAndRecordSupplierInvoice(creatorCtx, {
        poId: po.poId,
        grnId: grn.grnId,
        supplierBillNo: "BILL-OVER-99",
        billedAmount: 4200,
      })
    ).rejects.toThrow(ForbiddenError);

    // Exact match ₹3600 succeeds!
    const okBill = await verifyAndRecordSupplierInvoice(creatorCtx, {
      poId: po.poId,
      grnId: grn.grnId,
      supplierBillNo: "BILL-MATCH-01",
      billedAmount: 3600,
    });
    expect(okBill.matchStatus).toBe("MATCHED");
  });

  it("4. Computes Production Plan PPQ wrt MG and Generates GST Client Invoice Visible Only to Contracted Client", async () => {
    const vaCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "s4_t4a" });
    const vbCtx = await resolveTenantContextFromToken(vendorBToken, { traceId: "s4_t4b" });
    const ccCtx = await resolveTenantContextFromToken(clientCToken, { traceId: "s4_t4c" });

    // MG = 400, planned = 400 portions * 150g = 60,000g / 400 = 150.000g PPQ
    const plan = await createProductionPlanWithPpq(vaCtx, {
      contractId,
      kitchenLocId: vendorKitchenId,
      serviceDate: "2026-12-04",
      mealSlotName: "Lunch",
      recipeVersionId,
      minimumGuarantee: 400,
      plannedPortions: 400,
    });
    expect(plan.ppqGrams).toBe(150);

    // Generate Client Invoice: Lunch MG 400 vs Actual 340 -> billable 400 @ ₹100 = ₹40,000;
    // Intra-state 5% GST (No ITC) -> CGST 2.5% (₹1000) + SGST 2.5% (₹1000) = ₹42,000 Total
    const inv = await draftClientInvoice(vaCtx, {
      contractId,
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      supplyType: "INTRA_STATE_CGST_SGST",
      lines: [{ serviceLabel: "Corporate Lunch", mgCount: 400, actualCount: 340, ratePerMeal: 100 }],
    });
    expect(inv.taxableAmount).toBe(40000);
    expect(inv.cgst).toBe(1000);
    expect(inv.sgst).toBe(1000);
    expect(inv.totalInvoiceAmt).toBe(42000);

    // Contracted Client C sees the invoice in recon!
    const ccInvoices = await listClientInvoices(ccCtx);
    expect(ccInvoices.some((r: any) => r.invoice_number === inv.invoiceNumber)).toBe(true);

    // Rival Vendor B sees 0!
    const vbInvoices = await listClientInvoices(vbCtx);
    expect(vbInvoices.length).toBe(0);
  });

  it("5. Normalizes Fixed-Size Pack & Container Units (e.g., 230 gm Bottle/Packet) Across Date-Wise Rates, Dispatch & PG Catalog", async () => {
    const vaCtx = await resolveTenantContextFromToken(vendorAToken, { traceId: "s4_t5_pack" });

    // PG Vendor ERP auto-resolves uomFactor = 230 for 230 Gm Bottle
    const sauce = await createCanonicalIngredient(vaCtx, {
      canonicalName: "Chef Special Schezwan Sauce 230gm Bottle",
      category: "Sauces",
      baseUom: "g",
      purchaseUom: "Bottle",
      packNetQty: 230,
      packNetUnit: "Gm",
      storageCondition: "AMBIENT",
    });
    expect(sauce.uomFactor).toBe(230);

    // Classic Firestore / Dispatch pack conversion helpers
    expect(parsePackSizeFromText("230 gm bottle")).toEqual({ qty: 230, unit: "Gm" });
    const norm = normalizePackRateToStandard(92, "Bottle", 230, "Gm");
    expect(norm?.perKgOrLtrPrice).toBe(400);
    expect(norm?.perBasePrice).toBeCloseTo(0.4, 4);

    // Recipe uses 46 gm of a ₹92/Bottle (230 Gm) ingredient -> ₹18.40; 0.5 Kg -> ₹200; 2 Bottles -> ₹184
    expect(calculateIngredientCost(46, "gm", 92, "Bottle", 230, "Gm")).toBeCloseTo(18.4, 2);
    expect(calculateIngredientCost(0.5, "Kg", 92, "Packet", 230, "Gm")).toBeCloseTo(200, 2);
    expect(calculateIngredientCost(2, "Bottle", 92, "Bottle", 230, "Gm")).toBe(184);

    // Date-Wise price lookup carries packNetQty/packNetUnit per date revision & falls back to packing text
    const mockIng = {
      name: "Schezwan Sauce",
      packing: "230 gm Bottle",
      price: 92,
      priceUnit: "Bottle",
      priceHistory: [
        { effectiveDate: "2026-11-01", price: 92, unit: "Bottle", packNetQty: 230, packNetUnit: "Gm" as const },
        { effectiveDate: "2026-12-01", price: 115, unit: "Bottle", packNetQty: 230, packNetUnit: "Gm" as const },
      ],
    };
    const novEff = getEffectiveIngredientPrice(mockIng, "2026-11-15");
    expect(novEff.price).toBe(92);
    expect(novEff.packNetQty).toBe(230);
    expect(calculateIngredientCost(46, "gm", novEff.price, novEff.unit, novEff.packNetQty, novEff.packNetUnit)).toBeCloseTo(18.4, 2);

    const decEff = getEffectiveIngredientPrice(mockIng, "2026-12-07");
    expect(decEff.price).toBe(115);
    expect(calculateIngredientCost(46, "gm", decEff.price, decEff.unit, decEff.packNetQty, decEff.packNetUnit)).toBeCloseTo(23, 2);
  });
});
