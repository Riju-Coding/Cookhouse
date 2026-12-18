"use client"

import React, { useState } from "react"
import { Loader2, ShieldAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { TableCell, TableRow } from "@/components/ui/table"
import { toast } from "@/hooks/use-toast"
import { stockService } from "@/lib/firestore/stockService"
import { isStockChangePending, type StockEntryKind } from "@/lib/stock-change-client"
import { reportStockWriteError } from "@/components/admin/stock-reason-prompt"

/** The fields an inline edit needs from any stock entry. */
export interface EditableStockEntry {
  kind: StockEntryKind
  id: string
  date: string
  qty: number
  rate: number
  unit: string
  /** Shown in the editor, e.g. "Paneer · Bakery Kitchen". */
  title: string
}

export type StockEditMode = "edit" | "delete"

export function istToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date())
}

function dayBefore(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

const inr = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

interface FormProps {
  entry: EditableStockEntry
  mode: StockEditMode
  isApprover: boolean
  onCancel: () => void
  /** Called after the change was saved or sent for approval. */
  onDone: () => Promise<void> | void
}

/**
 * Inline edit / delete of one stock entry: quantity and rate (amount follows), and a reason
 * when the entry is dated before today. Older than yesterday goes to an approver unless the
 * person can approve.
 */
export function StockEntryEditForm({ entry, mode, isApprover, onCancel, onDone }: FormProps) {
  const [qty, setQty] = useState(String(entry.qty))
  const [rate, setRate] = useState(String(entry.rate))
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)

  const today = istToday()
  const reasonNeeded = entry.date < today
  const needsApproval = !isApprover && entry.date < dayBefore(today)
  const qtyNum = Number(qty)
  const rateNum = Number(rate)
  const amount = Number.isFinite(qtyNum * rateNum) ? Math.round(qtyNum * rateNum * 100) / 100 : 0
  const unchanged = mode === "edit" && qtyNum === entry.qty && rateNum === entry.rate

  const save = async () => {
    if (reasonNeeded && !reason.trim()) {
      toast({ title: "Reason needed", description: "Say why this entry is being changed.", variant: "destructive" })
      return
    }
    if (mode === "edit" && (!Number.isFinite(qtyNum) || qtyNum < 0 || !Number.isFinite(rateNum) || rateNum < 0)) {
      toast({ title: "Check the numbers", description: "Quantity and rate must be zero or more.", variant: "destructive" })
      return
    }
    const opts = { reason: reason.trim() || undefined }
    setSaving(true)
    try {
      if (mode === "delete") {
        if (entry.kind === "opening") await stockService.deleteOpeningSnapshot(entry.id, opts)
        else if (entry.kind === "purchase") await stockService.deletePurchase(entry.id, opts)
        else if (entry.kind === "consumption") await stockService.deleteConsumption(entry.id, opts)
        else await stockService.deleteIssue(entry.id, opts)
      } else if (entry.kind === "opening") {
        await stockService.updateOpeningSnapshot(entry.id, { openingQty: qtyNum, rate: rateNum, openingAmount: amount }, opts)
      } else if (entry.kind === "purchase") {
        await stockService.updatePurchase(entry.id, { qty: qtyNum, rate: rateNum, amount }, opts)
      } else if (entry.kind === "consumption") {
        await stockService.updateConsumption(entry.id, { qty: qtyNum, rate: rateNum, amount }, opts)
      } else {
        await stockService.updateIssue(entry.id, { qty: qtyNum, rate: rateNum, amount }, opts)
      }
      toast({
        title: mode === "delete" ? "Entry deleted" : "Entry updated",
        description: "Recorded in the item's change history.",
      })
      await onDone()
    } catch (err) {
      reportStockWriteError(err, mode === "delete" ? "Delete failed" : "Update failed")
      if (isStockChangePending(err)) await onDone()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className={`rounded-md border p-3 space-y-2 ${
        mode === "delete" ? "border-rose-200 bg-rose-50/60" : "border-indigo-200 bg-indigo-50/50"
      }`}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel()
        if (e.key === "Enter" && !saving && !unchanged) void save()
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="font-semibold text-slate-900">
          {mode === "delete" ? "Delete" : "Edit"} · {entry.title} · {entry.date}
        </span>
        {needsApproval && (
          <span className="inline-flex items-center gap-1 text-amber-800">
            <ShieldAlert className="h-3.5 w-3.5" />
            Older than yesterday: goes to an approver, applies after approval
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        {mode === "edit" && (
          <>
            <label className="text-[11px] text-slate-600">
              Qty ({entry.unit})
              <Input
                className="h-8 w-28 text-xs text-right tabular-nums"
                type="number"
                min="0"
                step="any"
                value={qty}
                autoFocus
                onChange={(e) => setQty(e.target.value)}
              />
            </label>
            <label className="text-[11px] text-slate-600">
              Rate (₹)
              <Input
                className="h-8 w-28 text-xs text-right tabular-nums"
                type="number"
                min="0"
                step="any"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
              />
            </label>
            <div className="text-[11px] text-slate-600 pb-2">
              Amount <span className="font-semibold text-slate-900">₹{inr.format(amount)}</span>
              {qtyNum !== entry.qty && Number.isFinite(qtyNum) && (
                <span className="ml-2 text-slate-500">
                  was {entry.qty} → {qtyNum} ({qtyNum - entry.qty > 0 ? "+" : ""}
                  {Math.round((qtyNum - entry.qty) * 1000) / 1000})
                </span>
              )}
            </div>
          </>
        )}
        {mode === "delete" && (
          <div className="text-[11px] text-slate-700 pb-2">
            {entry.qty} {entry.unit} at ₹{inr.format(entry.rate)} will be removed from the stock.
          </div>
        )}
        <label className="text-[11px] text-slate-600 flex-1 min-w-[220px]">
          Reason {reasonNeeded ? "(required)" : "(optional)"}
          <Input
            className="h-8 text-xs"
            value={reason}
            maxLength={500}
            autoFocus={mode === "delete"}
            placeholder="e.g. slip shows 2 kg, entered 5 kg"
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <Button
          size="sm"
          className="h-8"
          variant={mode === "delete" ? "destructive" : "default"}
          disabled={saving || unchanged}
          onClick={save}
        >
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
          {needsApproval ? "Send for approval" : mode === "delete" ? "Delete" : "Save"}
        </Button>
        <Button size="sm" className="h-8" variant="outline" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

/** The same editor as a full-width table row, placed right under the row being changed. */
export function StockEntryEditRow({ colSpan, ...props }: FormProps & { colSpan: number }) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className="p-2 bg-white">
        <StockEntryEditForm {...props} />
      </TableCell>
    </TableRow>
  )
}
