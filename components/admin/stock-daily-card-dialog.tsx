"use client"

/**
 * Daily stock card (ENG-0023): pick a day or a range and qty / amount / both, then download the
 * Excel or email it to chosen people. Senders can also turn on a daily 8 AM email of yesterday's card.
 */
import React, { useEffect, useMemo, useState } from "react"
import { Download, Loader2, Mail, Send, X } from "lucide-react"
import { toast } from "@/hooks/use-toast"
import { legacyIamFetch, legacyIamFetchFile } from "@/lib/legacy-iam-client"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

type Mode = "qty" | "amount" | "both"

type Column = "category" | "rate" | "unit" | "opening" | "purchase" | "consumption" | "breakup" | "closing" | "rateSource"

/** Same keys and order as the server (src/modules/vendor-erp/stock-daily-card.ts). */
const COLUMNS: Array<{ key: Column; label: string; hint: string; money?: boolean }> = [
  { key: "category", label: "Category (GP)", hint: "Rows grouped by GP; + opens the items" },
  { key: "rate", label: "Rate", hint: "₹ per unit", money: true },
  { key: "unit", label: "Unit", hint: "" },
  { key: "opening", label: "Opening", hint: "" },
  { key: "purchase", label: "Purchase", hint: "" },
  { key: "consumption", label: "Total consumption", hint: "" },
  { key: "breakup", label: "Consumption breakup", hint: "Lunch, Dinner, Live counter, Food Sauda…; + opens it" },
  { key: "closing", label: "Closing", hint: "" },
  { key: "rateSource", label: "Rate source", hint: "Rate period and last change", money: true },
]
const DEFAULT_COLUMNS: Column[] = ["category", "rate", "unit", "opening", "purchase", "consumption", "breakup", "closing"]
const VALUE_COLUMNS: Column[] = ["opening", "purchase", "consumption", "breakup", "closing"]

interface Recipient {
  email: string
  name: string
}

interface Schedule {
  enabled: boolean
  recipients: string[]
  mode: Mode
  columns?: Column[]
  updatedBy?: string
  updatedAt?: string
  lastSentDate?: string
  lastResult?: string
  canSend: boolean
}

const API = "/api/v1/stock/daily-card"
const EMAIL_RE = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/

const MODES: Array<{ value: Mode; label: string; hint: string }> = [
  { value: "qty", label: "Quantity", hint: "No rates or ₹" },
  { value: "amount", label: "Amount (₹)", hint: "Software rates" },
  { value: "both", label: "Both", hint: "Qty and ₹ side by side" },
]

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
  const [people, setPeople] = useState<Recipient[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [extra, setExtra] = useState("")
  const [note, setNote] = useState("")
  const [filter, setFilter] = useState("")
  const [schedule, setSchedule] = useState<Schedule | null>(null)
  const [busy, setBusy] = useState<"" | "download" | "send" | "schedule">("")

  useEffect(() => {
    if (!open) return
    setFromDate(defaultDate)
    setToDate(defaultDate)
    legacyIamFetch<{ schedule: Schedule }>(`${API}?view=schedule`)
      .then((r) => setSchedule(r.schedule))
      .catch(() => setSchedule(null))
    if (canSend) {
      legacyIamFetch<{ recipients: Recipient[] }>(`${API}?view=recipients`)
        .then((r) => setPeople(r.recipients || []))
        .catch(() => setPeople([]))
    }
  }, [open, defaultDate, canSend])

  const effectiveTo = rangeMode ? toDate : fromDate
  const extraList = useMemo(
    () =>
      extra
        .split(/[,;\s]+/)
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    [extra]
  )
  const badExtra = extraList.filter((e) => !EMAIL_RE.test(e))
  const allRecipients = useMemo(() => Array.from(new Set([...selected, ...extraList])), [selected, extraList])
  const shownPeople = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? people.filter((p) => p.email.includes(q) || p.name.toLowerCase().includes(q)) : people
  }, [people, filter])

  const dateError =
    !fromDate ? "Choose a date." : rangeMode && (!toDate || toDate < fromDate) ? "The end date is before the start date." : ""
  const columnError = columns.some((c) => VALUE_COLUMNS.includes(c))
    ? ""
    : "Choose at least one of Opening, Purchase, Consumption or Closing."
  const formError = dateError || columnError

  const toggleColumn = (key: Column, on: boolean) =>
    setColumns((cur) => {
      let next = on ? [...cur, key] : cur.filter((c) => c !== key)
      // The breakup folds under the total, so they go together.
      if (on && key === "breakup") next = [...next, "consumption"]
      if (!on && key === "consumption") next = next.filter((c) => c !== "breakup")
      const set = new Set(next)
      return COLUMNS.map((c) => c.key).filter((k) => set.has(k))
    })

  const query = () =>
    new URLSearchParams({ view: "file", fromDate, toDate: effectiveTo, mode, columns: columns.join(",") }).toString()

  const toggle = (email: string, on: boolean) =>
    setSelected((cur) => (on ? Array.from(new Set([...cur, email])) : cur.filter((e) => e !== email)))

  const handleDownload = async () => {
    setBusy("download")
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
      setBusy("")
    }
  }

  const handleSend = async () => {
    setBusy("send")
    try {
      const res = await legacyIamFetch<{ status: string; error?: string; recipients: number }>(API, {
        method: "POST",
        body: JSON.stringify({ action: "SEND", fromDate, toDate: effectiveTo, mode, columns, recipients: allRecipients, note }),
      })
      if (res.status === "SENT") {
        toast({ title: "Stock card sent", description: `Emailed to ${res.recipients} ${res.recipients === 1 ? "person" : "people"}.` })
      } else if (res.status === "NOT_CONFIGURED") {
        toast({ title: "No mail server", description: "Set one up in Mail Servers first.", variant: "destructive" })
      } else {
        toast({ title: "Email failed", description: res.error || res.status, variant: "destructive" })
      }
    } catch (err: any) {
      toast({ title: "Email failed", description: err?.message, variant: "destructive" })
    } finally {
      setBusy("")
    }
  }

  const saveSchedule = async (enabled: boolean) => {
    setBusy("schedule")
    try {
      const res = await legacyIamFetch<{ schedule: Schedule }>(API, {
        method: "POST",
        body: JSON.stringify({ action: "SCHEDULE", enabled, recipients: allRecipients, mode, columns }),
      })
      setSchedule({ ...res.schedule, canSend: true })
      toast({
        title: enabled ? "Daily email on" : "Daily email off",
        description: enabled
          ? `Yesterday's card goes to ${res.schedule.recipients.length} ${res.schedule.recipients.length === 1 ? "person" : "people"} every morning at 8:00.`
          : "No more daily stock card emails.",
      })
    } catch (err: any) {
      toast({ title: "Could not save", description: err?.message, variant: "destructive" })
    } finally {
      setBusy("")
    }
  }

  const loadScheduleRecipients = () => {
    if (!schedule) return
    const known = new Set(people.map((p) => p.email))
    setSelected(schedule.recipients.filter((e) => known.has(e)))
    setExtra(schedule.recipients.filter((e) => !known.has(e)).join(", "))
    setMode(schedule.mode)
    if (schedule.columns?.length) setColumns(schedule.columns)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-emerald-700" /> Daily stock card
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

          {/* Recipients */}
          {canSend ? (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="font-semibold">
                  Send to {allRecipients.length > 0 && <Badge variant="secondary">{allRecipients.length}</Badge>}
                </Label>
                {schedule && schedule.recipients.length > 0 && (
                  <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={loadScheduleRecipients}>
                    Use daily email list
                  </Button>
                )}
              </div>
              <Input placeholder="Search people…" value={filter} onChange={(e) => setFilter(e.target.value)} className="h-8" />
              <div className="max-h-44 overflow-y-auto rounded-md border divide-y">
                {shownPeople.length === 0 ? (
                  <p className="p-3 text-xs text-slate-500">No stock users found. Type addresses below.</p>
                ) : (
                  shownPeople.map((p) => (
                    <label key={p.email} className="flex items-center gap-3 px-3 py-1.5 text-sm hover:bg-slate-50 cursor-pointer">
                      <Checkbox checked={selected.includes(p.email)} onCheckedChange={(v) => toggle(p.email, Boolean(v))} />
                      <span className="font-medium">{p.name}</span>
                      <span className="text-xs text-slate-500">{p.email}</span>
                    </label>
                  ))
                )}
              </div>
              <Input
                placeholder="Other email addresses, separated by commas"
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
              {badExtra.length > 0 && <p className="text-xs text-red-600">Not valid: {badExtra.join(", ")}</p>}
              {selected.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {selected.map((e) => (
                    <Badge key={e} variant="outline" className="gap-1">
                      {e}
                      <button type="button" onClick={() => toggle(e, false)} aria-label={`Remove ${e}`}>
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              )}
              <Textarea
                placeholder="Note for the email (optional)"
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                className="min-h-[60px]"
              />
            </section>
          ) : (
            <p className="text-xs text-slate-500">You can download the card. Emailing needs the stock export or approval permission.</p>
          )}

          {/* Daily schedule */}
          {canSend && schedule && (
            <section className="rounded-lg border bg-slate-50 p-3 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold">Daily email at 8:00 AM</div>
                  <div className="text-xs text-slate-600">
                    {schedule.enabled
                      ? `On · yesterday's card (${schedule.mode === "qty" ? "quantity" : schedule.mode === "amount" ? "amount" : "qty + amount"}) to ${schedule.recipients.length} ${schedule.recipients.length === 1 ? "person" : "people"}`
                      : "Off"}
                    {schedule.lastSentDate ? ` · last sent for ${schedule.lastSentDate}` : ""}
                  </div>
                </div>
                <div className="flex gap-2">
                  {schedule.enabled && (
                    <Button variant="outline" size="sm" disabled={busy !== ""} onClick={() => saveSchedule(false)}>
                      Turn off
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy !== "" || Boolean(columnError) || allRecipients.length === 0 || badExtra.length > 0}
                    onClick={() => saveSchedule(true)}
                  >
                    {busy === "schedule" && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
                    {schedule.enabled ? "Save these recipients" : "Turn on with these recipients"}
                  </Button>
                </div>
              </div>
            </section>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={handleDownload} disabled={busy !== "" || Boolean(formError)}>
            {busy === "download" ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Download className="h-4 w-4 mr-1.5" />}
            Download Excel
          </Button>
          {canSend && (
            <Button
              onClick={handleSend}
              disabled={busy !== "" || Boolean(formError) || allRecipients.length === 0 || badExtra.length > 0}
              className="bg-emerald-700 hover:bg-emerald-800 text-white"
            >
              {busy === "send" ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Send className="h-4 w-4 mr-1.5" />}
              Send to {allRecipients.length || "…"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
