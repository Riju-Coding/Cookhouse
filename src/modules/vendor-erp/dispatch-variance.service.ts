import type { Ingredient } from "@/lib/firestore";
import {
  computeDispatchConsumptionPreview,
  roundAmt,
  roundQty,
  type DispatchPreviewRow,
} from "@/lib/stock-management";
import { cacheDeleteByPrefix } from "@/src/core/cache/redis-cache";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { ForbiddenError, ValidationError } from "@/src/core/errors/problem";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { publishLiveEvent } from "@/src/core/realtime/event-bus";
import { listPhase3Docs } from "@/src/modules/client-meal/legacy-phase3.service";
import { getLegacyStockWorkspaceDataset } from "@/src/modules/vendor-erp/legacy-erp-stock.service";

export interface DispatchVarianceRow {
  ingredientId: string;
  ingredientName: string;
  unit: string;
  theoreticalQty: number;
  theoreticalAmount: number;
  actualIssuedQty: number;
  actualIssuedAmount: number;
  varianceQty: number;
  varianceAmount: number;
  variancePct: number | null;
  status: "matched" | "over_issued" | "under_issued" | "unissued" | "ad_hoc_only";
  usedInDishes: string[];
  rate: number;
}

export interface DispatchVarianceReport {
  fromDate: string;
  toDate: string;
  companyId?: string | null;
  dispatchDocsCount: number;
  totals: {
    theoreticalAmount: number;
    actualIssuedAmount: number;
    varianceAmount: number;
    variancePct: number | null;
    overIssuedCount: number;
    underIssuedCount: number;
    unissuedCount: number;
    adHocCount: number;
    matchedCount: number;
  };
  rows: DispatchVarianceRow[];
  committedConsumptions?: { count: number; ids: string[] };
}

function assertVarianceAccess(caller: LegacyCallerContext, isWrite: boolean): void {
  if (
    caller.isSuperAdmin ||
    caller.isAdminManager ||
    caller.userType === "super_admin" ||
    caller.userType === "vendor_staff"
  ) {
    return;
  }
  if (!isWrite && caller.userType === "company_user") {
    return;
  }
  throw new ForbiddenError("Vendor or Super Admin permissions are required for stock variance operations.");
}

function normalizeIsoDate(val: unknown): string {
  const s = String(val || "").trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return "";
}

export async function computeDispatchStockVariance(
  caller: LegacyCallerContext,
  input: {
    fromDate: string;
    toDate?: string;
    companyId?: string;
    inlineCompaniesDispatch?: Array<{
      companyId?: string;
      companyName?: string;
      date?: string;
      items?: Array<{ menuItemId?: string; recipeId?: string; name: string; quantity: number }>;
    }>;
    commitConsumption?: boolean;
  }
): Promise<DispatchVarianceReport> {
  assertVarianceAccess(caller, Boolean(input.commitConsumption));

  const fromDate = normalizeIsoDate(input.fromDate);
  const toDate = normalizeIsoDate(input.toDate || input.fromDate);
  if (!fromDate || !toDate) {
    throw new ValidationError("Valid fromDate (YYYY-MM-DD) is required.");
  }

  await ensureCoreDbReady();
  const [dataset, dispatchDocs] = await Promise.all([
    getLegacyStockWorkspaceDataset(),
    input.inlineCompaniesDispatch ? Promise.resolve([]) : listPhase3Docs("dailyDispatch"),
  ]);

  const byDateDispatches = new Map<
    string,
    Array<{
      companyId?: string;
      companyName?: string;
      items?: Array<{ menuItemId?: string; recipeId?: string; name: string; quantity: number }>;
    }>
  >();

  let dispatchDocsCount = 0;

  if (Array.isArray(input.inlineCompaniesDispatch)) {
    dispatchDocsCount = input.inlineCompaniesDispatch.length > 0 ? 1 : 0;
    for (const c of input.inlineCompaniesDispatch) {
      if (input.companyId && c.companyId && c.companyId !== input.companyId) continue;
      const d = normalizeIsoDate(c.date || fromDate) || fromDate;
      if (d < fromDate || d > toDate) continue;
      const list = byDateDispatches.get(d) || [];
      list.push(c);
      byDateDispatches.set(d, list);
    }
  } else {
    for (const doc of dispatchDocs) {
      const docDate = normalizeIsoDate(doc.date || doc.id);
      if (!docDate || docDate < fromDate || docDate > toDate) continue;
      dispatchDocsCount += 1;
      const companies = Array.isArray(doc.companies) ? doc.companies : [];
      const filteredCompanies = input.companyId
        ? companies.filter((c: any) => c.companyId === input.companyId)
        : companies;
      if (filteredCompanies.length > 0) {
        const list = byDateDispatches.get(docDate) || [];
        list.push(...filteredCompanies);
        byDateDispatches.set(docDate, list);
      }
    }
  }

  // Explode each date's dispatched dishes into theoretical recipe raw-ingredient consumption
  const theoMap = new Map<string, DispatchPreviewRow & { dishes: Set<string> }>();
  const theoRowsByDate: Array<{ date: string; row: DispatchPreviewRow }> = [];

  for (const [targetDate, companiesDispatch] of byDateDispatches.entries()) {
    const dayPreview = computeDispatchConsumptionPreview({
      companiesDispatch,
      recipes: dataset.recipes,
      ingredients: dataset.ingredients as Ingredient[],
      targetDate,
      storeAliasesByMaster: dataset.storeAliasesByMaster,
      sqlAliasesByMaster: dataset.sqlAliasesByMaster,
    });

    for (const row of dayPreview) {
      theoRowsByDate.push({ date: targetDate, row });
      const prev = theoMap.get(row.ingredientId);
      if (prev) {
        prev.qty = roundQty(prev.qty + row.qty);
        prev.amount = roundAmt(prev.amount + row.amount);
        for (const d of row.usedInDishes) prev.dishes.add(d);
      } else {
        theoMap.set(row.ingredientId, {
          ...row,
          dishes: new Set(row.usedInDishes),
        });
      }
    }
  }

  // Aggregate actual store issues across [fromDate, toDate]
  const actualMap = new Map<
    string,
    { ingredientId: string; ingredientName: string; unit: string; qty: number; amount: number; rate: number }
  >();

  for (const iss of dataset.issues || []) {
    const d = normalizeIsoDate(iss.date);
    if (!d || d < fromDate || d > toDate) continue;
    if (input.companyId && iss.companyId && iss.companyId !== input.companyId) continue;
    const ingId = String(iss.ingredientId || iss.ingredientName || "").trim();
    if (!ingId) continue;

    const prev = actualMap.get(ingId);
    const q = Number(iss.qty) || 0;
    const amt = Number(iss.amount) || 0;
    if (prev) {
      prev.qty = roundQty(prev.qty + q);
      prev.amount = roundAmt(prev.amount + amt);
    } else {
      actualMap.set(ingId, {
        ingredientId: ingId,
        ingredientName: String(iss.ingredientName || ingId),
        unit: String(iss.unit || "Kg"),
        qty: roundQty(q),
        amount: roundAmt(amt),
        rate: Number(iss.rate) || 0,
      });
    }
  }

  // Merge Theoretical vs Actual into unified variance rows
  const allIds = new Set<string>([...theoMap.keys(), ...actualMap.keys()]);
  const rows: DispatchVarianceRow[] = [];

  let overIssuedCount = 0;
  let underIssuedCount = 0;
  let unissuedCount = 0;
  let adHocCount = 0;
  let matchedCount = 0;
  let totalTheoreticalAmount = 0;
  let totalActualIssuedAmount = 0;

  for (const id of allIds) {
    const theo = theoMap.get(id);
    const act = actualMap.get(id);
    const theoQty = theo ? theo.qty : 0;
    const theoAmt = theo ? theo.amount : 0;
    const actQty = act ? act.qty : 0;
    const actAmt = act ? act.amount : 0;
    const varianceQty = roundQty(actQty - theoQty);
    const varianceAmount = roundAmt(actAmt - theoAmt);
    const variancePct =
      theoQty > 0 ? Math.round(((actQty - theoQty) / theoQty) * 1000) / 10 : null;

    let status: DispatchVarianceRow["status"] = "matched";
    if (theoQty > 0 && actQty === 0) {
      status = "unissued";
      unissuedCount++;
    } else if (theoQty === 0 && actQty > 0) {
      status = "ad_hoc_only";
      adHocCount++;
    } else if (Math.abs(varianceQty) <= Math.max(0.05, theoQty * 0.03)) {
      status = "matched";
      matchedCount++;
    } else if (varianceQty > 0) {
      status = "over_issued";
      overIssuedCount++;
    } else {
      status = "under_issued";
      underIssuedCount++;
    }

    totalTheoreticalAmount = roundAmt(totalTheoreticalAmount + theoAmt);
    totalActualIssuedAmount = roundAmt(totalActualIssuedAmount + actAmt);

    rows.push({
      ingredientId: id,
      ingredientName: theo?.ingredientName || act?.ingredientName || id,
      unit: theo?.unit || act?.unit || "Kg",
      theoreticalQty: theoQty,
      theoreticalAmount: theoAmt,
      actualIssuedQty: actQty,
      actualIssuedAmount: actAmt,
      varianceQty,
      varianceAmount,
      variancePct,
      status,
      usedInDishes: theo ? Array.from(theo.dishes) : [],
      rate: theo?.rate || act?.rate || 0,
    });
  }

  rows.sort((a, b) => Math.abs(b.varianceAmount) - Math.abs(a.varianceAmount));

  let committedConsumptions: { count: number; ids: string[] } | undefined;
  if (input.commitConsumption && theoRowsByDate.length > 0) {
    const ids = theoRowsByDate.map(
      ({ date, row }) =>
        `auto_dispatch_${date}_${String(row.ingredientId).replace(/[^a-zA-Z0-9_-]/g, "_")}${input.companyId ? `_${input.companyId}` : ""}`
    );

    await withSystemTx(async (client) => {
      await client.query(
        `INSERT INTO erp_supply.legacy_stock_consumptions (
           legacy_fs_id, tx_date, ingredient_id, ingredient_name, qty, unit, rate, amount, source, payload
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::numeric[], $9::text[], $10::jsonb[]
         )
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           tx_date = EXCLUDED.tx_date,
           ingredient_id = EXCLUDED.ingredient_id,
           ingredient_name = EXCLUDED.ingredient_name,
           qty = EXCLUDED.qty,
           unit = EXCLUDED.unit,
           rate = EXCLUDED.rate,
           amount = EXCLUDED.amount,
           source = EXCLUDED.source,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          ids,
          theoRowsByDate.map((x) => x.date),
          theoRowsByDate.map((x) => x.row.ingredientId),
          theoRowsByDate.map((x) => x.row.ingredientName),
          theoRowsByDate.map((x) => x.row.qty),
          theoRowsByDate.map((x) => x.row.unit),
          theoRowsByDate.map((x) => x.row.rate),
          theoRowsByDate.map((x) => x.row.amount),
          theoRowsByDate.map(() => "dispatch_calculation"),
          theoRowsByDate.map((x) =>
            JSON.stringify({
              date: x.date,
              ingredientId: x.row.ingredientId,
              ingredientName: x.row.ingredientName,
              qty: x.row.qty,
              unit: x.row.unit,
              rate: x.row.rate,
              amount: x.row.amount,
              usedInDishes: x.row.usedInDishes,
              source: "dispatch_calculation",
              ...(input.companyId ? { companyId: input.companyId } : {}),
            })
          ),
        ]
      );
    });

    await cacheDeleteByPrefix("stock:");
    publishLiveEvent({
      topic: "stock",
      action: "updated",
      companyId: input.companyId || undefined,
      userId: caller.legacyUserId,
      summary: `Committed ${ids.length} dispatch-calculated stock consumptions (${fromDate} to ${toDate})`,
    }).catch(() => {});

    committedConsumptions = { count: ids.length, ids };
  }

  const totalVarianceAmount = roundAmt(totalActualIssuedAmount - totalTheoreticalAmount);
  const totalVariancePct =
    totalTheoreticalAmount > 0
      ? Math.round(((totalActualIssuedAmount - totalTheoreticalAmount) / totalTheoreticalAmount) * 1000) / 10
      : null;

  return {
    fromDate,
    toDate,
    companyId: input.companyId || null,
    dispatchDocsCount,
    totals: {
      theoreticalAmount: totalTheoreticalAmount,
      actualIssuedAmount: totalActualIssuedAmount,
      varianceAmount: totalVarianceAmount,
      variancePct: totalVariancePct,
      overIssuedCount,
      underIssuedCount,
      unissuedCount,
      adHocCount,
      matchedCount,
    },
    rows,
    ...(committedConsumptions ? { committedConsumptions } : {}),
  };
}
