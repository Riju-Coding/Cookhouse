import { getEffectiveIngredientPrice, isPackContainerUnit } from "./ingredient-pricing"
import type { Ingredient, Supplier, Template } from "./firestore"

export type StockIssueCategory =
  | "Ad-hoc Kitchen"
  | "Pantry"
  | "Housekeeping"
  | "Event / VIP"
  | "Staff / Internal"
  | "Wastage / Spoilage"
  | "Transfer Out"
  | "Other"

export const STOCK_ISSUE_CATEGORIES: StockIssueCategory[] = [
  "Ad-hoc Kitchen",
  "Pantry",
  "Housekeeping",
  "Event / VIP",
  "Staff / Internal",
  "Wastage / Spoilage",
  "Transfer Out",
  "Other",
]

export const QUICK_RECIPIENT_PRESETS = [
  "Kitchen",
  "Pantry",
  "Housekeeping",
  "Live Counter",
  "Event / VIP",
  "Staff Mess",
]

export interface StockOpeningSnapshot {
  id: string
  effectiveDate: string // YYYY-MM-DD
  ingredientId: string
  ingredientName: string
  unit: string
  openingQty: number
  rate: number
  openingAmount: number
  source: "manual" | "excel_import" | "carry_forward"
  notes?: string
  createdBy?: string
  updatedAt?: any
}

export interface StockPurchaseEntry {
  id: string
  date: string // YYYY-MM-DD
  ingredientId: string
  ingredientName: string
  unit: string
  qty: number
  inputQty?: number
  inputUnit?: string
  rate: number
  amount: number
  supplierId?: string
  supplierName?: string
  invoiceNo?: string
  source: "manual" | "excel_import"
  aliasUsed?: string
  notes?: string
  createdBy?: string
  createdAt?: any
  updatedAt?: any
}

export interface StockConsumptionEntry {
  id: string
  date: string // YYYY-MM-DD
  ingredientId: string
  ingredientName: string
  unit: string
  qty: number
  inputQty?: number
  inputUnit?: string
  rate: number
  amount: number
  source: "manual" | "excel_import" | "dispatch_auto"
  dispatchDate?: string
  aliasUsed?: string
  notes?: string
  createdBy?: string
  createdAt?: any
  updatedAt?: any
}

export type StockIssueTargetType = "meal_service" | "vendor_department" | "client_site"

export interface StockIssueEntry {
  id: string
  date: string // YYYY-MM-DD
  ingredientId: string
  ingredientName: string
  unit: string
  qty: number
  inputQty?: number
  inputUnit?: string
  rate: number
  amount: number
  targetType?: StockIssueTargetType
  issueCategory: StockIssueCategory
  issuedTo: string
  serviceId?: string
  serviceName?: string
  subServiceId?: string
  subServiceName?: string
  departmentId?: string
  departmentName?: string
  companyId?: string
  companyName?: string
  buildingId?: string
  buildingName?: string
  slipNo?: string
  reason: string
  aliasUsed?: string
  createdBy?: string
  createdAt?: any
  updatedAt?: any
}

export type StockDepartmentType =
  | "kitchen_section"
  | "client_company"
  | "internal_dept"
  | "staff_vip"
  | "utility"

export interface StockIssueDepartment {
  id: string
  name: string
  code: string
  type: StockDepartmentType
  targetType?: StockIssueTargetType
  defaultIssueCategory: StockIssueCategory
  companyId?: string
  companyName?: string
  buildingId?: string
  buildingName?: string
  aliases?: string[]
  color?: string
  description?: string
  sortOrder: number
  isActive: boolean
  createdAt?: any
  updatedAt?: any
}

export interface DepartmentIssueSummaryRow {
  departmentId: string
  departmentName: string
  targetPillar: StockIssueTargetType
  code: string
  type: StockDepartmentType
  defaultIssueCategory: StockIssueCategory
  serviceId?: string
  serviceName?: string
  companyId?: string
  companyName?: string
  buildingId?: string
  buildingName?: string
  color: string
  slipCount: number
  uniqueItemCount: number
  totalQty: number
  totalAmount: number
  sharePct: number
  erpMatchedCount: number
  inhouseCount: number
  lastDate: string
  isCataloged: boolean
}

export interface CategoryLedgerSummaryRow {
  categoryName: string
  isFreshProduce: boolean
  totalSkus: number
  activeSkus: number
  negativeSkus: number
  openingAmount: number
  purchaseAmount: number
  consumptionAmount: number
  issueAmount: number
  closingAmount: number
  closingSharePct: number
}

export interface StockLedgerRow {
  ingredientId: string
  ingredientName: string
  categoryName: string
  isFreshProduce: boolean
  supplierName: string
  unit: string
  rate: number
  oldSqlAliases: string[]
  storeAliases: string[]
  openingQty: number
  purchaseQty: number
  consumptionQty: number
  issueQty: number
  /** Unified total consumption = sum of issues (+ any dispatch/legacy consumptions) */
  totalConsumptionQty: number
  closingQty: number
  openingAmount: number
  purchaseAmount: number
  consumptionAmount: number
  issueAmount: number
  totalConsumptionAmount: number
  closingAmount: number
  hasOpeningSnapshot: boolean
  hasActivity: boolean
  isNegative: boolean
}

export interface StockLedgerSummary {
  rows: StockLedgerRow[]
  totals: {
    totalItems: number
    activeItems: number
    negativeItems: number
    totalOpeningAmount: number
    totalPurchaseAmount: number
    totalConsumptionAmount: number
    totalIssueAmount: number
    totalOutAmount: number
    totalClosingAmount: number
  }
}

export interface DispatchPreviewRow {
  ingredientId: string
  ingredientName: string
  unit: string
  qty: number
  rate: number
  amount: number
  usedInDishes: string[]
}

export function roundQty(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 10000) / 10000
}

export function roundAmt(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 100) / 100
}

export function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number)
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days))
  return dt.toISOString().slice(0, 10)
}

export function getCanonicalIngredientUnit(ingredient?: Partial<Ingredient> | null): string {
  if (!ingredient) return "Kg"
  const raw = (ingredient.priceUnit || ingredient.rateUnit || ingredient.u1 || "Kg").trim()
  return normalizeUnitLabel(raw)
}

export function normalizeUnitLabel(unit?: string): string {
  const u = (unit || "").trim().toLowerCase()
  if (u === "kg" || u === "kgs" || u === "kilogram" || u === "kilograms") return "Kg"
  if (u === "g" || u === "gm" || u === "gms" || u === "gram" || u === "grams") return "Gm"
  if (u === "l" || u === "ltr" || u === "ltrs" || u === "liter" || u === "liters" || u === "litre" || u === "litres") {
    return "Ltr"
  }
  if (u === "ml" || u === "milliliter" || u === "milliliters") return "Ml"
  if (u === "pc" || u === "pcs" || u === "piece" || u === "pieces" || u === "nos" || u === "no") return "Pcs"
  if (u === "tray" || u === "trays") return "Tray"
  if (u === "tin" || u === "tins") return "Tin"
  if (u === "doz" || u === "dozen" || u === "dz") return "Dozen"
  if (u === "pkt" || u === "pkts" || u === "packet" || u === "packets") return "Packet"
  if (u === "btl" || u === "btls" || u === "bottle" || u === "bottles") return "Bottle"
  if (u === "box" || u === "boxes") return "Box"
  if (u === "jar" || u === "jars") return "Jar"
  if (u === "can" || u === "cans") return "Can"
  if (u === "pouch" || u === "pouches") return "Pouch"
  return unit?.trim() || "Kg"
}

/**
 * Converts a quantity from `fromUnit` into the canonical ERP `targetUnit`,
 * handling metric conversions, Dozen/Tray/Tin pack ratios, chicken pcs->kg rules,
 * and ingredient `packNetQty`/`packNetUnit` definitions.
 */
export function convertStockUnitQty(
  qty: number,
  fromUnit: string,
  targetUnit: string,
  ingredient?: Partial<Ingredient> | null,
  overrideMultiplier?: number
): { qty: number; factor: number; conversionNote?: string } {
  if (!Number.isFinite(qty) || qty === 0) return { qty: 0, factor: 1 }
  if (overrideMultiplier && Number.isFinite(overrideMultiplier) && overrideMultiplier > 0) {
    return {
      qty: roundQty(qty * overrideMultiplier),
      factor: overrideMultiplier,
      conversionNote: `×${overrideMultiplier} manual`,
    }
  }

  const f = normalizeUnitLabel(fromUnit).toLowerCase()
  const t = normalizeUnitLabel(targetUnit).toLowerCase()
  if (f === t) return { qty: roundQty(qty), factor: 1 }

  // Direct metric conversions
  if (f === "gm" && t === "kg") return { qty: roundQty(qty / 1000), factor: 0.001, conversionNote: "Gm → Kg (÷1000)" }
  if (f === "kg" && t === "gm") return { qty: roundQty(qty * 1000), factor: 1000, conversionNote: "Kg → Gm (×1000)" }
  if (f === "ml" && t === "ltr") return { qty: roundQty(qty / 1000), factor: 0.001, conversionNote: "Ml → Ltr (÷1000)" }
  if (f === "ltr" && t === "ml") return { qty: roundQty(qty * 1000), factor: 1000, conversionNote: "Ltr → Ml (×1000)" }
  if (f === "dozen" && t === "pcs") return { qty: roundQty(qty * 12), factor: 12, conversionNote: "Dozen → Pcs (×12)" }
  if (f === "pcs" && t === "dozen") return { qty: roundQty(qty / 12), factor: 1 / 12, conversionNote: "Pcs → Dozen (÷12)" }

  const ingName = (ingredient?.name || "").toLowerCase()

  // Egg Tray -> Pcs (30 pcs per tray)
  if (f === "tray" && t === "pcs") {
    const perTray = Number(ingredient?.packNetQty) > 0 ? Number(ingredient?.packNetQty) : 30
    return { qty: roundQty(qty * perTray), factor: perTray, conversionNote: `Tray → Pcs (×${perTray})` }
  }

  // Oil / Ghee Tin -> Ltr or Kg (15 per tin by default)
  if (f === "tin" && (t === "ltr" || t === "kg")) {
    const perTin = Number(ingredient?.packNetQty) > 0 ? Number(ingredient?.packNetQty) : 15
    return { qty: roundQty(qty * perTin), factor: perTin, conversionNote: `Tin → ${t.toUpperCase()} (×${perTin})` }
  }

  // Culinary chicken pcs -> kg conversions
  if (f === "pcs" && t === "kg") {
    if (ingName.includes("boneless") && ingName.includes("chicken")) {
      return { qty: roundQty(qty / 30), factor: 1 / 30, conversionNote: "Boneless Chicken Pcs → Kg (÷30)" }
    }
    if (ingName.includes("chicken") && (ingName.includes("cut") || ingName.includes("curry"))) {
      return { qty: roundQty(qty / 16), factor: 1 / 16, conversionNote: "Chicken Cut Pcs → Kg (÷16)" }
    }
  }

  // Container unit -> base standard unit when packNetQty & packNetUnit exist
  if (isPackContainerUnit(f) && ingredient?.packNetQty && ingredient.packNetQty > 0 && ingredient.packNetUnit) {
    const inner = convertStockUnitQty(
      qty * ingredient.packNetQty,
      ingredient.packNetUnit,
      targetUnit,
      ingredient
    )
    return {
      qty: inner.qty,
      factor: ingredient.packNetQty * inner.factor,
      conversionNote: `${fromUnit} (${ingredient.packNetQty} ${ingredient.packNetUnit}) → ${targetUnit}`,
    }
  }

  return { qty: roundQty(qty), factor: 1 }
}

export function isFreshProduceCategory(categoryName?: string, itemName?: string): boolean {
  const cat = (categoryName || "").trim().toLowerCase()
  const nm = (itemName || "").trim().toLowerCase()
  if (cat.includes("dry fruit") || nm.includes("dry fruit") || nm.includes("cashew") || nm.includes("almond") || nm.includes("raisin") || nm.includes("kismis")) {
    return false
  }
  return (
    cat.includes("vegetable") ||
    cat.includes("fresh veg") ||
    cat === "fruit" ||
    cat === "fruits" ||
    cat.includes("fresh fruit")
  )
}

export function normalizeMatchKey(text: string): string {
  return (text || "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function compactKey(text: string): string {
  return (text || "").toLowerCase().replace(/[^a-z0-9]/g, "")
}

export interface ThreeWayResolverIndex {
  ingredientsById: Map<string, Ingredient>
  erpExactMap: Map<string, Ingredient>
  storeAliasToMasterIds: Map<string, Set<string>>
  sqlAliasToMasterIds: Map<string, Set<string>>
  storeAliasesByMaster: Map<string, string[]>
  sqlAliasesByMaster: Map<string, string[]>
  tokensByMaster: Array<{ ingredient: Ingredient; norm: string; tokens: string[] }>
}

export interface ThreeWayResolutionResult {
  ingredient: Ingredient | null
  matchedBy: "erp_exact" | "store_alias" | "sql_alias" | "fuzzy" | "unmatched"
  confidence: number
  candidates: Array<{ ingredient: Ingredient; score: number }>
}

export function buildThreeWayResolver(
  ingredients: Ingredient[],
  storeAliasByMaster?: Map<string, string[]> | Record<string, string[]>,
  sqlAliasByMaster?: Map<string, string[]> | Record<string, string[]>
): ThreeWayResolverIndex {
  const ingredientsById = new Map<string, Ingredient>()
  const erpExactMap = new Map<string, Ingredient>()
  const storeAliasToMasterIds = new Map<string, Set<string>>()
  const sqlAliasToMasterIds = new Map<string, Set<string>>()
  const storeAliasesByMaster = new Map<string, string[]>()
  const sqlAliasesByMaster = new Map<string, string[]>()
  const tokensByMaster: Array<{ ingredient: Ingredient; norm: string; tokens: string[] }> = []

  for (const ing of ingredients) {
    ingredientsById.set(ing.id, ing)
    const c = compactKey(ing.name)
    if (c) erpExactMap.set(c, ing)
    const n = normalizeMatchKey(ing.name)
    if (n) erpExactMap.set(n, ing)
    tokensByMaster.push({
      ingredient: ing,
      norm: n,
      tokens: n.split(" ").filter((t) => t.length > 1),
    })
  }

  const addAliasEntries = (
    source: Map<string, string[]> | Record<string, string[]> | undefined,
    byMaster: Map<string, string[]>,
    toMasters: Map<string, Set<string>>
  ) => {
    if (!source) return
    const entries = source instanceof Map ? Array.from(source.entries()) : Object.entries(source)
    for (const [masterId, aliases] of entries) {
      if (!ingredientsById.has(masterId)) continue
      const unique = Array.from(new Set((aliases || []).map((a) => a.trim()).filter(Boolean)))
      if (unique.length === 0) continue
      byMaster.set(masterId, unique)
      for (const alias of unique) {
        for (const k of [compactKey(alias), normalizeMatchKey(alias)]) {
          if (!k) continue
          if (!toMasters.has(k)) toMasters.set(k, new Set())
          toMasters.get(k)!.add(masterId)
        }
      }
    }
  }

  addAliasEntries(storeAliasByMaster, storeAliasesByMaster, storeAliasToMasterIds)
  addAliasEntries(sqlAliasByMaster, sqlAliasesByMaster, sqlAliasToMasterIds)

  return {
    ingredientsById,
    erpExactMap,
    storeAliasToMasterIds,
    sqlAliasToMasterIds,
    storeAliasesByMaster,
    sqlAliasesByMaster,
    tokensByMaster,
  }
}

export function resolveThreeWayIngredient(
  queryName: string,
  index: ThreeWayResolverIndex
): ThreeWayResolutionResult {
  const raw = (queryName || "").trim()
  if (!raw) return { ingredient: null, matchedBy: "unmatched", confidence: 0, candidates: [] }

  const norm = normalizeMatchKey(raw)
  const comp = compactKey(raw)

  const exactErp = index.erpExactMap.get(comp) || index.erpExactMap.get(norm)
  if (exactErp) {
    return {
      ingredient: exactErp,
      matchedBy: "erp_exact",
      confidence: 1,
      candidates: [{ ingredient: exactErp, score: 1 }],
    }
  }

  const storeHits = index.storeAliasToMasterIds.get(comp) || index.storeAliasToMasterIds.get(norm)
  if (storeHits && storeHits.size > 0) {
    const firstId = Array.from(storeHits)[0]
    const ing = index.ingredientsById.get(firstId) || null
    if (ing) {
      return {
        ingredient: ing,
        matchedBy: "store_alias",
        confidence: 0.98,
        candidates: Array.from(storeHits)
          .map((id) => index.ingredientsById.get(id))
          .filter(Boolean)
          .map((i) => ({ ingredient: i!, score: 0.98 })),
      }
    }
  }

  const sqlHits = index.sqlAliasToMasterIds.get(comp) || index.sqlAliasToMasterIds.get(norm)
  if (sqlHits && sqlHits.size > 0) {
    const firstId = Array.from(sqlHits)[0]
    const ing = index.ingredientsById.get(firstId) || null
    if (ing) {
      return {
        ingredient: ing,
        matchedBy: "sql_alias",
        confidence: 0.95,
        candidates: Array.from(sqlHits)
          .map((id) => index.ingredientsById.get(id))
          .filter(Boolean)
          .map((i) => ({ ingredient: i!, score: 0.95 })),
      }
    }
  }

  const qTokens = norm.split(" ").filter((t) => t.length > 1)
  if (qTokens.length === 0) {
    return { ingredient: null, matchedBy: "unmatched", confidence: 0, candidates: [] }
  }

  const scored: Array<{ ingredient: Ingredient; score: number }> = []
  for (const item of index.tokensByMaster) {
    if (item.tokens.length === 0) continue
    let overlap = 0
    for (const qt of qTokens) {
      if (item.tokens.includes(qt)) overlap++
    }
    if (overlap === 0) continue
    const precision = overlap / qTokens.length
    const recall = overlap / item.tokens.length
    let f1 = (2 * precision * recall) / (precision + recall)
    if (item.norm.includes(norm) || norm.includes(item.norm)) {
      f1 = Math.max(f1, 0.78)
    }
    if (f1 >= 0.45) {
      scored.push({ ingredient: item.ingredient, score: Math.round(f1 * 100) / 100 })
    }
  }

  scored.sort((a, b) => b.score - a.score)
  const top = scored[0]
  if (top && top.score >= 0.72) {
    return {
      ingredient: top.ingredient,
      matchedBy: "fuzzy",
      confidence: top.score,
      candidates: scored.slice(0, 5),
    }
  }

  return {
    ingredient: null,
    matchedBy: "unmatched",
    confidence: top?.score ?? 0,
    candidates: scored.slice(0, 5),
  }
}

export interface ComputeStockLedgerInput {
  ingredients: Ingredient[]
  templates: Template[]
  suppliers: Supplier[]
  storeAliasesByMaster?: Map<string, string[]> | Record<string, string[]>
  sqlAliasesByMaster?: Map<string, string[]> | Record<string, string[]>
  snapshots: StockOpeningSnapshot[]
  purchases: StockPurchaseEntry[]
  consumptions: StockConsumptionEntry[]
  issues: StockIssueEntry[]
  fromDate: string // YYYY-MM-DD
  toDate: string // YYYY-MM-DD
  valuationMode?: "erp_rate" | "actual_purchase"
}

function getEffectiveRateForStock(
  ingredient: Ingredient,
  targetDate: string,
  fallbackRates?: { snapshotRate?: number; avgPurchaseRate?: number }
): number {
  const eff = getEffectiveIngredientPrice(ingredient, targetDate)
  if (eff.price > 0) return eff.price
  if (fallbackRates?.avgPurchaseRate && fallbackRates.avgPurchaseRate > 0) return fallbackRates.avgPurchaseRate
  if (fallbackRates?.snapshotRate && fallbackRates.snapshotRate > 0) return fallbackRates.snapshotRate
  return 0
}

/**
 * Computes period-exact Quantity & Amount ledger for every canonical ERP Ingredient:
 * Closing Qty = Opening Qty + Purchase Qty - Consumption Qty - Issue Qty
 * Closing Amt = Opening Amt + Purchase Amt - Consumption Amt - Issue Amt
 */
export function computeStockLedger(input: ComputeStockLedgerInput): StockLedgerSummary {
  const {
    ingredients,
    templates,
    suppliers,
    storeAliasesByMaster,
    sqlAliasesByMaster,
    snapshots,
    purchases,
    consumptions,
    issues,
    fromDate,
    toDate,
    valuationMode = "erp_rate",
  } = input

  const templateMap = new Map(templates.map((t) => [t.id, t.name]))
  const supplierMap = new Map(suppliers.map((s) => [s.id, s.name]))

  const getStoreList = (id: string): string[] => {
    if (!storeAliasesByMaster) return []
    return storeAliasesByMaster instanceof Map
      ? storeAliasesByMaster.get(id) || []
      : storeAliasesByMaster[id] || []
  }

  const getSqlList = (id: string): string[] => {
    if (!sqlAliasesByMaster) return []
    return sqlAliasesByMaster instanceof Map
      ? sqlAliasesByMaster.get(id) || []
      : sqlAliasesByMaster[id] || []
  }

  // Group transactions by ingredientId
  const snapsByIng = new Map<string, StockOpeningSnapshot[]>()
  for (const s of snapshots) {
    if (!s.ingredientId || !s.effectiveDate) continue
    const list = snapsByIng.get(s.ingredientId) || []
    list.push(s)
    snapsByIng.set(s.ingredientId, list)
  }
  for (const list of snapsByIng.values()) {
    list.sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))
  }

  const purchByIng = new Map<string, StockPurchaseEntry[]>()
  for (const p of purchases) {
    if (!p.ingredientId || !p.date) continue
    const list = purchByIng.get(p.ingredientId) || []
    list.push(p)
    purchByIng.set(p.ingredientId, list)
  }

  const consByIng = new Map<string, StockConsumptionEntry[]>()
  for (const c of consumptions) {
    if (!c.ingredientId || !c.date) continue
    const list = consByIng.get(c.ingredientId) || []
    list.push(c)
    consByIng.set(c.ingredientId, list)
  }

  const issuesByIng = new Map<string, StockIssueEntry[]>()
  for (const iss of issues) {
    if (!iss.ingredientId || !iss.date) continue
    const list = issuesByIng.get(iss.ingredientId) || []
    list.push(iss)
    issuesByIng.set(iss.ingredientId, list)
  }

  const rows: StockLedgerRow[] = []
  let activeItems = 0
  let negativeItems = 0
  let totalOpeningAmount = 0
  let totalPurchaseAmount = 0
  let totalConsumptionAmount = 0
  let totalIssueAmount = 0
  let totalClosingAmount = 0

  for (const ing of ingredients) {
    const unit = getCanonicalIngredientUnit(ing)
    const categoryName = (ing.templateId && templateMap.get(ing.templateId)) || (ing as any).category || "General"
    const supplierName = (ing.supplier1Id && supplierMap.get(ing.supplier1Id)) || "—"
    const isFreshProduce = isFreshProduceCategory(categoryName, ing.name)

    const ingSnaps = snapsByIng.get(ing.id) || []
    const ingPurch = purchByIng.get(ing.id) || []
    const ingCons = consByIng.get(ing.id) || []
    const ingIssues = issuesByIng.get(ing.id) || []

    // 1. Anchor opening snapshot at or before fromDate
    let anchorDate = ""
    let anchorOpeningQty = 0
    let anchorRate = 0
    let hasOpeningSnapshot = false

    for (const s of ingSnaps) {
      if (s.effectiveDate <= fromDate) {
        anchorDate = s.effectiveDate
        anchorOpeningQty = Number(s.openingQty) || 0
        anchorRate = Number(s.rate) || 0
        hasOpeningSnapshot = true
      }
    }

    // Roll forward transactions between anchorDate (inclusive) and fromDate (exclusive)
    let openingDelta = 0
    let openingActualAmountDelta = 0
    for (const p of ingPurch) {
      if (p.date < fromDate && (!anchorDate || p.date >= anchorDate)) {
        openingDelta += Number(p.qty) || 0
        openingActualAmountDelta += Number(p.amount) || 0
      }
    }
    for (const c of ingCons) {
      if (c.date < fromDate && (!anchorDate || c.date >= anchorDate)) {
        openingDelta -= Number(c.qty) || 0
        openingActualAmountDelta -= Number(c.amount) || 0
      }
    }
    for (const iss of ingIssues) {
      if (iss.date < fromDate && (!anchorDate || iss.date >= anchorDate)) {
        openingDelta -= Number(iss.qty) || 0
        openingActualAmountDelta -= Number(iss.amount) || 0
      }
    }

    const openingQty = roundQty(anchorOpeningQty + openingDelta)

    // 2. Period activity inside [fromDate, toDate]
    let purchaseQty = 0
    let purchaseBillAmount = 0
    let periodPurchAmtForRate = 0
    let periodPurchQtyForRate = 0

    for (const p of ingPurch) {
      if (p.date >= fromDate && p.date <= toDate) {
        const q = Number(p.qty) || 0
        const amt = Number(p.amount) || 0
        purchaseQty += q
        purchaseBillAmount += amt
        if (q > 0 && amt > 0) {
          periodPurchAmtForRate += amt
          periodPurchQtyForRate += q
        }
      }
    }

    let consumptionQty = 0
    let consumptionEntryAmount = 0
    for (const c of ingCons) {
      if (c.date >= fromDate && c.date <= toDate) {
        consumptionQty += Number(c.qty) || 0
        consumptionEntryAmount += Number(c.amount) || 0
      }
    }

    let issueQty = 0
    let issueEntryAmount = 0
    for (const iss of ingIssues) {
      if (iss.date >= fromDate && iss.date <= toDate) {
        issueQty += Number(iss.qty) || 0
        issueEntryAmount += Number(iss.amount) || 0
      }
    }

    purchaseQty = roundQty(purchaseQty)
    consumptionQty = roundQty(consumptionQty)
    issueQty = roundQty(issueQty)

    const closingQty = roundQty(openingQty + purchaseQty - consumptionQty - issueQty)

    const avgPurchaseRate =
      periodPurchQtyForRate > 0 ? roundAmt(periodPurchAmtForRate / periodPurchQtyForRate) : 0
    const rate = getEffectiveRateForStock(ing, toDate, {
      snapshotRate: anchorRate,
      avgPurchaseRate,
    })

    const openingAmount = roundAmt(
      valuationMode === "actual_purchase" && hasOpeningSnapshot && anchorDate === fromDate && ingSnaps.find((s) => s.effectiveDate === fromDate)?.openingAmount
        ? ingSnaps.find((s) => s.effectiveDate === fromDate)!.openingAmount
        : openingQty * rate + (valuationMode === "actual_purchase" && anchorDate !== fromDate ? openingActualAmountDelta : 0)
    )
    const purchaseAmount = roundAmt(
      valuationMode === "actual_purchase" && purchaseBillAmount > 0 ? purchaseBillAmount : purchaseQty * rate
    )
    const consumptionAmount = roundAmt(
      valuationMode === "actual_purchase" && consumptionEntryAmount > 0 ? consumptionEntryAmount : consumptionQty * rate
    )
    const issueAmount = roundAmt(
      valuationMode === "actual_purchase" && issueEntryAmount > 0 ? issueEntryAmount : issueQty * rate
    )
    const closingAmount = roundAmt(openingAmount + purchaseAmount - consumptionAmount - issueAmount)

    const hasActivity = purchaseQty > 0 || consumptionQty > 0 || issueQty > 0
    const isNegative = closingQty < -0.0001

    if (hasActivity || Math.abs(openingQty) > 0.0001) activeItems++
    if (isNegative) negativeItems++

    totalOpeningAmount += openingAmount
    totalPurchaseAmount += purchaseAmount
    totalConsumptionAmount += consumptionAmount
    totalIssueAmount += issueAmount
    totalClosingAmount += closingAmount

    rows.push({
      ingredientId: ing.id,
      ingredientName: ing.name,
      categoryName,
      isFreshProduce,
      supplierName,
      unit,
      rate,
      oldSqlAliases: getSqlList(ing.id),
      storeAliases: getStoreList(ing.id),
      openingQty,
      purchaseQty,
      consumptionQty,
      issueQty,
      totalConsumptionQty: roundQty(consumptionQty + issueQty),
      closingQty,
      openingAmount,
      purchaseAmount,
      consumptionAmount,
      issueAmount,
      totalConsumptionAmount: roundAmt(consumptionAmount + issueAmount),
      closingAmount,
      hasOpeningSnapshot,
      hasActivity,
      isNegative,
    })
  }

  rows.sort((a, b) => a.ingredientName.localeCompare(b.ingredientName))

  return {
    rows,
    totals: {
      totalItems: rows.length,
      activeItems,
      negativeItems,
      totalOpeningAmount: roundAmt(totalOpeningAmount),
      totalPurchaseAmount: roundAmt(totalPurchaseAmount),
      totalConsumptionAmount: roundAmt(totalConsumptionAmount),
      totalIssueAmount: roundAmt(totalIssueAmount),
      totalOutAmount: roundAmt(totalConsumptionAmount + totalIssueAmount),
      totalClosingAmount: roundAmt(totalClosingAmount),
    },
  }
}

/**
 * Future Auto-Consumption Hook:
 * Explodes dispatched dishes from `dailyDispatch` through Recipe Master BOM into canonical ERP raw-ingredient quantities.
 */
export function computeDispatchConsumptionPreview(params: {
  companiesDispatch: Array<{
    companyName?: string
    items?: Array<{
      menuItemId?: string
      recipeId?: string
      name: string
      quantity: number
    }>
  }>
  recipes: any[]
  ingredients: Ingredient[]
  targetDate: string
  storeAliasesByMaster?: Map<string, string[]> | Record<string, string[]>
  sqlAliasesByMaster?: Map<string, string[]> | Record<string, string[]>
}): DispatchPreviewRow[] {
  const { companiesDispatch, recipes, ingredients, targetDate, storeAliasesByMaster, sqlAliasesByMaster } = params
  const resolver = buildThreeWayResolver(ingredients, storeAliasesByMaster, sqlAliasesByMaster)

  const recipeMap = new Map<string, any>()
  for (const r of recipes) {
    if (r.id) recipeMap.set(r.id, r)
    if (r.menuItemId) recipeMap.set(r.menuItemId, r)
    const nm = (r.name || r.recipeName || "").trim().toUpperCase()
    if (nm) recipeMap.set(nm, r)
  }

  const agg = new Map<
    string,
    {
      ingredientId: string
      ingredientName: string
      unit: string
      qty: number
      rate: number
      dishes: Set<string>
    }
  >()

  for (const comp of companiesDispatch || []) {
    for (const item of comp.items || []) {
      const dispatchQty = Number(item.quantity) || 0
      if (dispatchQty <= 0) continue

      const linkedRecipe =
        (item.recipeId ? recipeMap.get(item.recipeId) : null) ||
        (item.menuItemId ? recipeMap.get(item.menuItemId) : null) ||
        recipeMap.get((item.name || "").trim().toUpperCase())

      if (!linkedRecipe || !Array.isArray(linkedRecipe.ingredients) || linkedRecipe.ingredients.length === 0) {
        continue
      }

      // Same raw-weight batch scaling used by app/admin/dispatch/page.tsx
      let totalRawWeightKg = 0
      for (const rIng of linkedRecipe.ingredients) {
        const u = (rIng.unit || "").toLowerCase().trim()
        const q = Number(rIng.quantity) || 0
        if (u === "kg" || u === "kgs") totalRawWeightKg += q
        else if (u === "g" || u === "gm" || u === "gms" || u === "grams") totalRawWeightKg += q / 1000
        else if (u === "ltr" || u === "l") totalRawWeightKg += q
        else if (u === "ml") totalRawWeightKg += q / 1000
      }

      const scale = totalRawWeightKg > 0.01 ? dispatchQty / totalRawWeightKg : dispatchQty

      for (const rIng of linkedRecipe.ingredients) {
        const rawQty = (Number(rIng.quantity) || 0) * scale
        if (rawQty <= 0) continue

        let matched: Ingredient | null = null
        if (rIng.ingredientId && resolver.ingredientsById.has(rIng.ingredientId)) {
          matched = resolver.ingredientsById.get(rIng.ingredientId) || null
        }
        if (!matched) {
          const candidateName = rIng.ingredientName || rIng.oldItemName || rIng.templateName || ""
          matched = resolveThreeWayIngredient(candidateName, resolver).ingredient
        }
        if (!matched) continue

        const targetUnit = getCanonicalIngredientUnit(matched)
        const { qty: convertedQty } = convertStockUnitQty(rawQty, rIng.unit || "Kg", targetUnit, matched)
        const rate = getEffectiveIngredientPrice(matched, targetDate).price

        const cur = agg.get(matched.id)
        if (cur) {
          cur.qty += convertedQty
          cur.dishes.add(item.name)
        } else {
          agg.set(matched.id, {
            ingredientId: matched.id,
            ingredientName: matched.name,
            unit: targetUnit,
            qty: convertedQty,
            rate,
            dishes: new Set([item.name]),
          })
        }
      }
    }
  }

  return Array.from(agg.values())
    .map((entry) => {
      const q = roundQty(entry.qty)
      return {
        ingredientId: entry.ingredientId,
        ingredientName: entry.ingredientName,
        unit: entry.unit,
        qty: q,
        rate: entry.rate,
        amount: roundAmt(q * entry.rate),
        usedInDishes: Array.from(entry.dishes),
      }
    })
    .sort((a, b) => b.amount - a.amount)
}

/**
 * Resolves a stock issue entry to its canonical StockIssueDepartment record by id, name, or alias.
 */
export function resolveIssueDepartment(
  issue: Partial<StockIssueEntry>,
  departments: StockIssueDepartment[]
): StockIssueDepartment | null {
  if (!departments || departments.length === 0) return null
  if (issue.departmentId) {
    const byId = departments.find((d) => d.id === issue.departmentId)
    if (byId) return byId
  }
  if (issue.buildingId) {
    const byBldg = departments.find((d) => d.buildingId && d.buildingId === issue.buildingId)
    if (byBldg) return byBldg
  }
  if (issue.companyId && !issue.buildingId) {
    const byComp = departments.find((d) => d.companyId && d.companyId === issue.companyId)
    if (byComp) return byComp
  }
  const key = compactKey(issue.issuedTo || issue.departmentName || "")
  if (!key) return null
  for (const dept of departments) {
    if (compactKey(dept.name) === key || compactKey(dept.code) === key) {
      return dept
    }
    if (Array.isArray(dept.aliases) && dept.aliases.some((a) => compactKey(a) === key)) {
      return dept
    }
  }
  return null
}

/**
 * Computes the canonical bucket ID for an issue across the 3 destination collections:
 * 1) Meal Services (`services` + `subServices`) -> `svc__<serviceId>`
 * 2) Client Companies & Buildings (`companies` + `buildings`) -> `site__<companyId>__<buildingId>`
 * 3) InHouse Vendor Departments (`stock_issue_departments`) -> `<departmentId>`
 */
export function getIssueBucketKey(
  issue: Partial<StockIssueEntry>,
  departments: StockIssueDepartment[]
): string {
  if (issue.serviceId || issue.targetType === "meal_service") {
    return `svc__${issue.serviceId || compactKey(issue.serviceName || issue.issuedTo || "service")}`
  }
  if (issue.companyId || issue.targetType === "client_site") {
    return `site__${issue.companyId || "comp"}__${issue.buildingId || "all"}`
  }
  const resolved = resolveIssueDepartment(issue, departments)
  if (resolved) return resolved.id
  return `uncataloged__${compactKey(issue.issuedTo || "other") || "other"}`
}

/**
 * Computes aggregated issue totals across Services (`services`), Vendor Departments (`stock_issue_departments`),
 * and Client Company & Building sites (`companies` + `buildings`).
 */
export function computeDepartmentIssueSummary(params: {
  issues: StockIssueEntry[]
  departments: StockIssueDepartment[]
  services?: Array<{ id: string; name: string }>
  fromDate?: string
  toDate?: string
}): DepartmentIssueSummaryRow[] {
  const { issues, departments, services = [], fromDate, toDate } = params
  const filtered = issues.filter((iss) => {
    if (fromDate && iss.date < fromDate) return false
    if (toDate && iss.date > toDate) return false
    return true
  })

  type Bucket = {
    row: DepartmentIssueSummaryRow
    items: Set<string>
    sortOrder: number
  }
  const buckets = new Map<string, Bucket>()

  for (const svc of services) {
    const key = `svc__${svc.id}`
    buckets.set(key, {
      row: {
        departmentId: key,
        departmentName: svc.name,
        targetPillar: "meal_service",
        code: "SERVICE",
        type: "kitchen_section",
        defaultIssueCategory: "Ad-hoc Kitchen",
        serviceId: svc.id,
        serviceName: svc.name,
        color: "amber",
        slipCount: 0,
        uniqueItemCount: 0,
        totalQty: 0,
        totalAmount: 0,
        sharePct: 0,
        erpMatchedCount: 0,
        inhouseCount: 0,
        lastDate: "",
        isCataloged: true,
      },
      items: new Set<string>(),
      sortOrder: 100,
    })
  }

  for (const dept of departments) {
    if (!dept.isActive) continue
    buckets.set(dept.id, {
      row: {
        departmentId: dept.id,
        departmentName: dept.name,
        targetPillar: dept.targetType || (dept.companyId ? "client_site" : "vendor_department"),
        code: dept.code,
        type: dept.type,
        defaultIssueCategory: dept.defaultIssueCategory,
        companyId: dept.companyId,
        companyName: dept.companyName,
        buildingId: dept.buildingId,
        buildingName: dept.buildingName,
        color: dept.color || "slate",
        slipCount: 0,
        uniqueItemCount: 0,
        totalQty: 0,
        totalAmount: 0,
        sharePct: 0,
        erpMatchedCount: 0,
        inhouseCount: 0,
        lastDate: "",
        isCataloged: true,
      },
      items: new Set<string>(),
      sortOrder: 500 + (dept.sortOrder ?? 99),
    })
  }

  let grandTotalAmount = 0
  for (const iss of filtered) {
    const bucketKey = getIssueBucketKey(iss, departments)

    let bucket = buckets.get(bucketKey)
    if (!bucket) {
      const isMeal = Boolean(iss.serviceId || iss.targetType === "meal_service")
      const isSite = Boolean(iss.companyId || iss.targetType === "client_site")
      const targetPillar: StockIssueTargetType = isMeal
        ? "meal_service"
        : isSite
          ? "client_site"
          : "vendor_department"

      const label = isMeal
        ? iss.serviceName || iss.issuedTo || "Meal Service"
        : isSite
          ? iss.companyName && iss.buildingName
            ? `${iss.companyName} · ${iss.buildingName}`
            : iss.companyName || iss.issuedTo || "Client Site"
          : (iss.issuedTo || "Other").trim() || "Other"

      bucket = {
        row: {
          departmentId: bucketKey,
          departmentName: label,
          targetPillar,
          code: isMeal ? "SERVICE" : isSite ? "SITE" : "CUSTOM",
          type: isSite ? "client_company" : isMeal ? "kitchen_section" : "internal_dept",
          defaultIssueCategory: iss.issueCategory || (isSite ? "Transfer Out" : "Other"),
          serviceId: iss.serviceId,
          serviceName: iss.serviceName,
          companyId: iss.companyId,
          companyName: iss.companyName,
          buildingId: iss.buildingId,
          buildingName: iss.buildingName,
          color: "slate",
          slipCount: 0,
          uniqueItemCount: 0,
          totalQty: 0,
          totalAmount: 0,
          sharePct: 0,
          erpMatchedCount: 0,
          inhouseCount: 0,
          lastDate: "",
          isCataloged: isMeal || isSite,
        },
        items: new Set<string>(),
        sortOrder: 9999,
      }
      buckets.set(bucketKey, bucket)
    }

    const amt = Number(iss.amount) || 0
    const qty = Number(iss.qty) || 0
    grandTotalAmount += amt

    bucket.row.slipCount += 1
    bucket.row.totalQty = roundQty(bucket.row.totalQty + qty)
    bucket.row.totalAmount = roundAmt(bucket.row.totalAmount + amt)
    bucket.items.add(iss.ingredientId || iss.ingredientName)
    if (String(iss.ingredientId || "").startsWith("inhouse__")) {
      bucket.row.inhouseCount += 1
    } else {
      bucket.row.erpMatchedCount += 1
    }
    if (!bucket.row.lastDate || iss.date > bucket.row.lastDate) {
      bucket.row.lastDate = iss.date
    }
  }

  const out: DepartmentIssueSummaryRow[] = []
  for (const b of buckets.values()) {
    b.row.uniqueItemCount = b.items.size
    b.row.sharePct =
      grandTotalAmount > 0 ? Math.round((b.row.totalAmount / grandTotalAmount) * 1000) / 10 : 0
    out.push(b.row)
  }

  out.sort((a, b) => {
    if (b.totalAmount !== a.totalAmount) return b.totalAmount - a.totalAmount
    const sa = buckets.get(a.departmentId)?.sortOrder ?? 999
    const sb = buckets.get(b.departmentId)?.sortOrder ?? 999
    return sa - sb
  })
  return out
}

/**
 * Aggregates full Opening / Purchase / Consumption / Issue / Closing amounts by ERP Category.
 */
export function computeCategoryLedgerSummary(rows: StockLedgerRow[]): CategoryLedgerSummaryRow[] {
  const map = new Map<string, CategoryLedgerSummaryRow>()
  let totalClosingAbs = 0

  for (const r of rows) {
    const key = r.categoryName || "General / Uncategorized"
    let cur = map.get(key)
    if (!cur) {
      cur = {
        categoryName: key,
        isFreshProduce: r.isFreshProduce,
        totalSkus: 0,
        activeSkus: 0,
        negativeSkus: 0,
        openingAmount: 0,
        purchaseAmount: 0,
        consumptionAmount: 0,
        issueAmount: 0,
        closingAmount: 0,
        closingSharePct: 0,
      }
      map.set(key, cur)
    }

    cur.totalSkus += 1
    if (r.hasActivity || Math.abs(r.openingQty) > 0.0001 || Math.abs(r.closingQty) > 0.0001) {
      cur.activeSkus += 1
    }
    if (r.isNegative) cur.negativeSkus += 1
    if (r.isFreshProduce) cur.isFreshProduce = true

    cur.openingAmount = roundAmt(cur.openingAmount + r.openingAmount)
    cur.purchaseAmount = roundAmt(cur.purchaseAmount + r.purchaseAmount)
    cur.consumptionAmount = roundAmt(cur.consumptionAmount + r.consumptionAmount)
    cur.issueAmount = roundAmt(cur.issueAmount + r.issueAmount)
    cur.closingAmount = roundAmt(cur.closingAmount + r.closingAmount)
  }

  for (const row of map.values()) {
    if (row.closingAmount > 0) totalClosingAbs += row.closingAmount
  }

  const list = Array.from(map.values()).map((row) => ({
    ...row,
    closingSharePct:
      totalClosingAbs > 0 && row.closingAmount > 0
        ? Math.round((row.closingAmount / totalClosingAbs) * 1000) / 10
        : 0,
  }))

  list.sort((a, b) => {
    const activityA = a.purchaseAmount + a.consumptionAmount + a.issueAmount + Math.abs(a.closingAmount)
    const activityB = b.purchaseAmount + b.consumptionAmount + b.issueAmount + Math.abs(b.closingAmount)
    return activityB - activityA
  })
  return list
}
