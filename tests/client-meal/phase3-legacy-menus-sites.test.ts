import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import {
  commitPhase3Batch,
  createPhase3Doc,
  deletePhase3Doc,
  getMergedMenuPlanningRuleSql,
  getPhase3Doc,
  listPhase3Docs,
  setPhase3Doc,
  updatePhase3Doc,
} from "@/src/modules/client-meal/legacy-phase3.service";

const vendorCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_vendor_p3",
  email: "menus@cookhouse.in",
  userType: "vendor_staff",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: [],
};

const companyCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_comp_p3",
  email: "admin@client.in",
  userType: "company_user",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "",
  companyIds: ["comp_1"],
};

const employeeCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_emp_p3",
  email: "user@client.in",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "",
  companyIds: ["comp_1"],
};

describe("Phase 3 — Legacy Menus, Daily Dispatch, Meal Planning & Client Sites Bridge", () => {
  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("enforces Phase 3 RBAC (blocks employee; allows company_user only on approval_requests create/set)", async () => {
    await expect(
      createPhase3Doc(employeeCaller, "approval_requests", { targetType: "MENU_UPDATION" })
    ).rejects.toThrow("Vendor or Super Admin permissions are required");

    await expect(
      createPhase3Doc(companyCaller, "companies", { name: "Unauthorized Corp" })
    ).rejects.toThrow("Vendor or Super Admin permissions are required");

    await expect(
      createPhase3Doc(companyCaller, "dailyDispatch", { date: "2026-12-15", totalMG: 100 })
    ).rejects.toThrow("Vendor or Super Admin permissions are required");

    const reqDoc = await createPhase3Doc(companyCaller, "approval_requests", {
      type: "CHANGE",
      targetType: "STRUCTURAL_ASSIGNMENT",
      companyId: "comp_1",
      status: "PENDING",
    });
    expect(reqDoc.id).toBeTruthy();
    expect(reqDoc.status).toBe("PENDING");

    await expect(
      updatePhase3Doc(companyCaller, "approval_requests", reqDoc.id, { status: "APPROVED" })
    ).rejects.toThrow("Vendor or Super Admin permissions are required");

    await deletePhase3Doc(vendorCaller, "approval_requests", reqDoc.id);
  });

  it("manages client sites, buildings, vendors, areas, cafetarias, holidays & qr_links in Cloud SQL", async () => {
    const vendor = await createPhase3Doc(vendorCaller, "vendors", { name: "Cookhouse Kitchen", status: "active" });
    const comp = await createPhase3Doc(vendorCaller, "companies", {
      name: "Infosys BPO",
      code: "INFY",
      status: "active",
    });
    const bldg = await createPhase3Doc(vendorCaller, "buildings", {
      name: "Tower A",
      code: "TA",
      companyId: comp.id,
      companyName: "Infosys BPO",
      status: "active",
    });
    const cafe = await createPhase3Doc(vendorCaller, "cafetarias", {
      name: "Level 4 Food Court",
      companyId: comp.id,
      buildingId: bldg.id,
      vendorId: vendor.id,
      expectedManpower: 12,
    });
    const area = await createPhase3Doc(vendorCaller, "areas", {
      name: "Main Counters",
      type: "cafeteria",
      companyId: comp.id,
      buildingId: bldg.id,
      cafeteriaId: cafe.id,
    });
    const holiday = await createPhase3Doc(vendorCaller, "holidays", {
      date: "2026-12-25",
      name: "Christmas",
      companyId: comp.id,
      buildingId: bldg.id,
      type: "company",
    });
    const qr = await createPhase3Doc(vendorCaller, "qr_links", {
      companyId: comp.id,
      buildingId: bldg.id,
      cafeId: cafe.id,
    });

    await updatePhase3Doc(vendorCaller, "companies", comp.id, { contactPerson: "Rohan Mehta" });
    const fetchedComp = await getPhase3Doc("companies", comp.id);
    expect(fetchedComp?.name).toBe("Infosys BPO");
    expect(fetchedComp?.contactPerson).toBe("Rohan Mehta");

    expect((await listPhase3Docs("buildings")).some((b) => b.id === bldg.id && b.companyId === comp.id)).toBe(true);
    expect((await listPhase3Docs("cafetarias")).some((c) => c.id === cafe.id)).toBe(true);
    expect((await listPhase3Docs("areas")).some((a) => a.id === area.id)).toBe(true);
    expect((await listPhase3Docs("holidays")).some((h) => h.id === holiday.id)).toBe(true);
    expect((await listPhase3Docs("qr_links")).some((q) => q.id === qr.id)).toBe(true);

    await deletePhase3Doc(vendorCaller, "qr_links", qr.id);
    await deletePhase3Doc(vendorCaller, "holidays", holiday.id);
    await deletePhase3Doc(vendorCaller, "areas", area.id);
    await deletePhase3Doc(vendorCaller, "cafetarias", cafe.id);
    await deletePhase3Doc(vendorCaller, "buildings", bldg.id);
    await deletePhase3Doc(vendorCaller, "companies", comp.id);
    await deletePhase3Doc(vendorCaller, "vendors", vendor.id);
  });

  it("handles menus, meal planning rules merging, atomic batches, updations, and daily dispatch", async () => {
    const mp = await createPhase3Doc(vendorCaller, "mealPlans", { name: "Main Course", order: 1, status: "active" });
    const smp = await createPhase3Doc(vendorCaller, "subMealPlans", {
      name: "Veg Curry",
      mealPlanId: mp.id,
      isRepeatPlan: false,
      status: "active",
    });
    const item = await createPhase3Doc(vendorCaller, "menuItems", {
      name: "Paneer Butter Masala",
      category: "Gravy",
      status: "active",
    });

    await setPhase3Doc(vendorCaller, "menuPlanningRules", "rule_svc1_sub1_base", {
      serviceId: "svc1",
      subServiceId: "sub1",
      grandRules: ["No Pork"],
      dayRules: {
        monday: { globalDayRule: "Light lunch", cellRules: { c1: { heavyLight: "Light" } } },
        tuesday: { globalDayRule: "South Indian special", cellRules: {} },
      },
    });
    await setPhase3Doc(vendorCaller, "menuPlanningRules", "rule_svc1_sub1_comp1", {
      serviceId: "svc1",
      subServiceId: "sub1",
      companyId: "comp1",
      dayRules: {
        monday: { cellRules: { c2: { allowedCuisines: ["North Indian"] } } },
      },
    });

    const mergedRule = await getMergedMenuPlanningRuleSql("svc1", "sub1", "comp1");
    expect(mergedRule?.grandRules).toEqual(["No Pork"]);
    expect(mergedRule?.dayRules?.monday?.globalDayRule).toBe("Light lunch");
    expect(mergedRule?.dayRules?.monday?.cellRules?.c1?.heavyLight).toBe("Light");
    expect(mergedRule?.dayRules?.monday?.cellRules?.c2?.allowedCuisines).toEqual(["North Indian"]);
    expect(mergedRule?.dayRules?.tuesday?.globalDayRule).toBe("South Indian special");

    const combined = await createPhase3Doc(vendorCaller, "combinedMenus", {
      name: "Week 1 Dec",
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      status: "active",
      menuData: { "2026-12-01": { svc1: { sub1: { [mp.id]: { [smp.id]: { menuItemIds: [item.id] } } } } } },
    });

    const batchRes = await commitPhase3Batch(vendorCaller, [
      {
        op: "set",
        collection: "companyMenus",
        id: "cmenu_1",
        data: {
          combinedMenuId: combined.id,
          companyId: "comp1",
          buildingId: "bldg1",
          startDate: "2026-12-01",
          endDate: "2026-12-07",
          status: "active",
        },
      },
      {
        op: "set",
        collection: "updations",
        id: "upd_1",
        data: { menuId: combined.id, menuType: "combined", updationNumber: 1, totalChanges: 2 },
      },
      {
        op: "set",
        collection: "dailyDispatch",
        id: "dispatch_2026-12-01",
        data: { date: "2026-12-01", status: "finalized", totalMG: 450, totalWeightKg: 82.5 },
      },
    ]);
    expect(batchRes.count).toBe(3);

    const dispatch = await getPhase3Doc("dailyDispatch", "dispatch_2026-12-01");
    expect(dispatch?.totalMG).toBe(450);
    expect(dispatch?.status).toBe("finalized");

    await expect(listPhase3Docs("nonexistent_col")).rejects.toThrow("Unsupported Phase 3 collection");
    await expect(updatePhase3Doc(vendorCaller, "companyMenus", "missing_id", { status: "archived" })).rejects.toThrow(
      "companyMenus/missing_id not found"
    );
  });
});
