/**
 * Item trail: how one item's closing stock is built, day by day and source by source.
 * Uses the same rule as computeStockLedger: start from the latest opening entry on or before
 * the period start, add purchases, take away consumptions and issues. The trail's closing
 * therefore always equals the closing shown in the ledger for the same period.
 */
import type {
  StockConsumptionEntry,
  StockIssueEntry,
  StockOpeningSnapshot,
  StockPurchaseEntry,
} from "./stock-management"

export type TrailGroup =
  | "opening"
  | "purchase"
  | "kitchen_meals"
  | "department"
  | "personal"
  | "client"
  | "wastage"
  | "consumption"
  | "other"

export const TRAIL_GROUP_LABELS: Record<TrailGroup, string> = {
  opening: "Opening",
  purchase: "Purchases",
  kitchen_meals: "Kitchen meals",
  department: "Departments",
  personal: "Personal / staff",
  client: "Sister concerns & companies",
  wastage: "Wastage",
  consumption: "Consumption",
  other: "Other issues",
}

export interface TrailEntry {
  kind: "opening" | "purchase" | "consumption" | "issue"
  id: string
  date: string
  /** Signed: purchases add, issues and consumptions take away. Opening is the starting quantity. */
  qty: number
  amount: number
  unit: string
  group: TrailGroup
  /** Who or where: supplier, meal, department, company, person. */
  label: string
  detail: string
  entry: StockOpeningSnapshot | StockPurchaseEntry | StockConsumptionEntry | StockIssueEntry
}

export interface TrailDay {
  date: string
  entries: TrailEntry[]
  inQty: number
  outQty: number
  /** Stock left at the end of the day. */
  closingQty: number
  /** Before the period start: these days build the period's opening. */
  beforePeriod: boolean
}

export interface TrailSourceTotal {
  group: TrailGroup
  label: string
  qty: number
  amount: number
  count: number
}

export interface ItemTrail {
  ingredientId: string
  unit: string
  fromDate: string
  toDate: string
  anchor: StockOpeningSnapshot | null
  days: TrailDay[]
  periodOpeningQty: number
  closingQty: number
  /** Period totals by source, biggest first. */
  sources: TrailSourceTotal[]
  /** Opening entries after the anchor and up to the end date: entered, but not used for this period. */
  unusedOpenings: StockOpeningSnapshot[]
}

const round = (n: number) => Math.round(n * 1000) / 1000

export function classifyIssue(iss: StockIssueEntry): { group: TrailGroup; label: string } {
  const category = String(iss.issueCategory || "")
  if (category === "Wastage / Spoilage") return { group: "wastage", label: iss.departmentName || iss.issuedTo || "Wastage" }
  if (iss.targetType === "meal_service") {
    const meal = iss.serviceName || iss.issuedTo || "Meal"
    return { group: "kitchen_meals", label: iss.subServiceName ? `${meal} · ${iss.subServiceName}` : meal }
  }
  if (iss.targetType === "client_site") {
    const company = iss.companyName || iss.issuedTo || "Company"
    return { group: "client", label: category && category !== "Transfer Out" ? `${company} (${category})` : company }
  }
  if (iss.targetType === "vendor_department") {
    const name = iss.departmentName || iss.issuedTo || "Department"
    if (category === "Staff / Internal") return { group: "personal", label: name }
    return { group: "department", label: name }
  }
  return { group: "other", label: iss.issuedTo || category || "Issue" }
}

export interface BuildItemTrailInput {
  ingredientId: string
  fromDate: string
  toDate: string
  snapshots: StockOpeningSnapshot[]
  purchases: StockPurchaseEntry[]
  consumptions: StockConsumptionEntry[]
  issues: StockIssueEntry[]
}

export function buildItemTrail(input: BuildItemTrailInput): ItemTrail {
  const { ingredientId, fromDate, toDate } = input
  const snaps = input.snapshots
    .filter((s) => s.ingredientId === ingredientId && s.effectiveDate)
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))

  let anchor: StockOpeningSnapshot | null = null
  for (const s of snaps) if (s.effectiveDate <= fromDate) anchor = s
  const anchorDate = anchor?.effectiveDate || ""
  const inRange = (date: string) => Boolean(date) && date <= toDate && (!anchorDate || date >= anchorDate)

  const entries: TrailEntry[] = []
  for (const p of input.purchases) {
    if (p.ingredientId !== ingredientId || !inRange(p.date)) continue
    entries.push({
      kind: "purchase",
      id: p.id,
      date: p.date,
      qty: Number(p.qty) || 0,
      amount: Number(p.amount) || 0,
      unit: p.unit,
      group: "purchase",
      label: p.supplierName || "Purchase",
      detail: [p.invoiceNo ? `Bill ${p.invoiceNo}` : "", p.notes || ""].filter(Boolean).join(" · "),
      entry: p,
    })
  }
  for (const c of input.consumptions) {
    if (c.ingredientId !== ingredientId || !inRange(c.date)) continue
    entries.push({
      kind: "consumption",
      id: c.id,
      date: c.date,
      qty: -(Number(c.qty) || 0),
      amount: Number(c.amount) || 0,
      unit: c.unit,
      group: "consumption",
      label: c.source || "Consumption",
      detail: c.notes || "",
      entry: c,
    })
  }
  for (const iss of input.issues) {
    if (iss.ingredientId !== ingredientId || !inRange(iss.date)) continue
    const { group, label } = classifyIssue(iss)
    entries.push({
      kind: "issue",
      id: iss.id,
      date: iss.date,
      qty: -(Number(iss.qty) || 0),
      amount: Number(iss.amount) || 0,
      unit: iss.unit,
      group,
      label,
      detail: [iss.reason || "", iss.slipNo ? `Slip ${iss.slipNo}` : ""].filter(Boolean).join(" · "),
      entry: iss,
    })
  }

  const order: Record<TrailEntry["kind"], number> = { opening: 0, purchase: 1, consumption: 2, issue: 3 }
  entries.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind] || a.label.localeCompare(b.label))

  const byDate = new Map<string, TrailEntry[]>()
  for (const e of entries) {
    const list = byDate.get(e.date) || []
    list.push(e)
    byDate.set(e.date, list)
  }

  let balance = anchor ? Number(anchor.openingQty) || 0 : 0
  let periodOpeningQty = balance
  let openingTaken = false
  const days: TrailDay[] = []
  const dates = [...byDate.keys()].sort()
  for (const date of dates) {
    if (!openingTaken && date >= fromDate) {
      periodOpeningQty = balance
      openingTaken = true
    }
    const list = byDate.get(date)!
    const inQty = list.filter((e) => e.qty > 0).reduce((s, e) => s + e.qty, 0)
    const outQty = list.filter((e) => e.qty < 0).reduce((s, e) => s - e.qty, 0)
    balance += inQty - outQty
    days.push({
      date,
      entries: list,
      inQty: round(inQty),
      outQty: round(outQty),
      closingQty: round(balance),
      beforePeriod: date < fromDate,
    })
  }
  if (!openingTaken) periodOpeningQty = balance

  const totals = new Map<string, TrailSourceTotal>()
  for (const e of entries) {
    if (e.date < fromDate) continue
    const key = `${e.group}|${e.label}`
    const t = totals.get(key) || { group: e.group, label: e.label, qty: 0, amount: 0, count: 0 }
    t.qty += Math.abs(e.qty)
    t.amount += e.amount
    t.count += 1
    totals.set(key, t)
  }
  const sources = [...totals.values()]
    .map((t) => ({ ...t, qty: round(t.qty), amount: Math.round(t.amount * 100) / 100 }))
    .sort((a, b) => (a.group === "purchase" ? -1 : 0) - (b.group === "purchase" ? -1 : 0) || b.qty - a.qty)

  return {
    ingredientId,
    unit: anchor?.unit || entries[0]?.unit || "",
    fromDate,
    toDate,
    anchor,
    days,
    periodOpeningQty: round(periodOpeningQty),
    closingQty: round(balance),
    sources,
    unusedOpenings: snaps.filter((s) => s.effectiveDate > fromDate && s.effectiveDate <= toDate),
  }
}
