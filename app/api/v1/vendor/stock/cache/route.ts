import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import { assertStockViewer, assertStockWriter } from "@/src/modules/vendor-erp/stock-access";
import {
  getCachedStockLedger,
  getCachedStockWorkspace,
  invalidateStockCache,
  searchCachedStockIngredients,
} from "@/src/modules/vendor-erp/stock-cache.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  assertStockViewer(caller);
  const sp = req.nextUrl.searchParams;
  const mode = sp.get("mode") || "workspace";
  const forceRefresh = sp.get("refresh") === "1" || sp.get("refresh") === "true";

  if (mode === "search") {
    const q = sp.get("q") || "";
    const limit = Number(sp.get("limit") || 80);
    const result = await searchCachedStockIngredients(q, Number.isFinite(limit) ? limit : 80);
    return NextResponse.json(result);
  }

  if (mode === "ledger") {
    const today = new Date().toISOString().slice(0, 10);
    const fromDate = sp.get("fromDate") || `${today.slice(0, 7)}-01`;
    const toDate = sp.get("toDate") || today;
    const valuationMode = sp.get("valuationMode") === "actual_purchase" ? "actual_purchase" : "erp_rate";
    const q = sp.get("q") || "";
    const category = sp.get("category") || "ALL";
    const activityFilter = (sp.get("activityFilter") || "has_stock_or_activity") as
      | "has_stock_or_activity"
      | "period_activity"
      | "negative_only"
      | "all";
    const excludeFreshProduce = sp.get("excludeFreshProduce") === "1" || sp.get("excludeFreshProduce") === "true";

    const result = await getCachedStockLedger(
      { fromDate, toDate, valuationMode, q, category, activityFilter, excludeFreshProduce },
      forceRefresh
    );
    return NextResponse.json(result);
  }

  const result = await getCachedStockWorkspace(forceRefresh);
  return NextResponse.json(result);
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  assertStockWriter(caller);
  const body = await req.json().catch(() => ({}));
  await invalidateStockCache();
  if (body?.action === "warm") {
    const result = await getCachedStockWorkspace(true);
    return NextResponse.json({
      invalidated: true,
      warmed: true,
      cacheSource: result.cacheSource,
      latencyMs: result.latencyMs,
    });
  }
  return NextResponse.json({ invalidated: true });
});
