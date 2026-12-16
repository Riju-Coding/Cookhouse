import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  cacheDeleteByPrefix,
  cacheGetJson,
  cacheSetJson,
  resetCacheForTest,
} from "@/src/core/cache/redis-cache"
import { resetEnvCacheForTest } from "@/src/core/config/env"
import {
  computeStockLedger,
  type StockIssueEntry,
  type StockOpeningSnapshot,
  type StockPurchaseEntry,
} from "@/lib/stock-management"
import type { Ingredient, Template } from "@/lib/firestore"

function makeTestIngredient(id: string, name: string, price = 100): Ingredient {
  return {
    id,
    name,
    hsn: "",
    templateId: "tpl-grocery",
    brandId: "",
    subBrandId: "",
    typeId: "",
    defaultId: "",
    gpId: "",
    subGpId: "",
    defaultQ1: 1,
    u1: "Kg",
    defaultQ2: 1,
    u2: "Kg",
    defaultQ3: 1,
    u3: "Kg",
    packing: "",
    hasBatchNo: false,
    hasExpiryDate: false,
    maintainStock: true,
    taxTemplateId: "",
    supplier1Id: "",
    frequency: "daily",
    hsnLength: 0,
    verifyUnits: true,
    u1Price: price,
    u2Price: price,
    u3Price: price,
    createdAt: new Date("2026-11-01"),
  } as Ingredient
}

const TEST_TEMPLATES: Template[] = [
  { id: "tpl-grocery", name: "Dry Grocery" } as Template,
]

describe("Stock Redis Cache & Daily Negative Closing Detection", () => {
  const originalRedisUrl = process.env.REDIS_URL

  beforeEach(async () => {
    delete process.env.REDIS_URL
    resetEnvCacheForTest()
    await resetCacheForTest()
  })

  afterEach(async () => {
    if (originalRedisUrl !== undefined) {
      process.env.REDIS_URL = originalRedisUrl
    } else {
      delete process.env.REDIS_URL
    }
    resetEnvCacheForTest()
    await resetCacheForTest()
  })

  it("caches JSON payloads, serves hits, and supports prefix invalidation in memory fallback mode", async () => {
    const miss = await cacheGetJson<{ ok: boolean }>("stock:ledger:2026-12-01")
    expect(miss).toEqual({ value: null, source: "miss" })

    const writeSource = await cacheSetJson("stock:ledger:2026-12-01", { count: 42, negative: 3 }, 60)
    expect(writeSource).toBe("memory")

    await cacheSetJson("stock:ledger:2026-12-02", { count: 42, negative: 1 }, 60)
    await cacheSetJson("other:key", { keep: true }, 60)

    const hit = await cacheGetJson<{ count: number; negative: number }>("stock:ledger:2026-12-01")
    expect(hit.source).toBe("memory")
    expect(hit.value).toEqual({ count: 42, negative: 3 })

    await cacheDeleteByPrefix("stock:ledger:")
    const afterDelete = await cacheGetJson("stock:ledger:2026-12-01")
    const afterDelete2 = await cacheGetJson("stock:ledger:2026-12-02")
    const preserved = await cacheGetJson<{ keep: boolean }>("other:key")

    expect(afterDelete).toEqual({ value: null, source: "miss" })
    expect(afterDelete2).toEqual({ value: null, source: "miss" })
    expect(preserved.value).toEqual({ keep: true })
  })

  it("gracefully falls back to in-memory TTL cache when Redis endpoint is unreachable", async () => {
    process.env.REDIS_URL = "redis://127.0.0.1:6399"
    resetEnvCacheForTest()
    await resetCacheForTest()

    const writeSource = await cacheSetJson("stock:search:paneer", { items: ["Paneer"], totalMatches: 1 }, 60)
    expect(writeSource).toBe("memory")

    const hit = await cacheGetJson<{ items: string[]; totalMatches: number }>("stock:search:paneer")
    expect(hit.source).toBe("memory")
    expect(hit.value?.totalMatches).toBe(1)
  })

  it("evicts expired entries once TTL elapses", async () => {
    await cacheSetJson("stock:short-ttl", { ok: true }, -1)
    const expired = await cacheGetJson("stock:short-ttl")
    expect(expired).toEqual({ value: null, source: "miss" })
  })

  it("isolates negative closing stock items accurately for any selected single date", () => {
    const ingredients: Ingredient[] = [
      makeTestIngredient("ing-paneer", "Paneer Malai", 400),
      makeTestIngredient("ing-sugar", "Sugar White", 45),
      makeTestIngredient("ing-oil", "Refined Oil", 140),
    ]

    const snapshots: StockOpeningSnapshot[] = [
      {
        id: "snap-1",
        ingredientId: "ing-paneer",
        ingredientName: "Paneer Malai",
        effectiveDate: "2026-12-01",
        openingQty: 5,
        unit: "Kg",
      },
      {
        id: "snap-2",
        ingredientId: "ing-sugar",
        ingredientName: "Sugar White",
        effectiveDate: "2026-12-01",
        openingQty: 20,
        unit: "Kg",
      },
    ]

    const purchases: StockPurchaseEntry[] = [
      {
        id: "pur-1",
        date: "2026-12-02",
        ingredientId: "ing-paneer",
        ingredientName: "Paneer Malai",
        rawInputName: "Paneer Malai",
        qty: 10,
        unit: "Kg",
        rate: 400,
        amount: 4000,
        matchMethod: "exact_erp",
      },
    ]

    const issues: StockIssueEntry[] = [
      {
        id: "iss-1",
        date: "2026-12-01",
        ingredientId: "ing-paneer",
        ingredientName: "Paneer Malai",
        qty: 8,
        unit: "Kg",
        targetType: "vendor_department",
        issueCategory: "Ad-hoc Kitchen",
      },
      {
        id: "iss-2",
        date: "2026-12-01",
        ingredientId: "ing-sugar",
        ingredientName: "Sugar White",
        qty: 12,
        unit: "Kg",
        targetType: "vendor_department",
        issueCategory: "Sweet & Dessert",
      },
      {
        id: "iss-3",
        date: "2026-12-01",
        ingredientId: "ing-oil",
        ingredientName: "Refined Oil",
        qty: 3,
        unit: "Kg",
        targetType: "company_building",
        issueCategory: "Other / Miscellaneous",
      },
    ]

    // Day 1 (2026-12-01): Paneer (5 - 8 = -3) and Refined Oil (0 - 3 = -3) are negative; Sugar (20 - 12 = 8) is positive
    const dec01Ledger = computeStockLedger({
      ingredients,
      templates: TEST_TEMPLATES,
      suppliers: [],
      storeAliasesByMaster: {},
      sqlAliasesByMaster: {},
      snapshots,
      purchases,
      consumptions: [],
      issues,
      fromDate: "2026-12-01",
      toDate: "2026-12-01",
      valuationMode: "erp_rate",
    })

    const dec01Negatives = dec01Ledger.rows.filter((r) => r.isNegative)
    expect(dec01Ledger.totals.negativeItems).toBe(2)
    expect(dec01Negatives.map((r) => r.ingredientId).sort()).toEqual(["ing-oil", "ing-paneer"])
    expect(dec01Negatives.find((r) => r.ingredientId === "ing-paneer")?.closingQty).toBe(-3)

    // Day 2 (2026-12-02): After +10 Kg Paneer purchase on Dec 02, Paneer rolls opening=-3 -> closing=+7 (no longer negative)
    const dec02Ledger = computeStockLedger({
      ingredients,
      templates: TEST_TEMPLATES,
      suppliers: [],
      storeAliasesByMaster: {},
      sqlAliasesByMaster: {},
      snapshots,
      purchases,
      consumptions: [],
      issues,
      fromDate: "2026-12-02",
      toDate: "2026-12-02",
      valuationMode: "erp_rate",
    })

    const dec02Negatives = dec02Ledger.rows.filter((r) => r.isNegative)
    expect(dec02Ledger.totals.negativeItems).toBe(1)
    expect(dec02Negatives.map((r) => r.ingredientId)).toEqual(["ing-oil"])
    expect(dec02Ledger.rows.find((r) => r.ingredientId === "ing-paneer")?.closingQty).toBe(7)
  })
})
