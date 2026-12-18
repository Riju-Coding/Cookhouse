"use client"

import React, { useCallback, useEffect, useMemo, useState } from "react"
import { AlertTriangle, History, Loader2, Pencil, ShieldAlert, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { toast } from "@/hooks/use-toast"
import { stockService } from "@/lib/firestore/stockService"
import { buildItemTrail, TRAIL_GROUP_LABELS, type TrailEntry, type TrailGroup } from "@/lib/stock-trail"
import { stockChangeApi, type StockChangeView, type StockEntryKind } from "@/lib/stock-change-client"
import type {
  StockConsumptionEntry,
  StockIssueEntry,
  StockOpeningSnapshot,
  StockPurchaseEntry,
} from "@/lib/stock-management"
import { reportStockWriteError } from "@/components/admin/stock-reason-prompt"

const qtyFmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 3 })
const inrFmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fq = (n: number) => qtyFmt.format(n || 0)
const fi = (n: number) => inrFmt.format(n || 0)

const GROUP_STYLE: Record<TrailGroup, string> = {
  opening: "bg-slate-100 text-slate-700 border-slate-200",
  purchase: "bg-emerald-50 text-emerald-700 border-emerald-200",
  kitchen_meals: "bg-amber-50 text-amber-800 border-amber-200",
  department: "bg-sky-50 text-sky-700 border-sky-200",
  personal: "bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200",
  client: "bg-violet-50 text-violet-700 border-violet-200",
  wastage: "bg-rose-50 text-rose-700 border-rose-200",
  consumption: "bg-orange-50 text-orange-700 border-orange-200",
  other: "bg-slate-50 text-slate-600 border-slate-200",
}

function istToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
}

function shiftDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const ACTION_LABEL = { INSERT: "Added", UPDATE: "Edited", DELETE: "Deleted" } as const
const FIELD_LABEL: Record<string, string> = {
  qty: "qty",
  opening_qty: "qty",
  tx_date: "date",
  rate: "rate",
  amount: "amount",
  opening_amount: "amount",
  ingredient_id: "item",
  department_name: "department",
  service_name: "meal",
  company_name: "company",
  issued_to: "issued to",
  supplier_name: "supplier",
  invoice_no: "bill no",
  slip_no: "slip no",
  issue_category: "category",
  target_type: "issue type",
}

export function describeChange(c: StockChangeView): string {
  if (c.action === "UPDATE") {
    const parts: string[] = []
    if (c.qtyBefore !== c.qtyAfter) parts.push(`qty ${fq(c.qtyBefore ?? 0)} → ${fq(c.qtyAfter ?? 0)}`)
    if (c.oldEntryDate) parts.push(`date ${c.oldEntryDate} → ${c.entryDate}`)
    const rest = c.changedFields
      .map((f) => FIELD_LABEL[f])
      .filter((f): f is string => Boolean(f) && f !== "qty" && f !== "date")
    if (rest.length) parts.push([...new Set(rest)].join(", "))
    return parts.join("; ") || "details"
  }
  return `qty ${fq((c.action === "DELETE" ? c.qtyBefore : c.qtyAfter) ?? 0)}`
}

const SOURCE_LABEL: Record<string, string> = {
  screen: "screen",
  import: "Excel import",
  approval: "approved request",
  outside_app: "outside the app",
}

export interface StockTrailPermissions {
  editOpening: boolean
  editPurchase: boolean
  deletePurchase: boolean
  editIssue: boolean
  deleteIssue: boolean
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  ingredientId: string
  ingredientName: string
  unit: string
  fromDate: string
  toDate: string
  /** Closing shown in the ledger row, to confirm the trail adds up to it. */
  ledgerClosingQty: number
  snapshots: StockOpeningSnapshot[]
  purchases: StockPurchaseEntry[]
  consumptions: StockConsumptionEntry[]
  issues: StockIssueEntry[]
  can: StockTrailPermissions
  isApprover: boolean
  onChanged: () => Promise<void> | void
}

type EditState = { entry: TrailEntry; qty: string; rate: string; reason: string; mode: "edit" | "delete" }

export function StockItemTrailDialog(props: Props) {
  const { open, onOpenChange, ingredientId, ingredientName, unit, fromDate, toDate, can, isApprover } = props
  const trail = useMemo(
    () =>
      buildItemTrail({
        ingredientId,
        fromDate,
        toDate,
        snapshots: props.snapshots,
        purchases: props.purchases,
        consumptions: props.consumptions,
        issues: props.issues,
      }),
    [ingredientId, fromDate, toDate, props.snapshots, props.purchases, props.consumptions, props.issues]
  )

  const [changes, setChanges] = useState<StockChangeView[]>([])
  const [changesLoading, setChangesLoading] = useState(false)
  const [historyFor, setHistoryFor] = useState<string | null>(null)
  const [history, setHistory] = useState<StockChangeView[]>([])
  const [edit, setEdit] = useState<EditState | null>(null)
  const [saving, setSaving] = useState(false)
  const [showEarlier, setShowEarlier] = useState(false)

  const today = istToday()
  const cutoff = shiftDays(today, -1)

  const loadChanges = useCallback(async () => {
    if (!ingredientId) return
    setChangesLoading(true)
    try {
      setChanges(await stockChangeApi.ingredientChanges(ingredientId, trail.anchor?.effectiveDate || undefined, toDate))
    } catch {
      setChanges([])
    } finally {
      setChangesLoading(false)
    }
  }, [ingredientId, trail.anchor?.effectiveDate, toDate])

  useEffect(() => {
    if (open) {
      void loadChanges()
      setHistoryFor(null)
      setEdit(null)
      setShowEarlier(false)
    }
  }, [open, loadChanges])

  const editedKeys = useMemo(() => {
    const keys = new Map<string, number>()
    for (const c of changes) {
      if (c.action !== "UPDATE") continue
      const k = `${c.entryKind}:${c.entryId}`
      keys.set(k, (keys.get(k) || 0) + 1)
    }
    return keys
  }, [changes])

  const deletedHere = useMemo(() => changes.filter((c) => c.action === "DELETE"), [changes])

  const openHistory = async (kind: StockEntryKind, id: string) => {
    const key = `${kind}:${id}`
    if (historyFor === key) {
      setHistoryFor(null)
      return
    }
    setHistoryFor(key)
    setHistory([])
    try {
      setHistory(await stockChangeApi.entryHistory(kind, id))
    } catch (err) {
      toast({ title: "Could not load the history", description: (err as Error).message, variant: "destructive" })
    }
  }

  const canEdit = (e: TrailEntry) =>
    e.kind === "opening" ? can.editOpening : e.kind === "purchase" ? can.editPurchase : can.editIssue
  const canDelete = (e: TrailEntry) =>
    e.kind === "opening" ? can.editOpening : e.kind === "purchase" ? can.deletePurchase : can.deleteIssue

  const startEdit = (entry: TrailEntry, mode: "edit" | "delete") => {
    const raw = entry.entry as any
    const qty = entry.kind === "opening" ? Number(raw.openingQty) || 0 : Math.abs(entry.qty)
    setEdit({ entry, mode, qty: String(qty), rate: String(Number(raw.rate) || 0), reason: "" })
  }

  const needsReason = (e: TrailEntry) => e.date < today
  const needsApproval = (e: TrailEntry) => !isApprover && e.date < cutoff

  const save = async () => {
    if (!edit) return
    const { entry, mode } = edit
    const reason = edit.reason.trim()
    if (needsReason(entry) && !reason) {
      toast({ title: "Reason needed", description: "Say why this entry dated before today is being changed.", variant: "destructive" })
      return
    }
    const opts = { reason: reason || undefined }
    setSaving(true)
    try {
      if (mode === "delete") {
        if (entry.kind === "opening") await stockService.deleteOpeningSnapshot(entry.id, opts)
        else if (entry.kind === "purchase") await stockService.deletePurchase(entry.id, opts)
        else if (entry.kind === "consumption") await stockService.deleteConsumption(entry.id, opts)
        else await stockService.deleteIssue(entry.id, opts)
      } else {
        const qty = Number(edit.qty)
        const rate = Number(edit.rate)
        if (!Number.isFinite(qty) || qty < 0 || !Number.isFinite(rate) || rate < 0) {
          toast({ title: "Check the numbers", description: "Quantity and rate must be zero or more.", variant: "destructive" })
          setSaving(false)
          return
        }
        const amount = Math.round(qty * rate * 100) / 100
        if (entry.kind === "opening") {
          await stockService.updateOpeningSnapshot(entry.id, { openingQty: qty, rate, openingAmount: amount }, opts)
        } else if (entry.kind === "purchase") {
          await stockService.updatePurchase(entry.id, { qty, rate, amount }, opts)
        } else if (entry.kind === "consumption") {
          await stockService.updateConsumption(entry.id, { qty, rate, amount }, opts)
        } else {
          await stockService.updateIssue(entry.id, { qty, rate, amount }, opts)
        }
      }
      toast({ title: mode === "delete" ? "Entry deleted" : "Entry updated", description: "The change is recorded in the item history." })
      setEdit(null)
      await props.onChanged()
      await loadChanges()
    } catch (err) {
      reportStockWriteError(err, mode === "delete" ? "Delete failed" : "Update failed")
      if ((err as Error)?.name === "StockChangePendingError") setEdit(null)
    } finally {
      setSaving(false)
    }
  }

  const anchorEntry: TrailEntry | null = trail.anchor
    ? {
        kind: "opening",
        id: trail.anchor.id,
        date: trail.anchor.effectiveDate,
        qty: Number(trail.anchor.openingQty) || 0,
        amount: Number(trail.anchor.openingAmount) || 0,
        unit: trail.anchor.unit,
        group: "opening",
        label: "Opening stock",
        detail: trail.anchor.notes || trail.anchor.source || "",
        entry: trail.anchor,
      }
    : null

  const earlierDays = trail.days.filter((d) => d.beforePeriod)
  const periodDays = trail.days.filter((d) => !d.beforePeriod)
  const balanced = Math.abs(trail.closingQty - props.ledgerClosingQty) < 0.001

  const renderEntryRow = (e: TrailEntry, dimmed: boolean) => {
    const key = `${e.kind}:${e.id}`
    const edits = editedKeys.get(key) || 0
    return (
      <React.Fragment key={key}>
        <TableRow className={dimmed ? "opacity-70" : ""}>
          <TableCell className="text-xs pl-6">
            <Badge variant="outline" className={`text-[10px] ${GROUP_STYLE[e.group]}`}>
              {TRAIL_GROUP_LABELS[e.group]}
            </Badge>
          </TableCell>
          <TableCell className="text-xs font-medium">
            {e.label}
            {edits > 0 && (
              <Badge variant="outline" className="ml-1.5 text-[10px] bg-amber-50 text-amber-800 border-amber-300">
                edited{edits > 1 ? ` ×${edits}` : ""}
              </Badge>
            )}
          </TableCell>
          <TableCell className={`text-xs text-right font-semibold ${e.qty >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
            {e.kind === "opening" ? "" : e.qty >= 0 ? "+" : "−"}
            {fq(Math.abs(e.qty))}
          </TableCell>
          <TableCell className="text-xs text-right">₹{fi(e.amount)}</TableCell>
          <TableCell className="text-[11px] text-slate-500 max-w-[220px] truncate" title={e.detail}>
            {e.detail || "—"}
          </TableCell>
          <TableCell className="text-right whitespace-nowrap">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              title="Change history"
              onClick={() => openHistory(e.kind, e.id)}
            >
              <History className="h-3.5 w-3.5" />
            </Button>
            {canEdit(e) && (
              <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit" onClick={() => startEdit(e, "edit")}>
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            )}
            {canDelete(e) && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-rose-600"
                title="Delete"
                onClick={() => startEdit(e, "delete")}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </TableCell>
        </TableRow>
        {historyFor === key && (
          <TableRow>
            <TableCell colSpan={6} className="bg-slate-50 pl-8">
              {history.length === 0 ? (
                <div className="text-xs text-slate-500 py-1">No recorded changes yet (changes are recorded from ENG-0022 onward).</div>
              ) : (
                <ul className="space-y-1 py-1">
                  {history.map((h) => (
                    <li key={h.id} className="text-xs text-slate-700">
                      <span className="font-semibold">{ACTION_LABEL[h.action]}</span> · {describeChange(h)} · by{" "}
                      {h.changedByLabel || "unknown"} on {new Date(h.changedAt).toLocaleString("en-IN")} via{" "}
                      {SOURCE_LABEL[h.source] || h.source}
                      {h.reason ? ` · “${h.reason}”` : ""}
                      {h.reviewStatus === "PENDING" && (
                        <Badge variant="outline" className="ml-1 text-[10px] text-amber-800 border-amber-300">
                          awaiting review
                        </Badge>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </TableCell>
          </TableRow>
        )}
      </React.Fragment>
    )
  }

  const renderDay = (day: (typeof trail.days)[number]) => (
    <React.Fragment key={day.date}>
      <TableRow className={day.beforePeriod ? "bg-slate-50/80" : "bg-indigo-50/40"}>
        <TableCell colSpan={2} className="text-xs font-semibold">
          {day.date}
          {day.date < cutoff && !isApprover && (
            <span className="ml-2 text-[10px] font-normal text-slate-500">changes need approval</span>
          )}
        </TableCell>
        <TableCell className="text-[11px] text-right text-slate-600">
          <span className="text-emerald-700">+{fq(day.inQty)}</span> / <span className="text-rose-700">−{fq(day.outQty)}</span>
        </TableCell>
        <TableCell colSpan={3} className="text-xs text-right font-semibold">
          Closing {fq(day.closingQty)} {unit}
        </TableCell>
      </TableRow>
      {day.entries.map((e) => renderEntryRow(e, day.beforePeriod))}
    </React.Fragment>
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <History className="h-4 w-4 text-indigo-600" />
            {ingredientName} · item trail
          </DialogTitle>
          <DialogDescription className="text-xs">
            How the closing on {toDate} is built: the opening entry, then every purchase and issue by source, day by day. Unit: {unit}.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 overflow-auto flex-1 py-2 pr-1">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-center">
            <div className="border rounded p-2">
              <div className="text-[10px] text-slate-500">Opening entry</div>
              <div className="font-bold text-sm">{trail.anchor ? fq(Number(trail.anchor.openingQty)) : "none"}</div>
              <div className="text-[10px] text-slate-500">{trail.anchor?.effectiveDate || "no opening on or before the start"}</div>
            </div>
            <div className="border rounded p-2">
              <div className="text-[10px] text-slate-500">Opening on {fromDate}</div>
              <div className="font-bold text-sm">{fq(trail.periodOpeningQty)}</div>
            </div>
            <div className="border rounded p-2 bg-emerald-50/50">
              <div className="text-[10px] text-emerald-700">Purchases in period</div>
              <div className="font-bold text-sm text-emerald-800">
                +{fq(trail.sources.filter((s) => s.group === "purchase").reduce((a, s) => a + s.qty, 0))}
              </div>
            </div>
            <div className="border rounded p-2 bg-rose-50/50">
              <div className="text-[10px] text-rose-700">Issued in period</div>
              <div className="font-bold text-sm text-rose-800">
                −{fq(trail.sources.filter((s) => s.group !== "purchase").reduce((a, s) => a + s.qty, 0))}
              </div>
            </div>
            <div className={`border rounded p-2 ${balanced ? "bg-indigo-50/50" : "bg-rose-100"}`}>
              <div className="text-[10px] text-indigo-700">Closing on {toDate}</div>
              <div className="font-bold text-sm text-indigo-900">{fq(trail.closingQty)}</div>
              {!balanced && <div className="text-[10px] text-rose-700">ledger shows {fq(props.ledgerClosingQty)}: refresh</div>}
            </div>
          </div>

          {trail.sources.length > 0 && (
            <div>
              <div className="text-xs font-semibold text-slate-700 mb-1.5">Where it came from and went ({fromDate} to {toDate})</div>
              <div className="flex flex-wrap gap-1.5">
                {trail.sources.map((s) => (
                  <Badge key={`${s.group}|${s.label}`} variant="outline" className={`text-[11px] ${GROUP_STYLE[s.group]}`}>
                    {TRAIL_GROUP_LABELS[s.group]}: {s.label} · {s.group === "purchase" ? "+" : "−"}
                    {fq(s.qty)} ({s.count})
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {trail.unusedOpenings.length > 0 && (
            <div className="flex items-start gap-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                Opening entries also exist for{" "}
                {trail.unusedOpenings.map((s) => `${s.effectiveDate} (${fq(Number(s.openingQty))})`).join(", ")}. They are not used for
                this period, which starts from the opening on {trail.anchor?.effectiveDate || "—"}. Start the period on that date to use it.
              </div>
            </div>
          )}

          {edit && (
            <div className="rounded-md border-2 border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
              <div className="text-sm font-semibold">
                {edit.mode === "delete" ? "Delete" : "Edit"} {TRAIL_GROUP_LABELS[edit.entry.group].toLowerCase()} · {edit.entry.label} ·{" "}
                {edit.entry.date}
              </div>
              {needsApproval(edit.entry) && (
                <div className="flex items-center gap-1.5 text-xs text-amber-800">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  This date is older than yesterday: the change is sent to an approver and applies only after approval.
                </div>
              )}
              {edit.mode === "edit" && (
                <div className="grid grid-cols-2 gap-2 max-w-sm">
                  <div>
                    <Label className="text-xs">Quantity ({edit.entry.unit})</Label>
                    <Input type="number" min="0" step="any" value={edit.qty} onChange={(e) => setEdit({ ...edit, qty: e.target.value })} />
                  </div>
                  <div>
                    <Label className="text-xs">Rate (₹)</Label>
                    <Input type="number" min="0" step="any" value={edit.rate} onChange={(e) => setEdit({ ...edit, rate: e.target.value })} />
                  </div>
                </div>
              )}
              <div>
                <Label className="text-xs">Reason {needsReason(edit.entry) ? "(required)" : "(optional)"}</Label>
                <Input
                  value={edit.reason}
                  maxLength={500}
                  onChange={(e) => setEdit({ ...edit, reason: e.target.value })}
                  placeholder="Why is this entry wrong?"
                />
              </div>
              <div className="flex gap-2">
                <Button size="sm" disabled={saving} variant={edit.mode === "delete" ? "destructive" : "default"} onClick={save}>
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
                  {needsApproval(edit.entry) ? "Send for approval" : edit.mode === "delete" ? "Delete entry" : "Save change"}
                </Button>
                <Button size="sm" variant="outline" disabled={saving} onClick={() => setEdit(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          <div className="border rounded-md overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs w-[150px]">Source</TableHead>
                  <TableHead className="text-xs">Supplier / meal / department / company</TableHead>
                  <TableHead className="text-xs text-right">Qty</TableHead>
                  <TableHead className="text-xs text-right">Amount</TableHead>
                  <TableHead className="text-xs">Details</TableHead>
                  <TableHead className="text-xs text-right w-[110px]"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {anchorEntry && (
                  <>
                    <TableRow className="bg-slate-100/80">
                      <TableCell colSpan={6} className="text-xs font-semibold">
                        {anchorEntry.date} · opening entry
                      </TableCell>
                    </TableRow>
                    {renderEntryRow(anchorEntry, earlierDays.length > 0)}
                  </>
                )}
                {earlierDays.length > 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-xs text-slate-600 bg-slate-50">
                      {earlierDays.length} day(s) between the opening entry and {fromDate} make the period opening of{" "}
                      {fq(trail.periodOpeningQty)}.{" "}
                      <button type="button" className="text-indigo-700 underline" onClick={() => setShowEarlier((v) => !v)}>
                        {showEarlier ? "Hide them" : "Show them"}
                      </button>
                    </TableCell>
                  </TableRow>
                )}
                {showEarlier && earlierDays.map(renderDay)}
                {periodDays.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-xs text-slate-500 py-6">
                      No purchases or issues for this item between {fromDate} and {toDate}.
                    </TableCell>
                  </TableRow>
                )}
                {periodDays.map(renderDay)}
              </TableBody>
            </Table>
          </div>

          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 mb-1.5">
              Recorded changes to this item
              {changesLoading && <Loader2 className="h-3 w-3 animate-spin" />}
            </div>
            {changes.length === 0 ? (
              <div className="text-xs text-slate-500">No edits or deletions recorded for these dates.</div>
            ) : (
              <div className="border rounded-md max-h-56 overflow-auto">
                <Table>
                  <TableBody>
                    {changes.map((c) => (
                      <TableRow key={c.id} className={c.reviewStatus === "PENDING" ? "bg-amber-50/60" : ""}>
                        <TableCell className="text-[11px] whitespace-nowrap">{new Date(c.changedAt).toLocaleString("en-IN")}</TableCell>
                        <TableCell className="text-[11px]">{c.changedByLabel || "unknown"}</TableCell>
                        <TableCell className="text-[11px]">
                          {ACTION_LABEL[c.action]} {c.entryKind} · {c.entryDate}
                        </TableCell>
                        <TableCell className="text-[11px]">{describeChange(c)}</TableCell>
                        <TableCell className="text-[11px] text-slate-600">{c.reason || "—"}</TableCell>
                        <TableCell className="text-[11px]">
                          {c.reviewStatus === "PENDING" ? (
                            <Badge variant="outline" className="text-[10px] text-amber-800 border-amber-300">
                              awaiting review
                            </Badge>
                          ) : c.reviewStatus === "REVIEWED" ? (
                            <Badge variant="outline" className="text-[10px] text-emerald-700 border-emerald-300">
                              reviewed
                            </Badge>
                          ) : (
                            <span className="text-slate-400">{SOURCE_LABEL[c.source] || c.source}</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {deletedHere.length > 0 && (
              <div className="text-[11px] text-slate-500 mt-1">
                {deletedHere.length} deleted {deletedHere.length === 1 ? "entry is" : "entries are"} listed above; they no longer count in the closing.
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="border-t pt-3">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
