import type { StockWorkspaceDataset } from "@/lib/firestore/stockService";
import type { Ingredient, Supplier, Template } from "@/lib/firestore";
import {
  computeStockLedger,
  type StockConsumptionEntry,
  type StockIssueDepartment,
  type StockIssueEntry,
  type StockLedgerRow,
  type StockLedgerSummary,
  type StockOpeningSnapshot,
  type StockPurchaseEntry,
} from "@/lib/stock-management";
import { cacheDeleteByPrefix, cacheGetJson, cacheSetJson, type CacheHitSource } from "@/src/core/cache/redis-cache";
import { getLegacyStockWorkspaceDataset } from "@/src/modules/vendor-erp/legacy-erp-stock.service";

const STOCK_CACHE_PREFIX = "stock:";
const WORKSPACE_CACHE_KEY = "stock:workspace:v1";

export async function getCachedStockWorkspace(forceRefresh = false): Promise<{
  dataset: StockWorkspaceDataset;
  cacheSource: CacheHitSource;
  latencyMs: number;
}> {
  const started = Date.now();
  if (!forceRefresh) {
    const cached = await cacheGetJson<StockWorkspaceDataset>(WORKSPACE_CACHE_KEY);
    if (cached.value) {
      return {
        dataset: cached.value,
        cacheSource: cached.source,
        latencyMs: Math.max(1, Date.now() - started),
      };
    }
  }

  const dataset = (await getLegacyStockWorkspaceDataset()) as unknown as StockWorkspaceDataset;
  await cacheSetJson(WORKSPACE_CACHE_KEY, dataset, 120);
  return {
    dataset,
    cacheSource: "miss",
    latencyMs: Math.max(1, Date.now() - started),
  };
}

export interface StockLedgerQueryInput {
  fromDate: string;
  toDate: string;
  valuationMode?: "erp_rate" | "actual_purchase";
  q?: string;
  category?: string;
  activityFilter?: "has_stock_or_activity" | "period_activity" | "negative_only" | "all";
  excludeFreshProduce?: boolean;
}

export interface CachedStockLedgerResponse {
  rows: StockLedgerRow[];
  totals: StockLedgerSummary["totals"];
  totalCatalogCount: number;
  negativeItems: number;
  cacheSource: CacheHitSource;
  latencyMs: number;
}

export async function getCachedStockLedger(
  input: StockLedgerQueryInput,
  forceRefresh = false
): Promise<CachedStockLedgerResponse> {
  const started = Date.now();
  const valuationMode = input.valuationMode === "actual_purchase" ? "actual_purchase" : "erp_rate";
  const category = input.category || "ALL";
  const activityFilter = input.activityFilter || "has_stock_or_activity";
  const excludeFreshProduce = Boolean(input.excludeFreshProduce);
  const q = (input.q || "").trim().toLowerCase();

  const queryKey = `${STOCK_CACHE_PREFIX}ledger:${input.fromDate}:${input.toDate}:${valuationMode}:${category}:${activityFilter}:${excludeFreshProduce ? 1 : 0}:${q}`;

  if (!forceRefresh) {
    const cached = await cacheGetJson<Omit<CachedStockLedgerResponse, "cacheSource" | "latencyMs">>(queryKey);
    if (cached.value) {
      return {
        ...cached.value,
        cacheSource: cached.source,
        latencyMs: Math.max(1, Date.now() - started),
      };
    }
  }

  const { dataset } = await getCachedStockWorkspace(forceRefresh);
  const computed = computeStockLedger({
    ingredients: dataset.ingredients,
    templates: dataset.templates,
    suppliers: dataset.suppliers,
    storeAliasesByMaster: dataset.storeAliasesByMaster,
    sqlAliasesByMaster: dataset.sqlAliasesByMaster,
    snapshots: dataset.snapshots,
    purchases: dataset.purchases,
    consumptions: dataset.consumptions,
    issues: dataset.issues,
    fromDate: input.fromDate,
    toDate: input.toDate,
    valuationMode,
  });

  const filtered = computed.rows.filter((r) => {
    if (excludeFreshProduce && r.isFreshProduce) return false;
    if (category !== "ALL" && r.categoryName !== category) return false;

    if (activityFilter === "has_stock_or_activity") {
      if (!r.hasActivity && Math.abs(r.openingQty) <= 0.0001 && Math.abs(r.closingQty) <= 0.0001) {
        return false;
      }
    } else if (activityFilter === "period_activity") {
      if (!r.hasActivity) return false;
    } else if (activityFilter === "negative_only") {
      if (!r.isNegative) return false;
    }

    if (!q) return true;
    return (
      r.ingredientName.toLowerCase().includes(q) ||
      r.categoryName.toLowerCase().includes(q) ||
      r.supplierName.toLowerCase().includes(q) ||
      r.storeAliases.some((a) => a.toLowerCase().includes(q)) ||
      r.oldSqlAliases.some((a) => a.toLowerCase().includes(q))
    );
  });

  const payload = {
    rows: filtered,
    totals: computed.totals,
    totalCatalogCount: computed.rows.length,
    negativeItems: computed.totals.negativeItems,
  };
  await cacheSetJson(queryKey, payload, 60);

  return {
    ...payload,
    cacheSource: "miss",
    latencyMs: Math.max(1, Date.now() - started),
  };
}

export async function searchCachedStockIngredients(
  qRaw: string,
  limit = 80
): Promise<{
  items: Ingredient[];
  totalMatches: number;
  cacheSource: CacheHitSource;
  latencyMs: number;
}> {
  const started = Date.now();
  const q = (qRaw || "").trim().toLowerCase();
  const safeLimit = Math.max(1, Math.min(200, limit));
  const key = `${STOCK_CACHE_PREFIX}search:${safeLimit}:${q}`;

  const cached = await cacheGetJson<{ items: Ingredient[]; totalMatches: number }>(key);
  if (cached.value) {
    return {
      ...cached.value,
      cacheSource: cached.source,
      latencyMs: Math.max(1, Date.now() - started),
    };
  }

  const { dataset } = await getCachedStockWorkspace(false);
  if (!q) {
    const items = dataset.ingredients.slice(0, safeLimit);
    const out = { items, totalMatches: dataset.ingredients.length };
    await cacheSetJson(key, out, 60);
    return { ...out, cacheSource: "miss", latencyMs: Math.max(1, Date.now() - started) };
  }

  const scored: Array<{ ing: Ingredient; score: number }> = [];
  for (const ing of dataset.ingredients) {
    const nm = (ing.name || "").toLowerCase();
    const store = dataset.storeAliasesByMaster[ing.id] || [];
    const sql = dataset.sqlAliasesByMaster[ing.id] || [];

    let score = 0;
    if (nm === q) score = 100;
    else if (nm.startsWith(q)) score = 90;
    else if (nm.includes(q)) score = 70;
    else if (store.some((s) => s.toLowerCase().includes(q))) score = 50;
    else if (sql.some((s) => s.toLowerCase().includes(q))) score = 40;

    if (score > 0) scored.push({ ing, score });
  }
  scored.sort((a, b) => b.score - a.score || a.ing.name.localeCompare(b.ing.name));

  const out = {
    items: scored.slice(0, safeLimit).map((s) => s.ing),
    totalMatches: scored.length,
  };
  await cacheSetJson(key, out, 60);
  return { ...out, cacheSource: "miss", latencyMs: Math.max(1, Date.now() - started) };
}

export async function invalidateStockCache(): Promise<void> {
  await cacheDeleteByPrefix(STOCK_CACHE_PREFIX);
}
