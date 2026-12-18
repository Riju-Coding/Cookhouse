"use client"

import React, { useMemo, useState } from "react"
import { ChevronDown, ChevronRight, Pencil, Plus, Trash2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { buildItemTrail, TRAIL_GROUP_LABELS, type TrailEntry, type TrailGroup } from "@/lib/stock-trail"
import type {
  StockConsumptionEntry,
  StockIssueEntry,
  StockOpeningSnapshot,
  StockPurchaseEntry,
} from "@/lib/stock-management"
import { StockEntryEditRow, type StockEditMode } from "@/components/admin/stock-entry-editor"
import { DESTINATION_LABELS, type IssueDestination } from "@/components/admin/stock-entry-form"

export type DrilldownSection = "opening" | "purchase" | "issued"

const qtyFmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 3 })
const inrFmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fq = (n: number) => qtyFmt.format(n || 0)
const fi = (n: number) => inrFmt.format(n || 0)

/** Colours per issue source: same palette as the item trail. */
const GROUP_COLOR: Record<TrailGroup, { bar: string; text: string; bg: string }> = {
  opening: { bar: "bg-slate-400", text: "text-slate-700", bg: "bg-slate-50" },
  purchase: { bar: "bg-emerald-500", text: "text-emerald-800", bg: "bg-emerald-50" },
  kitchen_meals: { bar: "bg-amber-500", text: "text-amber-800", bg: "bg-amber-50" },
  department: { bar: "bg-sky-500", text: "text-sky-800", bg: "bg-sky-50" },
  personal: { bar: "bg-fuchsia-500", text: "text-fuchsia-800", bg: "bg-fuchsia-50" },
  client: { bar: "bg-violet-500", text: "text-violet-800", bg: "bg-violet-50" },
  wastage: { bar: "bg-rose-500", text: "text-rose-800", bg: "bg-rose-50" },
  consumption: { bar: "bg-orange-500", text: "text-orange-800", bg: "bg-orange-50" },
  other: { bar: "bg-slate-400", text: "text-slate-700", bg: "bg-slate-50" },
}

const ISSUE_GROUP_ORDER: TrailGroup[] = ["kitchen_meals", "department", "personal", "client", "wastage", "consumption", "other"]

export interface DrilldownPermissions {
  createPurchase: boolean
  createIssue: boolean
  editOpening: boolean
  editPurchase: boolean
  deletePurchase: boolean
  editIssue: boolean
  deleteIssue: boolean
}

interface Props {
  colSpan: number
  section: DrilldownSection
  onSectionChange: (s: DrilldownSection) => void
  onClose: () => void
  ingredientId: string
  ingredientName: string
  unit: string
  fromDate: string
  toDate: string
  snapshots: StockOpeningSnapshot[]
  purchases: StockPurchaseEntry[]
  consumptions: StockConsumptionEntry[]
  issues: StockIssueEntry[]
  can: DrilldownPermissions
  isApprover: boolean
  onChanged: () => Promise<void> | void
  /** Open the full day-by-day trail. */
  onOpenTrail: () => void
}

/**
 * Drill-down shown under a closing-stock row: where the opening, purchases and issues of the
 * period come from, grouped by source, with inline edit and delete on every entry.
 */
export function StockLedgerDrilldownRow(props: Props) {
  const { colSpan, section, ingredientName, unit, fromDate, toDate, can } = props
  const trail = useMemo(
    () =>
      buildItemTrail({
        ingredientId: props.ingredientId,
        fromDate,
        toDate,
        snapshots: props.snapshots,
        purchases: props.purchases,
        consumptions: props.consumptions,
        issues: props.issues,
      }),
    [props.ingredientId, fromDate, toDate, props.snapshots, props.purchases, props.consumptions, props.issues]
  )
  const [editing, setEditing] = useState<{ key: string; mode: StockEditMode } | null>(null)
  const [collapsed, setCollapsed] = useState<Set<TrailGroup>>(new Set())
  const [adding, setAdding] = useState<{ kind: "purchase" | "issue"; destination?: IssueDestination } | null>(null)
  const istToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
  const addDate = toDate > istToday ? istToday : toDate

  const periodEntries = trail.days.filter((d) => !d.beforePeriod).flatMap((d) => d.entries)
  const purchases = periodEntries.filter((e) => e.kind === "purchase")
  const outgoing = periodEntries.filter((e) => e.qty < 0)
  const issuedTotal = outgoing.reduce((s, e) => s - e.qty, 0)
  const issuedAmount = outgoing.reduce((s, e) => s + e.amount, 0)
  const purchasedTotal = purchases.reduce((s, e) => s + e.qty, 0)
  const purchasedAmount = purchases.reduce((s, e) => s + e.amount, 0)
  const beforeDays = trail.days.filter((d) => d.beforePeriod)
  const beforeIn = beforeDays.reduce((s, d) => s + d.inQty, 0)
  const beforeOut = beforeDays.reduce((s, d) => s + d.outQty, 0)

  const groups = ISSUE_GROUP_ORDER.map((g) => {
    const list = outgoing.filter((e) => e.group === g)
    const qty = list.reduce((s, e) => s - e.qty, 0)
    return { group: g, list, qty, amount: list.reduce((s, e) => s + e.amount, 0) }
  }).filter((g) => g.list.length > 0)

  const canEdit = (e: TrailEntry) =>
    e.kind === "opening" ? can.editOpening : e.kind === "purchase" ? can.editPurchase : can.editIssue
  const canDelete = (e: TrailEntry) =>
    e.kind === "opening" ? can.editOpening : e.kind === "purchase" ? can.deletePurchase : can.deleteIssue

  const done = async () => {
    setEditing(null)
    setAdding(null)
    await props.onChanged()
  }

  const addButton = (label: string, next: { kind: "purchase" | "issue"; destination?: IssueDestination }) => (
    <Button
      key={label}
      variant="outline"
      size="sm"
      className="h-7 text-xs bg-white"
      onClick={() => {
        setEditing(null)
        setAdding(next)
      }}
    >
      <Plus className="h-3 w-3 mr-1" />
      {label}
    </Button>
  )

  const addBar =
    section === "purchase" && can.createPurchase ? (
      <div className="flex flex-wrap items-center gap-1.5 mb-2">{addButton("Add purchase", { kind: "purchase" })}</div>
    ) : section === "issued" && can.createIssue ? (
      <div className="flex flex-wrap items-center gap-1.5 mb-2">
        <span className="text-[11px] text-slate-500 mr-1">Add issue to:</span>
        {(Object.keys(DESTINATION_LABELS) as IssueDestination[]).map((d) =>
          addButton(DESTINATION_LABELS[d], { kind: "issue", destination: d })
        )}
      </div>
    ) : null

  const entryRows = (e: TrailEntry, showLabel: boolean) => {
    const key = `${e.kind}:${e.id}`
    const raw = e.entry as any
    return (
      <React.Fragment key={key}>
        <TableRow className={editing?.key === key ? "bg-indigo-50/60" : ""}>
          <TableCell className="text-xs tabular-nums pl-8 whitespace-nowrap">{e.date}</TableCell>
          <TableCell className="text-xs">{showLabel ? e.label : ""}</TableCell>
          <TableCell className={`text-xs text-right tabular-nums font-semibold ${e.qty >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
            {e.kind === "opening" ? "" : e.qty >= 0 ? "+" : "−"}
            {fq(Math.abs(e.qty))}
          </TableCell>
          <TableCell className="text-xs text-right tabular-nums">₹{fi(Number(raw.rate) || 0)}</TableCell>
          <TableCell className="text-xs text-right tabular-nums">₹{fi(e.amount)}</TableCell>
          <TableCell className="text-[11px] text-slate-500 max-w-[260px] truncate" title={e.detail}>
            {e.detail || "—"}
          </TableCell>
          <TableCell className="text-right whitespace-nowrap">
            {canEdit(e) && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                title="Edit"
                onClick={() => {
                  setAdding(null)
                  setEditing({ key, mode: "edit" })
                }}
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            )}
            {canDelete(e) && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-rose-600"
                title="Delete"
                onClick={() => {
                  setAdding(null)
                  setEditing({ key, mode: "delete" })
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </TableCell>
        </TableRow>
        {editing?.key === key && (
          <StockEntryEditRow
            colSpan={7}
            target={{ mode: editing.mode, kind: e.kind, entry: e.entry as Record<string, any> }}
            onCancel={() => setEditing(null)}
            onDone={done}
          />
        )}
      </React.Fragment>
    )
  }

  const segment = (key: DrilldownSection, label: string, value: string) => (
    <button
      type="button"
      onClick={() => {
        setEditing(null)
        setAdding(null)
        props.onSectionChange(key)
      }}
      className={`px-3 py-1.5 text-xs rounded-md border transition-colors ${
        section === key ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 hover:bg-slate-100"
      }`}
    >
      {label} <span className="font-semibold tabular-nums">{value}</span>
    </button>
  )

  const anchorEntry: TrailEntry | null = trail.anchor
    ? {
        kind: "opening",
        id: trail.anchor.id,
        date: trail.anchor.effectiveDate,
        qty: Number(trail.anchor.openingQty) || 0,
        amount: Number(trail.anchor.openingAmount) || 0,
        unit: trail.anchor.unit,
        group: "opening",
        label: "Opening count",
        detail: trail.anchor.notes || trail.anchor.source || "",
        entry: trail.anchor,
      }
    : null

  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className="bg-slate-50 p-3 border-l-4 border-indigo-500">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <span className="text-sm font-semibold text-slate-900 mr-1">{ingredientName}</span>
          <span className="text-[11px] text-slate-500 mr-2">
            {fromDate} to {toDate} · {unit}
          </span>
          {segment("opening", "Opening", fq(trail.periodOpeningQty))}
          {segment("purchase", "Purchased +", fq(purchasedTotal))}
          {segment("issued", "Issued −", fq(issuedTotal))}
          <span className="text-xs text-slate-600 px-2">
            = Closing <span className="font-bold text-slate-900 tabular-nums">{fq(trail.closingQty)}</span>
          </span>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={props.onOpenTrail}>
              Day-by-day trail
            </Button>
            <Button variant="ghost" size="icon" className="h-7 w-7" title="Close" onClick={props.onClose}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {section === "issued" && groups.length > 0 && (
          <div className="mb-3">
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
              {groups.map((g) => (
                <div
                  key={g.group}
                  className={GROUP_COLOR[g.group].bar}
                  style={{ width: `${issuedTotal > 0 ? (g.qty / issuedTotal) * 100 : 0}%` }}
                  title={`${TRAIL_GROUP_LABELS[g.group]}: ${fq(g.qty)}`}
                />
              ))}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
              {groups.map((g) => (
                <span key={g.group} className="inline-flex items-center gap-1.5 text-[11px] text-slate-700">
                  <span className={`h-2 w-2 rounded-full ${GROUP_COLOR[g.group].bar}`} />
                  {TRAIL_GROUP_LABELS[g.group]} {fq(g.qty)} ({issuedTotal > 0 ? Math.round((g.qty / issuedTotal) * 100) : 0}%)
                </span>
              ))}
            </div>
          </div>
        )}

        {addBar}
        <div className="rounded-md border bg-white overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow className="bg-slate-100 hover:bg-slate-100">
                <TableHead className="text-[11px] h-8 pl-8 w-[110px]">Date</TableHead>
                <TableHead className="text-[11px] h-8">
                  {section === "purchase" ? "Supplier" : section === "opening" ? "Entry" : "Issued to"}
                </TableHead>
                <TableHead className="text-[11px] h-8 text-right w-[100px]">Qty</TableHead>
                <TableHead className="text-[11px] h-8 text-right w-[100px]">Rate</TableHead>
                <TableHead className="text-[11px] h-8 text-right w-[110px]">Amount</TableHead>
                <TableHead className="text-[11px] h-8">Slip / bill / note</TableHead>
                <TableHead className="text-[11px] h-8 w-[80px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {adding && (
                <StockEntryEditRow
                  colSpan={7}
                  target={{ mode: "add", kind: adding.kind, ingredientId: props.ingredientId, date: addDate, destination: adding.destination }}
                  onCancel={() => setAdding(null)}
                  onDone={done}
                />
              )}
              {section === "opening" && (
                <>
                  {anchorEntry ? (
                    entryRows(anchorEntry, true)
                  ) : (
                    <TableRow>
                      <TableCell colSpan={7} className="text-xs text-slate-500 py-4 pl-8">
                        No opening count on or before {fromDate}: the opening is built from entries only.
                      </TableCell>
                    </TableRow>
                  )}
                  {beforeDays.length > 0 && (
                    <TableRow>
                      <TableCell colSpan={7} className="text-xs text-slate-600 pl-8">
                        + {fq(beforeIn)} purchased − {fq(beforeOut)} issued on {beforeDays.length} day(s) between the count and{" "}
                        {fromDate} = opening <span className="font-semibold">{fq(trail.periodOpeningQty)}</span>. Use the day-by-day
                        trail to change those entries.
                      </TableCell>
                    </TableRow>
                  )}
                </>
              )}

              {section === "purchase" &&
                (purchases.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-xs text-slate-500 py-4 pl-8">
                      No purchases in this period.
                    </TableCell>
                  </TableRow>
                ) : (
                  <>
                    {purchases.map((e) => entryRows(e, true))}
                    <TableRow className="bg-emerald-50/60 hover:bg-emerald-50/60">
                      <TableCell colSpan={2} className="text-xs font-semibold pl-8">
                        Total purchased
                      </TableCell>
                      <TableCell className="text-xs text-right font-bold tabular-nums text-emerald-800">+{fq(purchasedTotal)}</TableCell>
                      <TableCell />
                      <TableCell className="text-xs text-right font-bold tabular-nums">₹{fi(purchasedAmount)}</TableCell>
                      <TableCell colSpan={2} />
                    </TableRow>
                  </>
                ))}

              {section === "issued" &&
                (groups.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-xs text-slate-500 py-4 pl-8">
                      Nothing issued in this period.
                    </TableCell>
                  </TableRow>
                ) : (
                  groups.map((g) => {
                    const isCollapsed = collapsed.has(g.group)
                    const color = GROUP_COLOR[g.group]
                    const labels = [...new Set(g.list.map((e) => e.label))]
                    return (
                      <React.Fragment key={g.group}>
                        <TableRow
                          className={`${color.bg} cursor-pointer hover:brightness-95`}
                          onClick={() => {
                            const next = new Set(collapsed)
                            if (isCollapsed) next.delete(g.group)
                            else next.add(g.group)
                            setCollapsed(next)
                          }}
                        >
                          <TableCell colSpan={2} className={`text-xs font-semibold ${color.text}`}>
                            <span className="inline-flex items-center gap-1">
                              {isCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                              {TRAIL_GROUP_LABELS[g.group]}
                              <span className="font-normal text-slate-600 ml-1">
                                {labels.length <= 4 ? labels.join(", ") : `${labels.slice(0, 4).join(", ")} +${labels.length - 4}`}
                              </span>
                            </span>
                          </TableCell>
                          <TableCell className={`text-xs text-right font-bold tabular-nums ${color.text}`}>−{fq(g.qty)}</TableCell>
                          <TableCell className="text-[11px] text-right text-slate-500">
                            {issuedTotal > 0 ? Math.round((g.qty / issuedTotal) * 100) : 0}%
                          </TableCell>
                          <TableCell className="text-xs text-right font-semibold tabular-nums">₹{fi(g.amount)}</TableCell>
                          <TableCell colSpan={2} className="text-[11px] text-slate-500">
                            {g.list.length} entr{g.list.length === 1 ? "y" : "ies"}
                          </TableCell>
                        </TableRow>
                        {!isCollapsed && g.list.map((e) => entryRows(e, true))}
                      </React.Fragment>
                    )
                  })
                ))}
              {section === "issued" && groups.length > 0 && (
                <TableRow className="bg-rose-50/60 hover:bg-rose-50/60">
                  <TableCell colSpan={2} className="text-xs font-semibold pl-8">
                    Total issued
                  </TableCell>
                  <TableCell className="text-xs text-right font-bold tabular-nums text-rose-800">−{fq(issuedTotal)}</TableCell>
                  <TableCell />
                  <TableCell className="text-xs text-right font-bold tabular-nums">₹{fi(issuedAmount)}</TableCell>
                  <TableCell colSpan={2} />
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </TableCell>
    </TableRow>
  )
}
