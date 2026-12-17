import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { resetCacheForTest } from "@/src/core/cache/redis-cache";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import {
  LEGACY_LIST_MAX_CACHE_BYTES,
  invalidateLegacyCollections,
  isLegacyCollectionCacheable,
  legacyCacheHeaders,
  legacyListScopeKey,
  readLegacyListCached,
  relatedLegacyCollections,
} from "@/src/core/cache/legacy-collection-cache";
import {
  commitPhase3Batch,
  createPhase3Doc,
  listPhase3DocsWithCacheMeta,
  updatePhase3Doc,
} from "@/src/modules/client-meal/legacy-phase3.service";
import { createPhase4Doc, listPhase4DocsWithCacheMeta } from "@/src/modules/workforce/legacy-phase4.service";
import { createPhase5Doc, listPhase5DocsWithCacheMeta } from "@/src/modules/ops/legacy-phase5.service";
import {
  createLegacyCatalogItem,
  createLegacyIngredient,
  deleteLegacyCatalogItem,
  listLegacyCatalogWithCacheMeta,
  listLegacyIngredientsWithCacheMeta,
  listLegacyRecipesWithCacheMeta,
  updateLegacyIngredient,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";
import {
  getLegacyCacheMeta,
  legacyListCollectionFromPath,
  recordLegacyCacheMeta,
  resetLegacyCacheMetaForTest,
} from "@/lib/legacy-cache-meta";

const vendorCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_vendor_cache",
  email: "ops@cookhouse.in",
  userType: "vendor_staff",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: [],
};

const employeeA: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_emp_cache_a",
  email: "a@cookhouse.in",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: ["comp_1"],
};

const employeeB: LegacyCallerContext = { ...employeeA, legacyUserId: "fs_emp_cache_b", email: "b@cookhouse.in" };

const companyCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_comp_cache",
  email: "admin@client.in",
  userType: "company_user",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "",
  companyIds: ["comp_1"],
};

describe("Stage 4A-2 — legacy collection cache (pure rules)", () => {
  beforeEach(async () => {
    delete process.env.REDIS_URL;
    resetEnvCacheForTest();
    await resetCacheForTest();
  });

  it("1. scope keys are order-independent and drop empty values", () => {
    expect(legacyListScopeKey({})).toBe("all");
    expect(legacyListScopeKey({ user: null, limit: undefined })).toBe("all");
    expect(legacyListScopeKey({ limit: 50, user: "u 1" })).toBe(legacyListScopeKey({ user: "u 1", limit: 50 }));
    expect(legacyListScopeKey({ user: "u 1" })).toBe("user=u%201");
  });

  it("2. groups and uncached collections are declared as intended", () => {
    expect(relatedLegacyCollections("phase3", "companies").sort()).toEqual(["buildings", "companies", "vendors"]);
    expect(relatedLegacyCollections("phase3", "menuItems")).toContain("mealPlans");
    expect(relatedLegacyCollections("phase3", "areas")).toEqual(["areas"]);
    expect(relatedLegacyCollections("phase5", "ticket_comments")).toContain("tickets");
    expect(isLegacyCollectionCacheable("phase3", "dailyDispatch")).toBe(false);
    expect(isLegacyCollectionCacheable("phase4", "login_sessions")).toBe(false);
    expect(isLegacyCollectionCacheable("phase5", "live_notifications")).toBe(false);
    expect(isLegacyCollectionCacheable("phase3", "companies")).toBe(true);
  });

  it("3. a read that races with a write cannot put stale rows back in the cache", async () => {
    let calls = 0;
    const slowLoader = async () => {
      calls += 1;
      if (calls === 1) {
        // A write commits while this first read is still loading.
        await invalidateLegacyCollections("phase3", ["areas"]);
        return [{ id: "old" }];
      }
      return [{ id: "new" }];
    };
    expect((await readLegacyListCached("phase3", "areas", "all", slowLoader)).items).toEqual([{ id: "old" }]);
    const second = await readLegacyListCached("phase3", "areas", "all", slowLoader);
    expect(second.cacheSource).toBe("miss");
    expect(second.items).toEqual([{ id: "new" }]);
    const third = await readLegacyListCached("phase3", "areas", "all", slowLoader);
    expect(third.cacheSource).toBe("memory");
    expect(third.items).toEqual([{ id: "new" }]);
  });

  it("4. oversized lists are served but never cached", async () => {
    const big = [{ blob: "x".repeat(LEGACY_LIST_MAX_CACHE_BYTES + 10) }];
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return big;
    };
    await readLegacyListCached("phase3", "updations", "all", loader);
    const again = await readLegacyListCached("phase3", "updations", "all", loader);
    expect(again.cacheSource).toBe("miss");
    expect(calls).toBe(2);
  });

  it("5. cache headers and the browser-side meta store agree", () => {
    resetLegacyCacheMetaForTest();
    const headers = legacyCacheHeaders({ cacheSource: "memory", latencyMs: 4 });
    expect(headers).toMatchObject({ "X-Cache": "memory", "X-Cache-Latency-Ms": "4", "Cache-Control": "private, no-store" });

    expect(legacyListCollectionFromPath("/api/v1/phase3/legacy?collection=companies")).toBe("companies");
    expect(legacyListCollectionFromPath("/api/v1/phase5/legacy?collection=tickets&limit=20")).toBe("tickets");
    expect(legacyListCollectionFromPath("/api/v1/phase3/legacy/companies/abc")).toBeNull();
    expect(legacyListCollectionFromPath("/api/v1/stock/ledger")).toBeNull();
    expect(legacyListCollectionFromPath("/api/v1/erp/legacy/catalog/suppliers")).toBe("suppliers");
    expect(legacyListCollectionFromPath("/api/v1/erp/legacy/ingredients")).toBe("ingredients");
    expect(legacyListCollectionFromPath("/api/v1/erp/legacy/recipes?source=all")).toBe("recipes");
    expect(legacyListCollectionFromPath("/api/v1/erp/legacy/catalog/suppliers/abc123")).toBeNull();
    expect(legacyListCollectionFromPath("/api/v1/erp/legacy/ingredients/abc123")).toBeNull();

    recordLegacyCacheMeta("/api/v1/phase3/legacy?collection=companies", new Headers(headers));
    expect(getLegacyCacheMeta("companies")).toEqual({ source: "memory", latencyMs: 4 });
    recordLegacyCacheMeta("/api/v1/phase3/legacy?collection=vendors", new Headers({}));
    expect(getLegacyCacheMeta("vendors")).toBeNull();
  });
});

describe("Stage 4A-2 — legacy collection cache (real services on PGlite)", () => {
  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    delete process.env.REDIS_URL;
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await resetCacheForTest();
  });

  afterAll(async () => {
    await resetCacheForTest();
    await closeDbPools();
  });

  it("6. second read is a cache hit; a create invalidates it and the new row appears", async () => {
    const first = await listPhase3DocsWithCacheMeta("companies");
    expect(first.cacheSource).toBe("miss");
    const second = await listPhase3DocsWithCacheMeta("companies");
    expect(second.cacheSource).toBe("memory");

    const comp = await createPhase3Doc(vendorCaller, "companies", { name: "Cache Test Corp", code: "CTC", status: "active" });
    const third = await listPhase3DocsWithCacheMeta("companies");
    expect(third.cacheSource).toBe("miss");
    expect(third.items.some((c) => c.id === comp.id)).toBe(true);
  });

  it("7. writing a building also invalidates companies (same group); updates are visible at once", async () => {
    const comp = await createPhase3Doc(vendorCaller, "companies", { name: "Group Corp", code: "GRP", status: "active" });
    await listPhase3DocsWithCacheMeta("companies");
    expect((await listPhase3DocsWithCacheMeta("companies")).cacheSource).toBe("memory");

    await createPhase3Doc(vendorCaller, "buildings", { name: "Tower Z", code: "TZ", companyId: comp.id, status: "active" });
    expect((await listPhase3DocsWithCacheMeta("companies")).cacheSource).toBe("miss");

    await updatePhase3Doc(vendorCaller, "companies", comp.id, { contactPerson: "Asha Rao" });
    const after = await listPhase3DocsWithCacheMeta("companies");
    expect(after.cacheSource).toBe("miss");
    expect(after.items.find((c) => c.id === comp.id)?.contactPerson).toBe("Asha Rao");
  });

  it("8. a rolled-back batch does not invalidate, and the cached list stays correct", async () => {
    await listPhase3DocsWithCacheMeta("areas");
    const warm = await listPhase3DocsWithCacheMeta("areas");
    expect(warm.cacheSource).toBe("memory");

    await expect(
      commitPhase3Batch(vendorCaller, [
        { op: "set", collection: "areas", id: "area_rollback_1", data: { name: "Ghost Area" } },
        { op: "update", collection: "areas", id: "area_does_not_exist", data: { name: "Nope" } },
      ])
    ).rejects.toThrow("not found");

    const after = await listPhase3DocsWithCacheMeta("areas");
    expect(after.cacheSource).toBe("memory");
    expect(after.items.some((a) => a.id === "area_rollback_1")).toBe(false);
  });

  it("9. daily dispatch is never cached", async () => {
    await listPhase3DocsWithCacheMeta("dailyDispatch");
    expect((await listPhase3DocsWithCacheMeta("dailyDispatch")).cacheSource).toBe("miss");
  });

  it("10. self-scoped attendance never leaks between employees through the cache", async () => {
    const punchA = await createPhase4Doc(employeeA, "attendance", {
      userId: employeeA.legacyUserId,
      employeeName: "Staff A",
      companyId: "comp_1",
      status: "IN",
      timestamp: "2026-12-17T09:00:00.000Z",
    });

    const adminView = await listPhase4DocsWithCacheMeta(vendorCaller, "attendance");
    expect(adminView.items.some((r) => r.id === punchA.id)).toBe(true);
    expect((await listPhase4DocsWithCacheMeta(vendorCaller, "attendance")).cacheSource).toBe("memory");

    const viewB = await listPhase4DocsWithCacheMeta(employeeB, "attendance");
    expect(viewB.cacheSource).toBe("miss");
    expect(viewB.items.some((r) => r.id === punchA.id)).toBe(false);

    const viewA = await listPhase4DocsWithCacheMeta(employeeA, "attendance");
    expect(viewA.items.some((r) => r.id === punchA.id)).toBe(true);
    expect(viewA.items.every((r) => r.userId === employeeA.legacyUserId)).toBe(true);
  });

  it("11. permission checks still run on a warm cache", async () => {
    await listPhase4DocsWithCacheMeta(vendorCaller, "settings");
    expect((await listPhase4DocsWithCacheMeta(vendorCaller, "settings")).cacheSource).toBe("memory");
    await expect(listPhase4DocsWithCacheMeta(companyCaller, "settings")).rejects.toThrow("Admin or Vendor permissions are required");
  });

  it("12. a new ticket comment invalidates the tickets list (same group)", async () => {
    const ticket = await createPhase5Doc(companyCaller, "tickets", {
      title: "Cache ticket",
      description: "Group invalidation check",
      creatorId: companyCaller.legacyUserId,
      creatorName: "Client Admin",
      status: "Open",
    });
    await listPhase5DocsWithCacheMeta(vendorCaller, "tickets");
    expect((await listPhase5DocsWithCacheMeta(vendorCaller, "tickets")).cacheSource).toBe("memory");

    await createPhase5Doc(vendorCaller, "ticket_comments", {
      ticketId: ticket.id,
      userId: vendorCaller.legacyUserId,
      userName: "Ops Lead",
      text: "On it",
    });
    expect((await listPhase5DocsWithCacheMeta(vendorCaller, "tickets")).cacheSource).toBe("miss");
  });

  it("13. phase 2 catalog: suppliers cache hit, create/delete invalidate only that catalog type", async () => {
    await listLegacyCatalogWithCacheMeta("suppliers");
    await listLegacyCatalogWithCacheMeta("brands");
    expect((await listLegacyCatalogWithCacheMeta("suppliers")).cacheSource).toBe("memory");

    const sup = await createLegacyCatalogItem(vendorCaller, "suppliers", { name: "Fresh Farms", phone: "9800000000" });
    const afterCreate = await listLegacyCatalogWithCacheMeta("suppliers");
    expect(afterCreate.cacheSource).toBe("miss");
    expect(afterCreate.items.some((x) => x.id === sup.id)).toBe(true);
    expect((await listLegacyCatalogWithCacheMeta("brands")).cacheSource).toBe("memory");

    await listLegacyCatalogWithCacheMeta("suppliers");
    await deleteLegacyCatalogItem(vendorCaller, "suppliers", sup.id);
    const afterDelete = await listLegacyCatalogWithCacheMeta("suppliers");
    expect(afterDelete.cacheSource).toBe("miss");
    expect(afterDelete.items.some((x) => x.id === sup.id)).toBe(false);
  });

  it("14. phase 2 ingredients: update is visible immediately; recipes are cached per source", async () => {
    const ing = await createLegacyIngredient(vendorCaller, { name: "Basmati Rice", u1: "kg", u1Price: 90 });
    await listLegacyIngredientsWithCacheMeta();
    expect((await listLegacyIngredientsWithCacheMeta()).cacheSource).toBe("memory");

    await updateLegacyIngredient(vendorCaller, ing.id, { name: "Basmati Rice Premium" });
    const after = await listLegacyIngredientsWithCacheMeta();
    expect(after.cacheSource).toBe("miss");
    expect(after.items.find((x) => x.id === ing.id)?.name).toBe("Basmati Rice Premium");

    await listLegacyRecipesWithCacheMeta("recipeMaster");
    expect((await listLegacyRecipesWithCacheMeta("recipeMaster")).cacheSource).toBe("memory");
    expect((await listLegacyRecipesWithCacheMeta("all")).cacheSource).toBe("miss");
  });
});
