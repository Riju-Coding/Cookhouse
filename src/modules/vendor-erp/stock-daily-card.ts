/**
 * Daily stock card (ENG-0023): one row per item with opening, purchase, consumption broken
 * up by where it went (meal service, department, sister concern / client, other), and closing.
 * Quantities follow the stock ledger (computeStockLedger); amounts use the software rate
 * (Ingredients → date-wise rate) in force on the card's last date, per stock unit.
 *
 * Pure: no database or mail here, so it can be tested with plain objects.
 */
import ExcelJS from "exceljs";
import type { Ingredient, Template, Supplier } from "@/lib/firestore";
import {
  computeStockLedger,
  getCanonicalIngredientUnit,
  normalizeUnitLabel,
  type StockConsumptionEntry,
  type StockIssueDepartment,
  type StockIssueEntry,
  type StockOpeningSnapshot,
  type StockPurchaseEntry,
} from "@/lib/stock-management";
import { calculateIngredientCost, isPackContainerUnit, parsePackSizeFromText } from "@/lib/ingredient-pricing";

export type StockCardMode = "qty" | "amount" | "both";
export const STOCK_CARD_MODES: readonly StockCardMode[] = ["qty", "amount", "both"];

export interface StockCardInput {
  ingredients: Ingredient[];
  templates: Template[];
  suppliers: Supplier[];
  departments?: StockIssueDepartment[];
  snapshots: StockOpeningSnapshot[];
  purchases: StockPurchaseEntry[];
  consumptions: StockConsumptionEntry[];
  issues: StockIssueEntry[];
  fromDate: string;
  toDate: string;
}

export type StockCardDestinationGroup = "meal" | "department" | "client" | "other";

export interface StockCardDestination {
  key: string;
  label: string;
  group: StockCardDestinationGroup;
}

export interface StockCardRate {
  /** Rate per stock unit; 0 when no rate is known. */
  rate: number;
  /** Where the rate came from, for the "Rate source" column. */
  source: string;
  /** True when the rate is not the software rate (fallback) or its unit could not be matched. */
  warning: boolean;
}

export interface StockCardRow {
  ingredientId: string;
  name: string;
  category: string;
  unit: string;
  openingQty: number;
  purchaseQty: number;
  /** Quantity per destination key. */
  out: Record<string, number>;
  totalOutQty: number;
  closingQty: number;
  rate: StockCardRate;
}

export interface StockCardModel {
  fromDate: string;
  toDate: string;
  destinations: StockCardDestination[];
  rows: StockCardRow[];
  /** For a range: one card per day, in date order, with the range's columns. */
  days?: StockCardModel[];
}

const GROUP_LABEL: Record<StockCardDestinationGroup, string> = {
  meal: "Kitchen meals",
  department: "Departments",
  client: "Sister concerns & clients",
  other: "Other",
};
const GROUP_ORDER: StockCardDestinationGroup[] = ["meal", "department", "client", "other"];
const MEAL_ORDER = ["breakfast", "lunch", "snacks", "dinner", "tuckshop"];

const round = (n: number, d = 3) => {
  const f = 10 ** d;
  return Math.round((Number(n) || 0) * f) / f;
};

/** Which column an issue belongs to. */
export function stockCardDestinationFor(iss: StockIssueEntry): StockCardDestination {
  const t = iss.targetType;
  if (t === "meal_service" && iss.serviceName) {
    return { key: `meal:${iss.serviceName.toLowerCase()}`, label: iss.serviceName, group: "meal" };
  }
  if (t === "vendor_department" && iss.departmentName) {
    return { key: `dept:${iss.departmentName.toLowerCase()}`, label: iss.departmentName, group: "department" };
  }
  if (t === "client_site" && iss.companyName) {
    return { key: `client:${iss.companyName.toLowerCase()}`, label: iss.companyName, group: "client" };
  }
  const label = (iss.issuedTo || iss.issueCategory || "Other").split("·")[0].trim() || "Other";
  return { key: `other:${label.toLowerCase()}`, label, group: "other" };
}

function formatDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

function formatWeekday(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", { weekday: "long", timeZone: "UTC" });
}

function dayBefore(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  return dt.toISOString().slice(0, 10);
}

function dayAfter(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Excel sheet name for one day, e.g. "10 Dec Thu". */
export function stockCardDaySheetName(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
  const wd = dt.toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
  return `${day} ${wd}`.replace(/[\\/?*:[\]]/g, "").slice(0, 31);
}

function stampToDay(v: unknown): string {
  if (!v) return "";
  if (typeof v === "string") return v.slice(0, 10);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = (v as { seconds?: number }).seconds;
  return typeof s === "number" ? new Date(s * 1000).toISOString().slice(0, 10) : "";
}

const METRIC_PAIRS = new Set(["Kg|Gm", "Gm|Kg", "Ltr|Ml", "Ml|Ltr"]);
const MEASURE_UNITS = new Set(["Kg", "Gm", "Ltr", "Ml", "Pcs", "Dozen"]);

/** Price per `stockUnit` from a price quoted per `priceUnit`; null when the units cannot be matched. */
function pricePerStockUnit(
  price: number,
  priceUnit: string,
  stockUnit: string,
  packQty?: number,
  packUnit?: string
): number | null {
  const su = normalizeUnitLabel(stockUnit);
  const pu = normalizeUnitLabel(priceUnit);
  if (!pu || su === pu) return price;
  if (METRIC_PAIRS.has(`${su}|${pu}`)) return calculateIngredientCost(1, su, price, pu);
  // Price per pack (packet, tin, bag, case, …) with a known pack size: price per inner unit.
  const isMeasure = MEASURE_UNITS.has(pu);
  if ((isPackContainerUnit(priceUnit) || !isMeasure) && packQty && packQty > 0 && packUnit) {
    const inner = normalizeUnitLabel(packUnit);
    if (inner === su) return price / packQty;
    if (METRIC_PAIRS.has(`${su}|${inner}`)) return calculateIngredientCost(1, su, price / packQty, inner);
  }
  return null;
}

const inr = (n: number) => `₹${(Math.round(n * 100) / 100).toLocaleString("en-IN")}`;

const COMMON_PACK_COUNTS = [6, 10, 12, 15, 20, 24, 25, 30, 36, 40, 48, 50, 60, 100];

type RateFallback = { purchaseRate?: number; purchaseDate?: string; openingRate?: number; openingDate?: string };

/**
 * Several items are counted in their inner unit (litres of oil, pieces of egg, lassi cups) while
 * the label and the software rate are per pack (₹2,275 per 15 L tin, ₹186 per 30-egg tray).
 * When the bill / opening rate shows that, the software rate is divided by the pack count, and the
 * rate source says so. A large gap that does not fit a pack count is flagged, never guessed.
 */
function checkAgainstBills(
  perUnit: number,
  parts: string[],
  ing: Ingredient,
  priceUnit: string,
  fallback: RateFallback
): StockCardRate {
  const ref = fallback.purchaseRate && fallback.purchaseRate > 0 ? fallback.purchaseRate : fallback.openingRate || 0;
  const refLabel = fallback.purchaseRate && fallback.purchaseRate > 0 ? "bill rate" : "opening rate";
  if (!(ref > 0) || !(perUnit > 0)) return { rate: round(perUnit, 4), source: parts.join(" · "), warning: false };
  const ratio = perUnit / ref;
  if (ratio < 3 && ratio > 1 / 3) return { rate: round(perUnit, 4), source: parts.join(" · "), warning: false };
  if (ratio >= 3) {
    const named = parsePackSizeFromText((ing as any).packing) || parsePackSizeFromText(ing.name);
    let count = 0;
    if (named && named.qty > 1 && Math.abs(ratio / named.qty - 1) <= 0.15) count = named.qty;
    else count = COMMON_PACK_COUNTS.find((n) => Math.abs(ratio / n - 1) <= 0.03) || 0;
    if (count) {
      return {
        rate: round(perUnit / count, 4),
        source: [...parts, `${inr(perUnit)} per ${priceUnit} ÷ ${count} (stock counted per piece / litre / kg)`].join(" · "),
        warning: false,
      };
    }
  }
  return {
    rate: round(perUnit, 4),
    source: [...parts, `${ratio.toFixed(1)}× the ${refLabel} ${inr(ref)}: check the rate unit`].join(" · "),
    warning: true,
  };
}

/**
 * Software rate for an item on `date`, per stock unit, with where it came from:
 * the date-wise rate's period (from → next rate date, or "till now") and when it was last changed.
 * Falls back to the latest bill rate or the opening rate, saying so.
 */
export function stockCardRate(
  ing: Ingredient,
  date: string,
  fallback: { purchaseRate?: number; purchaseDate?: string; openingRate?: number; openingDate?: string } = {}
): StockCardRate {
  const stockUnit = getCanonicalIngredientUnit(ing);
  const any = ing as any;
  const parsed = parsePackSizeFromText(any.packing) || parsePackSizeFromText(ing.name);
  const ingPackQty = Number(any.packNetQty) > 0 ? Number(any.packNetQty) : parsed?.qty;
  const ingPackUnit = any.packNetUnit || parsed?.unit;
  const history = (Array.isArray(any.priceHistory) ? [...any.priceHistory] : [])
    .filter((h: any) => h && h.effectiveDate && Number(h.price) > 0)
    .sort((a: any, b: any) => String(a.effectiveDate).localeCompare(String(b.effectiveDate)));

  const idx = history.reduce((found: number, h: any, i: number) => (h.effectiveDate <= date ? i : found), -1);
  if (idx >= 0) {
    const rec = history[idx];
    const next = history[idx + 1];
    const unit = rec.unit || any.priceUnit || stockUnit;
    const perUnit = pricePerStockUnit(
      Number(rec.price),
      unit,
      stockUnit,
      Number(rec.packNetQty) > 0 ? Number(rec.packNetQty) : ingPackQty,
      rec.packNetUnit || ingPackUnit
    );
    const period = `${formatDay(rec.effectiveDate)} – ${next ? formatDay(dayBefore(next.effectiveDate)) : "till now"}`;
    const changed = stampToDay(rec.updatedAt || rec.createdAt);
    const parts = [`Date-wise rate ${period}`];
    if (changed) parts.push(`last changed ${formatDay(changed)}`);
    if (perUnit === null) {
      parts.push(`rate is per ${unit}, stock is in ${stockUnit}: check`);
      return { rate: round(Number(rec.price), 4), source: parts.join(" · "), warning: true };
    }
    if (normalizeUnitLabel(unit) !== normalizeUnitLabel(stockUnit)) parts.push(`${inr(Number(rec.price))} per ${unit}`);
    return checkAgainstBills(perUnit, parts, ing, unit, fallback);
  }

  const base = Number(any.price ?? any.rate ?? any.u1Price ?? 0) || 0;
  if (base > 0) {
    const unit = any.priceUnit || any.rateUnit || any.u1 || stockUnit;
    const perUnit = pricePerStockUnit(base, unit, stockUnit, ingPackQty, ingPackUnit);
    const changed = stampToDay(any.updatedAt);
    const parts = ["Base rate (no date-wise rate on this date)"];
    if (changed) parts.push(`item last changed ${formatDay(changed)}`);
    if (perUnit === null) {
      parts.push(`rate is per ${unit}, stock is in ${stockUnit}: check`);
      return { rate: round(base, 4), source: parts.join(" · "), warning: true };
    }
    return checkAgainstBills(perUnit, parts, ing, unit, fallback);
  }

  if (fallback.purchaseRate && fallback.purchaseRate > 0) {
    return {
      rate: round(fallback.purchaseRate, 4),
      source: `No software rate · bill rate of ${formatDay(fallback.purchaseDate || date)}`,
      warning: true,
    };
  }
  if (fallback.openingRate && fallback.openingRate > 0) {
    return {
      rate: round(fallback.openingRate, 4),
      source: `No software rate · opening stock rate of ${formatDay(fallback.openingDate || date)}`,
      warning: true,
    };
  }
  return { rate: 0, source: "No rate in software", warning: true };
}

export function buildStockCardModel(input: StockCardInput): StockCardModel {
  const { fromDate, toDate } = input;
  const ledger = computeStockLedger({
    ingredients: input.ingredients,
    templates: input.templates,
    suppliers: input.suppliers,
    snapshots: input.snapshots,
    purchases: input.purchases,
    consumptions: input.consumptions,
    issues: input.issues,
    fromDate,
    toDate,
    valuationMode: "erp_rate",
  });

  const deptOrder = new Map((input.departments || []).map((d) => [d.name.toLowerCase(), d.sortOrder ?? 999]));
  const destinations = new Map<string, StockCardDestination>();
  const outByIng = new Map<string, Record<string, number>>();
  const add = (ingId: string, dest: StockCardDestination, qty: number) => {
    if (!qty) return;
    destinations.set(dest.key, destinations.get(dest.key) || dest);
    const rec = outByIng.get(ingId) || {};
    rec[dest.key] = (rec[dest.key] || 0) + qty;
    outByIng.set(ingId, rec);
  };
  for (const iss of input.issues) {
    if (!iss.ingredientId || iss.date < fromDate || iss.date > toDate) continue;
    add(iss.ingredientId, stockCardDestinationFor(iss), Number(iss.qty) || 0);
  }
  const dispatch: StockCardDestination = { key: "other:dispatch", label: "Dispatch / other use", group: "other" };
  for (const c of input.consumptions) {
    if (!c.ingredientId || c.date < fromDate || c.date > toDate) continue;
    add(c.ingredientId, dispatch, Number(c.qty) || 0);
  }

  // Latest bill / opening rates for items with no software rate.
  const lastPurchase = new Map<string, { rate: number; date: string }>();
  for (const p of input.purchases) {
    if (!p.ingredientId || p.date > toDate || !(Number(p.qty) > 0) || !(Number(p.amount) > 0)) continue;
    const prev = lastPurchase.get(p.ingredientId);
    if (!prev || p.date >= prev.date) lastPurchase.set(p.ingredientId, { rate: Number(p.amount) / Number(p.qty), date: p.date });
  }
  const lastOpening = new Map<string, { rate: number; date: string }>();
  for (const s of input.snapshots) {
    if (!s.ingredientId || s.effectiveDate > toDate || !(Number(s.rate) > 0)) continue;
    const prev = lastOpening.get(s.ingredientId);
    if (!prev || s.effectiveDate >= prev.date) lastOpening.set(s.ingredientId, { rate: Number(s.rate), date: s.effectiveDate });
  }

  const ingById = new Map(input.ingredients.map((i) => [i.id, i]));
  const rows: StockCardRow[] = [];
  for (const r of ledger.rows) {
    if (!r.hasActivity && Math.abs(r.openingQty) <= 0.0001 && Math.abs(r.closingQty) <= 0.0001) continue;
    const ing = ingById.get(r.ingredientId);
    if (!ing) continue;
    const out = outByIng.get(r.ingredientId) || {};
    const lp = lastPurchase.get(r.ingredientId);
    const lo = lastOpening.get(r.ingredientId);
    rows.push({
      ingredientId: r.ingredientId,
      name: r.ingredientName,
      category: r.categoryName,
      unit: r.unit,
      openingQty: round(r.openingQty),
      purchaseQty: round(r.purchaseQty),
      out: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, round(v)])),
      totalOutQty: round(r.totalConsumptionQty || r.consumptionQty + r.issueQty),
      closingQty: round(r.closingQty),
      rate: stockCardRate(ing, toDate, {
        purchaseRate: lp?.rate,
        purchaseDate: lp?.date,
        openingRate: lo?.rate,
        openingDate: lo?.date,
      }),
    });
  }
  rows.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));

  const sortKey = (d: StockCardDestination): [number, number, string] => {
    const g = GROUP_ORDER.indexOf(d.group);
    if (d.group === "meal") {
      const i = MEAL_ORDER.indexOf(d.label.toLowerCase());
      return [g, i < 0 ? 99 : i, d.label];
    }
    if (d.group === "department") return [g, deptOrder.get(d.label.toLowerCase()) ?? 999, d.label];
    if (d.key === dispatch.key) return [g, 1000, d.label];
    return [g, 0, d.label];
  };
  const sortedDest = Array.from(destinations.values()).sort((a, b) => {
    const [ga, oa, la] = sortKey(a);
    const [gb, ob, lb] = sortKey(b);
    return ga - gb || oa - ob || la.localeCompare(lb);
  });

  const model: StockCardModel = { fromDate, toDate, destinations: sortedDest, rows };
  if (fromDate < toDate) {
    model.days = [];
    for (let d = fromDate; d <= toDate; d = dayAfter(d)) {
      const day = buildStockCardModel({ ...input, fromDate: d, toDate: d });
      // Same columns on every day sheet as on the summary, so they line up.
      model.days.push({ ...day, destinations: sortedDest });
    }
  }
  return model;
}

export function stockCardTitle(model: Pick<StockCardModel, "fromDate" | "toDate">): string {
  return model.fromDate === model.toDate
    ? `${formatDay(model.fromDate)} (${formatWeekday(model.fromDate)})`
    : `${formatDay(model.fromDate)} to ${formatDay(model.toDate)}`;
}

export function stockCardFileName(model: Pick<StockCardModel, "fromDate" | "toDate">): string {
  return model.fromDate === model.toDate
    ? `Stock-Card-${model.fromDate}.xlsx`
    : `Stock-Card-${model.fromDate}-to-${model.toDate}.xlsx`;
}

export interface StockCardTotals {
  items: number;
  negativeItems: number;
  openingAmount: number;
  purchaseAmount: number;
  outAmount: number;
  closingAmount: number;
}

export function stockCardTotals(model: StockCardModel): StockCardTotals {
  let openingAmount = 0;
  let purchaseAmount = 0;
  let outAmount = 0;
  let closingAmount = 0;
  let negativeItems = 0;
  for (const r of model.rows) {
    openingAmount += r.openingQty * r.rate.rate;
    purchaseAmount += r.purchaseQty * r.rate.rate;
    outAmount += r.totalOutQty * r.rate.rate;
    closingAmount += r.closingQty * r.rate.rate;
    if (r.closingQty < -0.0001) negativeItems++;
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    items: model.rows.length,
    negativeItems,
    openingAmount: r2(openingAmount),
    purchaseAmount: r2(purchaseAmount),
    outAmount: r2(outAmount),
    closingAmount: r2(closingAmount),
  };
}

// ─── Excel ────────────────────────────────────────────────────────────────────

const HEAD_FILL = "FF1E3A5F";
const SUB_FILL = "FFDCE6F2";
const GROUP_FILL: Record<string, string> = {
  opening: "FFE8F0FE",
  purchase: "FFE6F4EA",
  consumption: "FFFEF3E2",
  closing: "FFF3E8FD",
};
const QTY_FMT = "#,##0.###;[Red]-#,##0.###;\"-\"";
const AMT_FMT = "₹#,##,##0.00;[Red]-₹#,##,##0.00;\"-\"";

interface ValueCol {
  group: "opening" | "purchase" | "consumption" | "closing";
  /** Second header row: destination name or the group name again. */
  label: string;
  kind: "qty" | "amount";
  value: (r: StockCardRow) => number;
}

type StockCardMeta = { organisation?: string; generatedAt?: Date; generatedBy?: string };

export async function buildStockCardWorkbook(
  model: StockCardModel,
  mode: StockCardMode,
  meta: StockCardMeta = {}
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = meta.generatedBy || "INhouseFM";
  wb.created = meta.generatedAt || new Date();
  const days = model.days || [];
  writeCardSheet(wb, model, mode, meta, days.length ? "Summary" : "Stock card", days.length ? "Summary" : "");
  for (const day of days) writeCardSheet(wb, day, mode, meta, stockCardDaySheetName(day.fromDate), "");
  writeNotesSheet(wb, model, mode);

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}

function writeCardSheet(
  wb: ExcelJS.Workbook,
  model: StockCardModel,
  mode: StockCardMode,
  meta: StockCardMeta,
  sheetName: string,
  heading: string
): void {
  const ws = wb.addWorksheet(sheetName, {
    views: [{ state: "frozen", xSplit: 2, ySplit: mode === "both" ? 5 : 4 }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });

  const kinds: Array<"qty" | "amount"> = mode === "both" ? ["qty", "amount"] : [mode];
  const cols: ValueCol[] = [];
  const pushPair = (group: ValueCol["group"], label: string, q: (r: StockCardRow) => number) => {
    for (const kind of kinds) {
      cols.push({ group, label, kind, value: kind === "qty" ? q : (r) => q(r) * r.rate.rate });
    }
  };
  pushPair("opening", "Opening", (r) => r.openingQty);
  pushPair("purchase", "Purchase", (r) => r.purchaseQty);
  for (const d of model.destinations) pushPair("consumption", d.label, (r) => r.out[d.key] || 0);
  pushPair("consumption", "Total consumption", (r) => r.totalOutQty);
  pushPair("closing", "Closing", (r) => r.closingQty);

  const fixed = ["S.No", "Item name", "Category", "Unit"];
  const showRate = mode !== "qty";
  const tail = showRate ? ["Rate (₹ per unit)", "Rate source"] : [];
  const totalCols = fixed.length + cols.length + tail.length;
  const firstValueCol = fixed.length + 1;

  // Row 1: merged heading (the day, or the range). Row 2: what the numbers are.
  ws.mergeCells(1, 1, 1, totalCols);
  const title = ws.getCell(1, 1);
  title.value = `${meta.organisation ? `${meta.organisation} · ` : ""}Daily Stock Card · ${stockCardTitle(model)}${heading ? ` · ${heading}` : ""}`;
  title.font = { bold: true, size: 14, color: { argb: "FFFFFFFF" } };
  title.alignment = { horizontal: "center", vertical: "middle" };
  title.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEAD_FILL } };
  ws.getRow(1).height = 26;

  ws.mergeCells(2, 1, 2, totalCols);
  const sub = ws.getCell(2, 1);
  const modeText = mode === "qty" ? "Quantity only" : mode === "amount" ? "Amount (₹) only" : "Quantity and amount (₹)";
  sub.value =
    `${modeText} · Closing = Opening + Purchase − Consumption` +
    (showRate ? ` · Amounts at the software rate in force on ${formatDay(model.toDate)}` : "") +
    ` · Generated ${(meta.generatedAt || new Date()).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}` +
    (meta.generatedBy ? ` by ${meta.generatedBy}` : "");
  sub.font = { italic: true, size: 9, color: { argb: "FF475569" } };
  sub.alignment = { horizontal: "center" };

  // Header rows: 3 = group, 4 = destination / name, 5 = Qty / ₹ (both mode only).
  const hGroup = 3;
  const hName = 4;
  const hKind = mode === "both" ? 5 : 4;
  const lastHeader = hKind;
  const styleHead = (cell: ExcelJS.Cell, fill: string, bold = true) => {
    cell.font = { bold, size: 10 };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
    cell.border = { top: { style: "thin" }, bottom: { style: "thin" }, left: { style: "thin" }, right: { style: "thin" } };
  };

  fixed.forEach((h, i) => {
    ws.mergeCells(hGroup, i + 1, lastHeader, i + 1);
    const c = ws.getCell(hGroup, i + 1);
    c.value = h;
    styleHead(c, SUB_FILL);
  });
  tail.forEach((h, i) => {
    const col = fixed.length + cols.length + i + 1;
    ws.mergeCells(hGroup, col, lastHeader, col);
    const c = ws.getCell(hGroup, col);
    c.value = h;
    styleHead(c, SUB_FILL);
  });

  const groupName: Record<ValueCol["group"], string> = {
    opening: "Opening",
    purchase: "Purchase",
    consumption: "Consumption",
    closing: "Closing",
  };
  // Group header spans.
  let i = 0;
  while (i < cols.length) {
    let j = i;
    while (j + 1 < cols.length && cols[j + 1].group === cols[i].group) j++;
    const c1 = firstValueCol + i;
    const c2 = firstValueCol + j;
    const isConsumption = cols[i].group === "consumption";
    // Opening / purchase / closing: the group name spans the name row too.
    const bottom = isConsumption ? hGroup : hName;
    if (c2 > c1 || bottom > hGroup) ws.mergeCells(hGroup, c1, bottom, c2);
    const c = ws.getCell(hGroup, c1);
    c.value = groupName[cols[i].group];
    styleHead(c, GROUP_FILL[cols[i].group]);
    i = j + 1;
  }
  // Destination names under "Consumption" (each spans Qty + ₹ in both mode).
  i = 0;
  while (i < cols.length) {
    let j = i;
    while (j + 1 < cols.length && cols[j + 1].group === cols[i].group && cols[j + 1].label === cols[i].label) j++;
    if (cols[i].group === "consumption") {
      const c1 = firstValueCol + i;
      const c2 = firstValueCol + j;
      if (c2 > c1) ws.mergeCells(hName, c1, hName, c2);
      const c = ws.getCell(hName, c1);
      const dest = model.destinations.find((d) => d.label === cols[i].label);
      c.value = cols[i].label;
      if (dest) c.note = GROUP_LABEL[dest.group];
      styleHead(c, GROUP_FILL.consumption, cols[i].label === "Total consumption");
    }
    i = j + 1;
  }
  if (mode === "both") {
    cols.forEach((col, k) => {
      const c = ws.getCell(hKind, firstValueCol + k);
      c.value = col.kind === "qty" ? "Qty" : "₹";
      styleHead(c, GROUP_FILL[col.group], false);
    });
  }

  // Body.
  let rowNo = lastHeader + 1;
  model.rows.forEach((r, idx) => {
    const values: Array<string | number | null> = [idx + 1, r.name, r.category, r.unit];
    for (const col of cols) {
      const v = col.value(r);
      values.push(Math.abs(v) < 0.0005 ? null : col.kind === "qty" ? round(v) : Math.round(v * 100) / 100);
    }
    if (showRate) values.push(r.rate.rate || null, r.rate.source);
    const row = ws.getRow(rowNo);
    row.values = values;
    cols.forEach((col, k) => {
      const cell = row.getCell(firstValueCol + k);
      cell.numFmt = col.kind === "qty" ? QTY_FMT : AMT_FMT;
      if (col.group === "closing" || col.label === "Total consumption") cell.font = { bold: true };
    });
    if (showRate) {
      row.getCell(firstValueCol + cols.length).numFmt = "#,##0.00##";
      const src = row.getCell(firstValueCol + cols.length + 1);
      src.font = { size: 9, color: { argb: r.rate.warning ? "FFB45309" : "FF475569" } };
    }
    if (r.closingQty < -0.0001) row.getCell(2).font = { color: { argb: "FFB91C1C" }, bold: true };
    rowNo++;
  });

  // Amount totals (quantities in different units cannot be added up).
  if (mode !== "qty" && model.rows.length) {
    const row = ws.getRow(rowNo);
    row.getCell(2).value = "Total (₹)";
    row.getCell(2).font = { bold: true };
    cols.forEach((col, k) => {
      if (col.kind !== "amount") return;
      const total = model.rows.reduce((n, r) => n + col.value(r), 0);
      const cell = row.getCell(firstValueCol + k);
      cell.value = Math.round(total * 100) / 100;
      cell.numFmt = AMT_FMT;
      cell.font = { bold: true };
    });
    row.eachCell((c) => {
      c.border = { top: { style: "double" } };
    });
    rowNo++;
  }

  // Column widths.
  ws.getColumn(1).width = 6;
  ws.getColumn(2).width = 40;
  ws.getColumn(3).width = 18;
  ws.getColumn(4).width = 8;
  cols.forEach((col, k) => {
    ws.getColumn(firstValueCol + k).width = col.kind === "qty" ? 11 : 13;
  });
  if (showRate) {
    ws.getColumn(firstValueCol + cols.length).width = 12;
    ws.getColumn(firstValueCol + cols.length + 1).width = 58;
  }
  ws.autoFilter = { from: { row: lastHeader, column: 1 }, to: { row: lastHeader, column: totalCols } };
}

function writeNotesSheet(wb: ExcelJS.Workbook, model: StockCardModel, mode: StockCardMode): void {
  // Notes sheet: how to read the card.
  const notes = wb.addWorksheet("Notes");
  const t = stockCardTotals(model);
  const lines: Array<[string, string | number]> = [
    ["Card", stockCardTitle(model)],
    ["Items", t.items],
    ["Items with negative closing (red)", t.negativeItems],
    ["Opening", "Stock at the start of the first day (last opening count rolled forward)."],
    ["Consumption", "Everything issued out of the store, split by where it went: kitchen meals, departments, sister concerns and clients, other."],
    ["Rate", "Software rate from Ingredients → date-wise rate, converted to the stock unit using the pack size."],
    ["Rate source", "The period that rate is valid for (from date – next rate date, or till now) and when it was last changed. Orange = not a software rate, or units need checking."],
  ];
  if (model.days?.length) {
    lines.push(
      ["Sheets", `Summary = the whole range (opening of the first day, closing of the last day). Then one sheet per day, ${model.days.length} in all, in the same layout.`],
      ["Day sheet rates", "Each day sheet uses the rate in force on that day; the Summary uses the rate in force on the last day."]
    );
  }
  if (mode !== "qty") {
    lines.push(
      ["Opening value (₹)", t.openingAmount],
      ["Purchase value (₹)", t.purchaseAmount],
      ["Consumption value (₹)", t.outAmount],
      ["Closing value (₹)", t.closingAmount]
    );
  }
  lines.forEach(([k, v], n) => {
    const row = notes.getRow(n + 1);
    row.values = [k, v];
    row.getCell(1).font = { bold: true };
    if (typeof v === "number" && k.includes("₹")) row.getCell(2).numFmt = AMT_FMT;
  });
  notes.getColumn(1).width = 34;
  notes.getColumn(2).width = 110;
}
