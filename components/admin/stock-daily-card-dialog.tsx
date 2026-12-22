"use client"

/**
 * Daily stock card (ENG-0023): pick a day or a range, qty / amount / both and the columns, then
 * download the Excel. Emailing and schedules go through the page mail module (ENG-0025), which
 * opens with these same settings.
 */
import React, { useEffect, useState } from "react"
import { Download, FileSpreadsheet, Loader2, Mail } from "lucide-react"
import { toast } from "@/hooks/use-toast"
import { legacyIamFetchFile } from "@/lib/legacy-iam-client"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { PageMailDialog, usePageMailAvailable } from "@/components/mail/page-mail-button"
import {
  STOCK_CARD_COLUMN_OPTIONS as COLUMNS,
  STOCK_CARD_DEFAULT_COLUMN_KEYS as DEFAULT_COLUMNS,
  STOCK_CARD_MODE_OPTIONS as MODES,
  STOCK_CARD_VALUE_COLUMNS as VALUE_COLUMNS,
  toggleStockCardColumn,
  type StockCardColumn as Column,
  type StockCardMode as Mode,
} from "@/components/admin/stock-card-columns"

const API = "/api/v1/stock/daily-card"

export function StockDailyCardDialog({
  open,
  onOpenChange,
  defaultDate,
  canSend,
  canSeeAmounts,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultDate: string
  canSend: boolean
  canSeeAmounts: boolean
}) {
  const [rangeMode, setRangeMode] = useState(false)
  const [fromDate, setFromDate] = useState(defaultDate)
  const [toDate, setToDate] = useState(defaultDate)
  const [mode, setMode] = useState<Mode>(canSeeAmounts ? "both" : "qty")
  const [columns, setColumns] = useState<Column[]>(DEFAULT_COLUMNS)
  const [busy, setBusy] = useState(false)
  const [mailOpen, setMailOpen] = useState(false)
  const mailAvailable = usePageMailAvailable("stock-management")

  useEffect(() => {
    if (!open) return
    setFromDate(defaultDate)
    setToDate(defaultDate)
  }, [open, defaultDate])

  const effectiveTo = rangeMode ? toDate : fromDate
  const dateError =
    !fromDate ? "Choose a date." : rangeMode && (!toDate || toDate < fromDate) ? "The end date is before the start date." : ""
  const columnError = columns.some((c) => VALUE_COLUMNS.includes(c))
    ? ""
    : "Choose at least one of Opening, Purchase, Consumption or Closing."
  const formError = dateError || columnError

  const toggleColumn = (key: Column, on: boolean) => setColumns((cur) => toggleStockCardColumn(cur, key, on))

  const query = () =>
    new URLSearchParams({ view: "file", fromDate, toDate: effectiveTo, mode, columns: columns.join(",") }).toString()

  const handleDownload = async () => {
    setBusy(true)
    try {
      const { blob, fileName } = await legacyIamFetchFile(`${API}?${query()}`)
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = fileName
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      toast({ title: "Stock card downloaded", description: fileName })
    } catch (err: any) {
      toast({ title: "Download failed", description: err?.message, variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl sm:max-w-3xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-emerald-700" /> Daily stock card
          </DialogTitle>
          <DialogDescription>
            Excel grouped by category (GP) with opening, purchase, consumption and closing. In Excel, + on the left opens a
            category&apos;s items and + above Total consumption opens the breakup (meals, departments, Food Sauda, SBI, …).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          {/* Dates */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="font-semibold">Date</Label>
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <Switch checked={rangeMode} onCheckedChange={setRangeMode} /> Date range
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-44" />
              {rangeMode && (
                <>
                  <span className="text-sm text-slate-500">to</span>
                  <Input type="date" value={toDate} min={fromDate} onChange={(e) => setToDate(e.target.value)} className="w-44" />
                </>
              )}
              <span className="text-xs text-slate-500">
                {rangeMode ? "Summary sheet for the range, then one sheet per day; up to 31 days." : "Heading shows this day."}
              </span>
            </div>
            {dateError && <p className="text-xs text-red-600">{dateError}</p>}
          </section>

          {/* Mode */}
          <section className="space-y-2">
            <Label className="font-semibold">Show</Label>
            <div className="grid grid-cols-3 gap-2">
              {MODES.map((m) => {
                const disabled = m.value !== "qty" && !canSeeAmounts
                return (
                  <button
                    key={m.value}
                    type="button"
                    disabled={disabled}
                    onClick={() => setMode(m.value)}
                    className={`rounded-lg border px-3 py-2 text-left transition ${
                      mode === m.value ? "border-emerald-600 bg-emerald-50 ring-1 ring-emerald-600" : "hover:bg-slate-50"
                    } ${disabled ? "opacity-40 cursor-not-allowed" : ""}`}
                  >
                    <div className="text-sm font-semibold">{m.label}</div>
                    <div className="text-xs text-slate-500">{m.hint}</div>
                  </button>
                )
              })}
            </div>
          </section>

          {/* Columns */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="font-semibold">Columns</Label>
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setColumns(DEFAULT_COLUMNS)}>
                Reset
              </Button>
            </div>
            <p className="text-xs text-slate-500">S.No and Item name are always included.</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-4 gap-y-1.5">
              {COLUMNS.map((c) => {
                const off = c.money && mode === "qty"
                return (
                  <label
                    key={c.key}
                    className={`flex items-start gap-2 text-sm ${off ? "opacity-40 cursor-not-allowed" : "cursor-pointer"}`}
                    title={off ? "Shown only with Amount or Both" : c.hint}
                  >
                    <Checkbox
                      className="mt-0.5"
                      disabled={off}
                      checked={columns.includes(c.key) && !off}
                      onCheckedChange={(v) => toggleColumn(c.key, Boolean(v))}
                    />
                    <span>
                      {c.label}
                      {c.hint && <span className="block text-[11px] leading-tight text-slate-500">{c.hint}</span>}
                    </span>
                  </label>
                )
              })}
            </div>
            {columnError && <p className="text-xs text-red-600">{columnError}</p>}
          </section>

          {!mailAvailable && canSend && (
            <p className="text-xs text-slate-500">
              To email the card, a mail administrator turns on the email button for Stock Management in Mail Center → Page buttons.
            </p>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={handleDownload} disabled={busy || Boolean(formError)}>
            {busy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Download className="h-4 w-4 mr-1.5" />}
            Download Excel
          </Button>
          {mailAvailable && (
            <Button
              onClick={() => setMailOpen(true)}
              disabled={Boolean(formError)}
              className="bg-emerald-700 hover:bg-emerald-800 text-white"
            >
              <Mail className="h-4 w-4 mr-1.5" /> Email or schedule…
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
      <PageMailDialog
        page="stock-management"
        open={mailOpen}
        onOpenChange={setMailOpen}
        initialReport="stock_day_card"
        initialParams={{ period: "CUSTOM", fromDate, toDate: effectiveTo, mode, columns }}
      />
    </Dialog>
  )
}
