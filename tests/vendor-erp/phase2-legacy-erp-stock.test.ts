import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { setStockClockForTest } from "@/src/modules/vendor-erp/stock-change-audit.service";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import {
  addLegacyConsumptionsBatch,
  addLegacyIssuesBatch,
  addLegacyPurchasesBatch,
  createLegacyCatalogItem,
  createLegacyIngredient,
  createLegacyStockDepartment,
  deleteLegacyCatalogItem,
  deleteLegacyConsumption,
  deleteLegacyIngredient,
  deleteLegacyIssue,
  deleteLegacyOpeningSnapshot,
  deleteLegacyPurchase,
  deleteLegacyStockDepartment,
  getLegacyRateMappings,
  getLegacyStockWorkspaceDataset,
  listLegacyCatalog,
  listLegacyIngredients,
  listLegacyRecipes,
  listLegacyStockDepartments,
  saveLegacyRateMappings,
  updateLegacyCatalogItem,
  updateLegacyConsumption,
  updateLegacyIngredient,
  updateLegacyIssue,
  updateLegacyPurchase,
  updateLegacyRecipe,
  updateLegacyRecipesBatch,
  updateLegacyStockDepartment,
  upsertLegacyOpeningSnapshots,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";

const vendorCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_vendor_1",
  email: "erp@cookhouse.in",
  userType: "vendor_staff",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: [],
  permissions: new Set([
    "stock.opening:edit",
    "stock.purchase:create",
    "stock.purchase:edit",
    "stock.purchase:delete",
    "stock.issue:create",
    "stock.issue:edit",
    "stock.issue:delete",
    "stock.ledger:view",
    "stock.department:manage",
  ]),
};

const employeeCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_emp_1",
  email: "emp@client.com",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "",
  companyIds: ["comp_1"],
};

describe("Phase 2 — Legacy ERP Catalog, 3-Way Linkup, Recipes & Stock Bridge", () => {
  beforeAll(async () => {
    // Fixed test dates: pin "today" so they stay inside the open (no approval needed) window.
    setStockClockForTest("2026-12-01");
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();

    await withSystemTx(async (c) => {
      await c.query(
        `INSERT INTO core_tenancy.organizations (id, org_type, legal_name, display_name, slug, legacy_fs_id, legacy_profile)
         VALUES ('01900000-0000-7000-8000-000000000201', 'CLIENT', 'SBI Corp', 'SBI', 'sbi-test', 'comp_sbi_1', '{"code":"SBI"}')
         ON CONFLICT DO NOTHING`
      );
      await c.query(
        `INSERT INTO core_tenancy.org_locations (id, tenant_id, location_kind, name, code, legacy_fs_id, legacy_profile)
         VALUES ('01900000-0000-7000-8000-000000000202', '01900000-0000-7000-8000-000000000201', 'BUILDING', 'SBI Main Bldg', 'SB1', 'bldg_sbi_1', '{"companyId":"comp_sbi_1","companyName":"SBI"}')
         ON CONFLICT DO NOTHING`
      );
      await c.query(
        `INSERT INTO erp_catalog.legacy_recipes (source_collection, legacy_fs_id, name, ingredients, payload)
         VALUES ('recipeMaster', 'rec_dal_1', 'Dal Tadka', $1::jsonb, $2::jsonb)`,
        [
          JSON.stringify([{ oldItemName: "Toor Dal Old", qty: 0.25, unit: "Kg" }]),
          JSON.stringify({ name: "Dal Tadka", oldSqlId: "SQL_DAL_1" }),
        ]
      );
    });
  });

  afterAll(async () => {
    setStockClockForTest(null);
    await closeDbPools();
  });

  it("rejects ERP/Stock mutations from employee and company_user callers", async () => {
    await expect(
      createLegacyCatalogItem(employeeCaller, "templates", { name: "Unauthorized Category" })
    ).rejects.toThrow("Vendor or Super Admin permissions are required");

    const companyCaller: LegacyCallerContext = { ...employeeCaller, userType: "company_user" };
    await expect(
      createLegacyIngredient(companyCaller, { name: "Blocked Item" })
    ).rejects.toThrow("Vendor or Super Admin permissions are required");
  });

  it("handles catalog entities, ingredients, 3-way rate mappings, and recipe linking end-to-end", async () => {
    const tpl = await createLegacyCatalogItem(vendorCaller, "templates", { name: "Dairy & Paneer" });
    await updateLegacyCatalogItem(vendorCaller, "templates", tpl.id, { description: "Fresh dairy" });
    const tpls = await listLegacyCatalog("templates");
    expect(tpls.find((t) => t.id === tpl.id)?.description).toBe("Fresh dairy");

    const svc = await createLegacyCatalogItem(vendorCaller, "services", { name: "Lunch", order: 2 });
    expect((await listLegacyCatalog("services")).some((s) => s.id === svc.id)).toBe(true);

    const ing = await createLegacyIngredient(vendorCaller, {
      name: "Toor Dal Premium",
      templateId: tpl.id,
      price: 145,
      rate: 145,
      u1: "Kg",
    });
    await updateLegacyIngredient(vendorCaller, ing.id, { price: 152, rate: 152 });
    const ings = await listLegacyIngredients();
    expect(Number(ings.find((i) => i.id === ing.id)?.price)).toBe(152);

    const savedSingle = await saveLegacyRateMappings(vendorCaller, {
      singleKey: "store_toor_dal",
      mapping: {
        sheetItemName: "Arhar / Toor Dal 1Kg",
        masterId: ing.id,
        masterName: "Toor Dal Premium",
        status: "MATCHED",
      },
    });
    expect(savedSingle).toBe(1);
    const mappings = await getLegacyRateMappings();
    expect(mappings["store_toor_dal"]?.masterId).toBe(ing.id);

    await updateLegacyRecipe(
      vendorCaller,
      "rec_dal_1",
      { menuItemId: "menu_dal_1", menuItemName: "Dal Tadka Bowl" },
      "recipeMaster"
    );
    const updatedCount = await updateLegacyRecipesBatch(vendorCaller, [
      {
        id: "rec_dal_1",
        sourceCollection: "recipeMaster",
        data: {
          ingredients: [
            {
              oldItemName: "Toor Dal Old",
              ingredientId: ing.id,
              ingredientName: "Toor Dal Premium",
              qty: 0.25,
              unit: "Kg",
            },
          ],
        },
      },
    ]);
    expect(updatedCount).toBe(1);

    const recs = await listLegacyRecipes("recipeMaster");
    expect(recs[0]?.menuItemId).toBe("menu_dal_1");
    expect(recs[0]?.ingredients?.[0]?.ingredientId).toBe(ing.id);

    await expect(listLegacyCatalog("unknown_collection")).rejects.toThrow("Unsupported legacy catalog entity type");

    await deleteLegacyCatalogItem(vendorCaller, "services", svc.id);
    expect((await listLegacyCatalog("services")).some((s) => s.id === svc.id)).toBe(false);
    await deleteLegacyIngredient(vendorCaller, ing.id);
    expect((await listLegacyIngredients()).some((i) => i.id === ing.id)).toBe(false);
    await deleteLegacyCatalogItem(vendorCaller, "templates", tpl.id);
  });

  it("handles stock ledgers, departments, and getLegacyStockWorkspaceDataset alias aggregation", async () => {
    const ing = await createLegacyIngredient(vendorCaller, { name: "Amul Milk", price: 62, u1: "Ltr" });
    await saveLegacyRateMappings(vendorCaller, {
      mappings: {
        store_milk: { sheetItemName: "Amul Taaza 1L", masterId: ing.id, masterName: "Amul Milk", status: "MATCHED" },
      },
    });

    const dept = await createLegacyStockDepartment(vendorCaller, {
      name: "Main Kitchen",
      code: "MK",
      type: "kitchen_section",
      sortOrder: 1,
    });
    await updateLegacyStockDepartment(vendorCaller, dept.id, { name: "Hot Kitchen" });
    expect((await listLegacyStockDepartments()).find((d) => d.id === dept.id)?.name).toBe("Hot Kitchen");

    const snapRes = await upsertLegacyOpeningSnapshots(vendorCaller, [
      {
        effectiveDate: "2026-12-01",
        ingredientId: ing.id,
        ingredientName: "Amul Milk",
        openingQty: 50,
        unit: "Ltr",
        rate: 62,
        openingAmount: 3100,
      },
    ]);
    expect(snapRes.count).toBe(1);

    const purchRes = await addLegacyPurchasesBatch(vendorCaller, [
      {
        date: "2026-12-01",
        ingredientId: ing.id,
        ingredientName: "Amul Milk",
        qty: 30,
        unit: "Ltr",
        rate: 60,
        amount: 1800,
      },
    ]);
    await updateLegacyPurchase(vendorCaller, purchRes.ids[0], { qty: 35, amount: 2100 });

    const consRes = await addLegacyConsumptionsBatch(vendorCaller, [
      {
        date: "2026-12-01",
        ingredientId: ing.id,
        ingredientName: "Amul Milk",
        qty: 10,
        unit: "Ltr",
        rate: 62,
        amount: 620,
        source: "manual",
      },
    ]);
    await updateLegacyConsumption(vendorCaller, consRes.ids[0], { qty: 12, amount: 744 });

    const issueRes = await addLegacyIssuesBatch(vendorCaller, [
      {
        date: "2026-12-01",
        ingredientId: ing.id,
        ingredientName: "Amul Milk",
        qty: 8,
        unit: "Ltr",
        rate: 62,
        amount: 496,
        targetType: "company",
        companyId: "comp_sbi_1",
        companyName: "SBI",
      },
    ]);
    await updateLegacyIssue(vendorCaller, issueRes.ids[0], { qty: 9, amount: 558 });

    const ds = await getLegacyStockWorkspaceDataset();
    expect(ds.storeAliasesByMaster[ing.id]).toContain("Amul Taaza 1L");
    expect(ds.companies.some((c) => c.id === "comp_sbi_1")).toBe(true);
    expect(ds.buildings.some((b) => b.id === "bldg_sbi_1")).toBe(true);
    expect(ds.snapshots.length).toBe(1);
    expect(ds.purchases[0]?.qty).toBe(35);
    expect(ds.consumptions[0]?.qty).toBe(12);
    expect(ds.issues[0]?.qty).toBe(9);

    await deleteLegacyIssue(vendorCaller, issueRes.ids[0]);
    await deleteLegacyConsumption(vendorCaller, consRes.ids[0]);
    await deleteLegacyPurchase(vendorCaller, purchRes.ids[0]);
    await deleteLegacyOpeningSnapshot(vendorCaller, snapRes.ids[0]);
    await deleteLegacyStockDepartment(vendorCaller, dept.id);

    const dsAfter = await getLegacyStockWorkspaceDataset();
    expect(dsAfter.snapshots.length).toBe(0);
    expect(dsAfter.purchases.length).toBe(0);
    expect(dsAfter.consumptions.length).toBe(0);
    expect(dsAfter.issues.length).toBe(0);
  });
});
