"use client"

/**
 * Page mail module (ENG-0025): one email button for any page.
 *
 *   <PageMailButton page="stock-management" />
 *
 * Mail Center → Page buttons switches it on per page and sets each report's template and
 * default To / CC / BCC. The flow is the same everywhere:
 *   1. pick a report (or none)  2. To / CC / BCC  3. the assigned template, editable
 *   4. the attachments  5. send now or schedule (schedules wait for approval).
 * The page list is src/core/notify/mail-pages.ts; the server is mail-module.service.ts.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  CalendarClock,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  Loader2,
  Mail,
  Paperclip,
  RefreshCw,
  Send,
  X,
} from "lucide-react"
import { toast } from "@/hooks/use-toast"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { REPORT_PERIODS, type ReportPeriod, type StockCardReportParams } from "@/src/core/notify/mail-pages"
import {
  STOCK_CARD_COLUMN_OPTIONS,
  STOCK_CARD_MODE_OPTIONS,
  STOCK_CARD_VALUE_COLUMNS,
  toggleStockCardColumn,
  type StockCardColumn,
} from "@/components/admin/stock-card-columns"

// ─── Types (as the API returns them) ────────────────────────────────────────

interface AddressSet {
  userIds: string[]
  emails: string[]
}
type Recipients = { to: AddressSet; cc: AddressSet; bcc: AddressSet }
type Field = keyof Recipients

interface Person {
  userId: string
  name: string
  email: string
  orgs: Array<{ id: string; name: string; type: string; roles: string[] }>
}

interface ReportOption {
  key: string
  label: string
  description: string
  form: "stock_card"
  templateId: string | null
  defaults: Recipients
  allowSchedule: boolean
  canSendToAddresses: boolean
  defaultParams: StockCardReportParams
  canSeeAmounts: boolean
}

interface TemplateOption {
  id: string
  name: string
  category: string
  subject: string
  body: string
  systemKey: string | null
}

interface PageMailData {
  page: { key: string; label: string }
  enabled: boolean
  canSend: boolean
  today?: string
  maxRecipients?: number
  plain?: { templateId: string | null; canSendToAddresses: boolean; allowSchedule: boolean }
  reports?: ReportOption[]
  templates?: TemplateOption[]
  people?: Person[]
}

interface BuiltReport {
  key: string
  attachments: Array<{ filename: string; size: number }>
  summary: Array<[string, string]>
  fromDate: string
  toDate: string
}

const NO_REPORT = "__none__"
const EMAIL_RE = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/
const emptyRecipients = (): Recipients => ({ to: { userIds: [], emails: [] }, cc: { userIds: [], emails: [] }, bcc: { userIds: [], emails: [] } })
const cloneRecipients = (r: Recipients): Recipients => ({
  to: { userIds: [...r.to.userIds], emails: [...r.to.emails] },
  cc: { userIds: [...r.cc.userIds], emails: [...r.cc.emails] },
  bcc: { userIds: [...r.bcc.userIds], emails: [...r.bcc.emails] },
})
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

// ─── API ────────────────────────────────────────────────────────────────────

function readCsrfCookie(): string {
  if (typeof document === "undefined") return ""
  const match = document.cookie.match(/(?:^|;\s*)inhousefm_csrf=([^;]+)/)
  return match ? decodeURIComponent(match[1]) : ""
}

async function api<T>(method: "GET" | "POST", body?: unknown, query = ""): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (method === "POST") {
    const csrf = readCsrfCookie()
    if (csrf) headers["x-csrf-token"] = csrf
  }
  const res = await fetch(`/api/v1/platform/mail-module${query}`, {
    method,
    headers,
    credentials: "include",
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const fields =
      Array.isArray(data.errors) && data.errors.length
        ? ` (${data.errors.map((e: any) => `${String(e.field || "").split(".").pop()}: ${e.message}`).join("; ")})`
        : ""
    throw new Error(`${data.detail || data.title || `HTTP ${res.status}`}${fields}`)
  }
  return data as T
}

const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

// ─── Recipient field (To / CC / BCC) ────────────────────────────────────────

export function RecipientField({
  label,
  value,
  onChange,
  people,
  allowTyped,
  presetEmails,
}: {
  label: string
  value: AddressSet
  onChange: (next: AddressSet) => void
  people: Person[]
  allowTyped: boolean
  presetEmails: Set<string>
}) {
  const [q, setQ] = useState("")
  const [open, setOpen] = useState(false)
  const byId = useMemo(() => new Map(people.map((p) => [p.userId, p])), [people])
  const chosen = new Set(value.userIds)
  const needle = q.trim().toLowerCase()
  const matches = useMemo(
    () =>
      needle
        ? people
            .filter((p) => !chosen.has(p.userId))
            .filter(
              (p) =>
                p.name.toLowerCase().includes(needle) ||
                p.email.toLowerCase().includes(needle) ||
                p.orgs.some((o) => o.name.toLowerCase().includes(needle) || o.roles.some((r) => r.toLowerCase().includes(needle)))
            )
            .slice(0, 8)
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [needle, people, value.userIds]
  )
  const typedOk = EMAIL_RE.test(needle) && (allowTyped || presetEmails.has(needle))

  const addPerson = (p: Person) => {
    onChange({ ...value, userIds: [...value.userIds, p.userId] })
    setQ("")
  }
  const addTyped = () => {
    const known = people.find((p) => p.email.toLowerCase() === needle)
    if (known) return addPerson(known)
    if (!typedOk || value.emails.includes(needle)) return
    onChange({ ...value, emails: [...value.emails, needle] })
    setQ("")
  }

  return (
    <div className="grid grid-cols-[44px_1fr] items-start gap-2">
      <Label className="pt-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</Label>
      <div className="relative">
        <div className="flex min-h-9 flex-wrap items-center gap-1 rounded-md border bg-white px-2 py-1 focus-within:ring-2 focus-within:ring-emerald-600/30">
          {value.userIds.map((id) => {
            const p = byId.get(id)
            return (
              <Badge key={id} variant="secondary" className="gap-1 font-normal" title={p?.email}>
                {p?.name ?? "Someone you can no longer see"}
                <button type="button" aria-label={`Remove ${p?.name ?? id}`} onClick={() => onChange({ ...value, userIds: value.userIds.filter((x) => x !== id) })}>
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            )
          })}
          {value.emails.map((e) => (
            <Badge key={e} variant="outline" className="gap-1 font-normal">
              {e}
              <button type="button" aria-label={`Remove ${e}`} onClick={() => onChange({ ...value, emails: value.emails.filter((x) => x !== e) })}>
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setOpen(true)
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "," || e.key === ";") {
                e.preventDefault()
                if (matches.length === 1) addPerson(matches[0])
                else addTyped()
              } else if (e.key === "Backspace" && !q) {
                if (value.emails.length) onChange({ ...value, emails: value.emails.slice(0, -1) })
                else if (value.userIds.length) onChange({ ...value, userIds: value.userIds.slice(0, -1) })
              }
            }}
            placeholder={value.userIds.length + value.emails.length ? "" : allowTyped ? "Name, company, role or email address" : "Name, company or role"}
            className="min-w-[160px] flex-1 bg-transparent py-1 text-sm outline-none"
          />
        </div>
        {open && needle && (
          <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-md border bg-white shadow-lg">
            {matches.map((p) => (
              <button
                key={p.userId}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => addPerson(p)}
                className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-sm hover:bg-slate-50"
              >
                <span>
                  <span className="font-medium">{p.name}</span> <span className="text-xs text-slate-500">{p.email}</span>
                </span>
                <span className="truncate text-[11px] text-slate-500">{p.orgs[0]?.name}</span>
              </button>
            ))}
            {EMAIL_RE.test(needle) && !people.some((p) => p.email.toLowerCase() === needle) && (
              <button
                type="button"
                disabled={!typedOk}
                onMouseDown={(e) => e.preventDefault()}
                onClick={addTyped}
                className="w-full px-3 py-1.5 text-left text-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400"
              >
                {typedOk ? `Add ${needle}` : `${needle}: only people from the list (ask a mail administrator)`}
              </button>
            )}
            {!matches.length && !EMAIL_RE.test(needle) && <p className="px-3 py-2 text-xs text-slate-500">No one you can email matches.</p>}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Stock card settings ────────────────────────────────────────────────────

function StockCardForm({
  value,
  onChange,
  canSeeAmounts,
}: {
  value: StockCardReportParams
  onChange: (next: StockCardReportParams) => void
  canSeeAmounts: boolean
}) {
  const columns = value.columns as StockCardColumn[]
  const noValue = !columns.some((c) => STOCK_CARD_VALUE_COLUMNS.includes(c))
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label className="text-xs">Period</Label>
          <Select value={value.period} onValueChange={(v) => onChange({ ...value, period: v as ReportPeriod })}>
            <SelectTrigger className="h-9 w-[190px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {REPORT_PERIODS.map((p) => (
                <SelectItem key={p.value} value={p.value}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {value.period === "CUSTOM" && (
          <>
            <div className="space-y-1">
              <Label className="text-xs">From</Label>
              <Input type="date" className="h-9 w-40" value={value.fromDate ?? ""} onChange={(e) => onChange({ ...value, fromDate: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">To</Label>
              <Input
                type="date"
                className="h-9 w-40"
                min={value.fromDate}
                value={value.toDate ?? ""}
                onChange={(e) => onChange({ ...value, toDate: e.target.value })}
              />
            </div>
          </>
        )}
        <p className="pb-2 text-xs text-slate-500">{REPORT_PERIODS.find((p) => p.value === value.period)?.hint}. Up to 31 days.</p>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {STOCK_CARD_MODE_OPTIONS.map((m) => {
          const disabled = m.value !== "qty" && !canSeeAmounts
          return (
            <button
              key={m.value}
              type="button"
              disabled={disabled}
              onClick={() => onChange({ ...value, mode: m.value })}
              className={`rounded-md border px-3 py-1.5 text-left transition ${
                value.mode === m.value ? "border-emerald-600 bg-emerald-50 ring-1 ring-emerald-600" : "hover:bg-slate-50"
              } ${disabled ? "cursor-not-allowed opacity-40" : ""}`}
            >
              <div className="text-sm font-semibold">{m.label}</div>
              <div className="text-[11px] text-slate-500">{m.hint}</div>
            </button>
          )
        })}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
        {STOCK_CARD_COLUMN_OPTIONS.map((c) => {
          const off = c.money && value.mode === "qty"
          return (
            <label key={c.key} className={`flex items-center gap-2 text-sm ${off ? "cursor-not-allowed opacity-40" : "cursor-pointer"}`} title={off ? "Only with Amount or Both" : c.hint}>
              <Checkbox
                disabled={off}
                checked={columns.includes(c.key) && !off}
                onCheckedChange={(v) => onChange({ ...value, columns: toggleStockCardColumn(columns, c.key, Boolean(v)) })}
              />
              {c.label}
            </label>
          )
        })}
      </div>
      {noValue && <p className="text-xs text-red-600">Choose at least one of Opening, Purchase, Consumption or Closing.</p>}
    </div>
  )
}

// ─── The dialog ─────────────────────────────────────────────────────────────

function Step({ n, title, children, aside }: { n: number; title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="rounded-lg border bg-white p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-700 text-[11px] text-white">{n}</span>
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  )
}

export function PageMailDialog({
  page,
  open,
  onOpenChange,
  initialReport,
  initialParams,
}: {
  page: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Report to start with (e.g. the stock card the user was just looking at). */
  initialReport?: string
  /** Report settings to start with; merged over the report's defaults. */
  initialParams?: Partial<StockCardReportParams>
}) {
  const [data, setData] = useState<PageMailData | null>(null)
  const [loadError, setLoadError] = useState("")
  const [reportKey, setReportKey] = useState(NO_REPORT)
  const [params, setParams] = useState<StockCardReportParams | null>(null)
  const [recipients, setRecipients] = useState<Recipients>(emptyRecipients())
  const [showCc, setShowCc] = useState(false)
  const [templateId, setTemplateId] = useState<string>("")
  const [subject, setSubject] = useState("")
  const [body, setBody] = useState("")
  const [preview, setPreview] = useState<{ html: string; subject: string } | null>(null)
  const [built, setBuilt] = useState<BuiltReport | null>(null)
  const [busy, setBusy] = useState<"" | "build" | "download" | "send" | "schedule">("")
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [frequency, setFrequency] = useState<"DAILY" | "WEEKLY" | "MONTHLY">("DAILY")
  const [weekday, setWeekday] = useState(1)
  const [monthDay, setMonthDay] = useState(1)
  const [done, setDone] = useState<string>("")

  const report = data?.reports?.find((r) => r.key === reportKey) ?? null
  const templates = data?.templates ?? []
  const people = data?.people ?? []

  const applyTemplate = useCallback(
    (id: string | null) => {
      const t = templates.find((x) => x.id === id)
      setTemplateId(t?.id ?? "")
      if (t) {
        setSubject(t.subject)
        setBody(t.body)
      }
    },
    [templates]
  )

  const chooseReport = useCallback(
    (key: string, d: PageMailData, overrides?: Partial<StockCardReportParams>) => {
      setReportKey(key)
      setBuilt(null)
      const r = d.reports?.find((x) => x.key === key)
      const tplId = r ? r.templateId : d.plain?.templateId ?? null
      const t = d.templates?.find((x) => x.id === tplId)
      setTemplateId(t?.id ?? "")
      setSubject(t?.subject ?? "")
      setBody(t?.body ?? "")
      if (r) {
        setParams({ ...r.defaultParams, ...(overrides ?? {}) })
        setRecipients(cloneRecipients(r.defaults))
        setShowCc(r.defaults.cc.userIds.length + r.defaults.cc.emails.length + r.defaults.bcc.userIds.length + r.defaults.bcc.emails.length > 0)
      } else {
        setParams(null)
        setRecipients(emptyRecipients())
      }
    },
    []
  )

  // Load when opened.
  useEffect(() => {
    if (!open) return
    let alive = true
    setData(null)
    setLoadError("")
    setDone("")
    setScheduleOpen(false)
    api<PageMailData>("GET", undefined, `?page=${encodeURIComponent(page)}&full=1`)
      .then((d) => {
        if (!alive) return
        setData(d)
        const start = initialReport && d.reports?.some((r) => r.key === initialReport) ? initialReport : d.reports?.[0]?.key ?? NO_REPORT
        chooseReport(start, d, start === initialReport ? initialParams : undefined)
      })
      .catch((e) => alive && setLoadError(e.message))
    return () => {
      alive = false
    }
    // initialParams is read once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, page])

  // Live preview.
  const firstTo = recipients.to.userIds[0]
  const toCount = recipients.to.userIds.length + recipients.to.emails.length
  const paramsKey = JSON.stringify(params)
  const previewSeq = useRef(0)
  useEffect(() => {
    if (!open || !data?.enabled || (!subject && !body)) return
    const seq = ++previewSeq.current
    const t = setTimeout(() => {
      api<{ html: string; subject: string }>("POST", {
        action: "PREVIEW",
        mail: { page, reportKey: report ? report.key : undefined, params: params ?? undefined, subject, body, toUserId: firstTo, toCount },
      })
        .then((p) => seq === previewSeq.current && setPreview(p))
        .catch(() => undefined)
    }, 450)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, data?.enabled, subject, body, reportKey, paramsKey, firstTo, toCount])

  // A built report is stale once its settings change.
  useEffect(() => setBuilt((b) => (b && b.key === `${reportKey}:${paramsKey}` ? b : null)), [reportKey, paramsKey])

  const allowTyped = report ? report.canSendToAddresses : Boolean(data?.plain?.canSendToAddresses)
  const presetEmails = useMemo(
    () => new Set(report ? [...report.defaults.to.emails, ...report.defaults.cc.emails, ...report.defaults.bcc.emails] : []),
    [report]
  )
  const total = (["to", "cc", "bcc"] as Field[]).reduce((n, f) => n + recipients[f].userIds.length + recipients[f].emails.length, 0)
  const max = data?.maxRecipients ?? 50
  const paramError =
    report && params
      ? !params.columns.some((c) => STOCK_CARD_VALUE_COLUMNS.includes(c as StockCardColumn))
        ? "Choose a value column."
        : params.period === "CUSTOM" && (!params.fromDate || (params.toDate && params.toDate < params.fromDate))
          ? "Check the dates."
          : ""
      : ""
  const formError = !toCount ? "Add at least one person in To." : total > max ? `At most ${max} addresses.` : !subject.trim() || !body.trim() ? "Write a subject and a message." : paramError
  const canSchedule = report ? report.allowSchedule : Boolean(data?.plain?.allowSchedule)
  const scheduleBlock = !canSchedule
    ? report
      ? "Scheduling is off for this report (Mail Center → Page buttons)."
      : "Only mail administrators can schedule an email without a report."
    : params?.period === "CUSTOM"
      ? "A schedule needs a moving period (Yesterday, Last 7 days…), not chosen dates."
      : ""

  const mailBody = () => ({
    page,
    reportKey: report ? report.key : undefined,
    params: params ?? undefined,
    templateId: templateId || undefined,
    subject,
    body,
    recipients,
  })

  const build = async () => {
    if (!report) return
    setBusy("build")
    try {
      const res = await api<Omit<BuiltReport, "key">>("POST", { action: "BUILD", report: { page, reportKey: report.key, params } })
      setBuilt({ ...res, key: `${reportKey}:${paramsKey}` })
    } catch (e: any) {
      toast({ title: "Could not build the report", description: e.message, variant: "destructive" })
    } finally {
      setBusy("")
    }
  }

  const download = async () => {
    if (!report) return
    setBusy("download")
    try {
      const q = new URLSearchParams({ page, report: report.key, params: JSON.stringify(params) })
      const res = await fetch(`/api/v1/platform/mail-module?${q}`, { credentials: "include" })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        throw new Error(d.detail || `HTTP ${res.status}`)
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1] || "report.xlsx"
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement("a")
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (e: any) {
      toast({ title: "Download failed", description: e.message, variant: "destructive" })
    } finally {
      setBusy("")
    }
  }

  const send = async () => {
    setBusy("send")
    try {
      const res = await api<{ status: string; recipients: number; attachments: string[]; error?: string }>("POST", { action: "SEND", mail: mailBody() })
      if (res.status === "SENT") {
        setDone(`Sent to ${res.recipients} ${res.recipients === 1 ? "address" : "addresses"}${res.attachments.length ? ` with ${res.attachments.join(", ")}` : ""}.`)
        toast({ title: "Email sent", description: `${res.recipients} ${res.recipients === 1 ? "address" : "addresses"}` })
      } else if (res.status === "NOT_CONFIGURED") {
        toast({ title: "No mail server", description: "Set one up in Mail Center → Servers & log first.", variant: "destructive" })
      } else {
        toast({ title: "Email failed", description: res.error || res.status, variant: "destructive" })
      }
    } catch (e: any) {
      toast({ title: "Email failed", description: e.message, variant: "destructive" })
    } finally {
      setBusy("")
    }
  }

  const schedule = async () => {
    setBusy("schedule")
    try {
      const res = await api<{ name: string }>("POST", {
        action: "SCHEDULE",
        mail: { ...mailBody(), frequency, weekday: frequency === "WEEKLY" ? weekday : undefined, monthDay: frequency === "MONTHLY" ? monthDay : undefined },
      })
      setDone(`Schedule "${res.name}" is waiting for approval in Mail Center → Automations. Nothing is sent until it is approved.`)
      setScheduleOpen(false)
      toast({ title: "Schedule requested", description: "It starts once an approver switches it on." })
    } catch (e: any) {
      toast({ title: "Could not schedule", description: e.message, variant: "destructive" })
    } finally {
      setBusy("")
    }
  }

  const setField = (f: Field) => (v: AddressSet) => setRecipients((r) => ({ ...r, [f]: v }))
  const periodText =
    params && data?.today
      ? (() => {
          const p = REPORT_PERIODS.find((x) => x.value === params.period)
          return params.period === "CUSTOM" ? `${params.fromDate || "?"}${params.toDate && params.toDate !== params.fromDate ? ` to ${params.toDate}` : ""}` : p?.label
        })()
      : ""

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[96vh] max-h-[96vh] w-[98vw] max-w-[98vw] flex-col gap-3 overflow-hidden bg-slate-50 p-5 sm:max-w-[98vw]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-emerald-700" /> Email from {data?.page.label ?? "this page"}
          </DialogTitle>
          <DialogDescription>Pick a report, choose who gets it, check the message and the attachment, then send it or schedule it.</DialogDescription>
        </DialogHeader>

        {loadError && (
          <Alert variant="destructive">
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        )}
        {!data && !loadError && (
          <div className="flex items-center justify-center py-16 text-sm text-slate-500">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
          </div>
        )}
        {data && (!data.enabled || !data.canSend) && (
          <Alert>
            <AlertDescription>
              {!data.enabled ? "Email is switched off on this page. A mail administrator can turn it on in Mail Center → Page buttons." : "You do not have permission to send email."}
            </AlertDescription>
          </Alert>
        )}

        {data?.enabled && data.canSend && (
          <>
            {done && (
              <Alert className="border-emerald-200 bg-emerald-50">
                <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                <AlertDescription className="text-emerald-900">{done}</AlertDescription>
              </Alert>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
              <div className="space-y-3">
                <Step n={1} title="Report">
                  <Select value={reportKey} onValueChange={(v) => chooseReport(v, data)}>
                    <SelectTrigger className="h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(data.reports ?? []).map((r) => (
                        <SelectItem key={r.key} value={r.key}>
                          {r.label}
                        </SelectItem>
                      ))}
                      <SelectItem value={NO_REPORT}>No report, just an email</SelectItem>
                    </SelectContent>
                  </Select>
                  {report && <p className="mt-1.5 text-xs text-slate-500">{report.description}</p>}
                  {report?.form === "stock_card" && params && (
                    <div className="mt-3 border-t pt-3">
                      <StockCardForm value={params} onChange={setParams} canSeeAmounts={report.canSeeAmounts} />
                    </div>
                  )}
                </Step>

                <Step
                  n={2}
                  title="Recipients"
                  aside={
                    <span className={`text-xs ${total > max ? "text-red-600" : "text-slate-500"}`}>
                      {total}/{max}
                      {!showCc && (
                        <button type="button" className="ml-3 font-medium text-emerald-700 hover:underline" onClick={() => setShowCc(true)}>
                          CC / BCC
                        </button>
                      )}
                    </span>
                  }
                >
                  <div className="space-y-2">
                    <RecipientField label="To" value={recipients.to} onChange={setField("to")} people={people} allowTyped={allowTyped} presetEmails={presetEmails} />
                    {showCc && (
                      <>
                        <RecipientField label="CC" value={recipients.cc} onChange={setField("cc")} people={people} allowTyped={allowTyped} presetEmails={presetEmails} />
                        <RecipientField label="BCC" value={recipients.bcc} onChange={setField("bcc")} people={people} allowTyped={allowTyped} presetEmails={presetEmails} />
                      </>
                    )}
                  </div>
                  <p className="mt-2 text-[11px] text-slate-500">
                    One email: everyone in To and CC sees each other; BCC is hidden. Only people you are allowed to email are listed.
                  </p>
                </Step>

                <Step
                  n={3}
                  title="Message"
                  aside={
                    <Select value={templateId || "custom"} onValueChange={(v) => (v === "custom" ? setTemplateId("") : applyTemplate(v))}>
                      <SelectTrigger className="h-8 w-[230px] text-xs">
                        <SelectValue placeholder="Template" />
                      </SelectTrigger>
                      <SelectContent>
                        {templates.map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            {t.name}
                          </SelectItem>
                        ))}
                        <SelectItem value="custom">Own text (no template)</SelectItem>
                      </SelectContent>
                    </Select>
                  }
                >
                  <div className="space-y-2">
                    <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" maxLength={300} />
                    <Textarea value={body} onChange={(e) => setBody(e.target.value)} className="min-h-[190px] font-mono text-[13px]" maxLength={20000} />
                    <p className="text-[11px] text-slate-500">
                      Add your own lines anywhere. **bold**, lines starting with "- " make a list. {"{{report_period}}"}, {"{{report_summary}}"} and the like are
                      filled in when it is sent.
                    </p>
                  </div>
                </Step>

                <Step n={4} title="Attachments">
                  {!report ? (
                    <p className="text-sm text-slate-500">No attachment. Choose a report in step 1 to attach one.</p>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-3 rounded-md border bg-slate-50 px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <FileSpreadsheet className="h-5 w-5 shrink-0 text-emerald-700" />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">{built ? built.attachments[0]?.filename : `${report.label} (Excel)`}</div>
                            <div className="text-xs text-slate-500">
                              {built
                                ? `${fmtSize(built.attachments[0]?.size ?? 0)} · ${built.fromDate === built.toDate ? built.fromDate : `${built.fromDate} to ${built.toDate}`}`
                                : `${periodText} · built fresh when sent`}
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 gap-1.5">
                          <Button size="sm" variant="outline" className="h-8" disabled={busy !== "" || Boolean(paramError)} onClick={build}>
                            {busy === "build" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : built ? <RefreshCw className="mr-1 h-3.5 w-3.5" /> : <Eye className="mr-1 h-3.5 w-3.5" />}
                            {built ? "Rebuild" : "Check"}
                          </Button>
                          <Button size="sm" variant="outline" className="h-8" disabled={busy !== "" || Boolean(paramError)} onClick={download}>
                            {busy === "download" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />}
                            Download
                          </Button>
                        </div>
                      </div>
                      {built && (
                        <table className="w-full text-xs">
                          <tbody>
                            {built.summary.map(([k, v]) => (
                              <tr key={k} className="border-b last:border-0">
                                <td className="py-1 text-slate-500">{k}</td>
                                <td className="py-1 text-right font-medium">{v}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )}
                </Step>
              </div>

              <div className="flex flex-col gap-2 lg:sticky lg:top-0 lg:h-[calc(96vh-200px)] lg:self-start">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold uppercase tracking-wide text-slate-500">Preview</Label>
                  {report && (
                    <span className="flex items-center gap-1 text-xs text-slate-500">
                      <Paperclip className="h-3 w-3" /> {built?.attachments[0]?.filename ?? `${report.label}.xlsx`}
                    </span>
                  )}
                </div>
                <div className="rounded-md border bg-white px-3 py-2 text-sm">
                  <span className="text-slate-500">Subject: </span>
                  <span className="font-medium">{preview?.subject ?? subject}</span>
                </div>
                <iframe title="Email preview" sandbox="" srcDoc={preview?.html ?? ""} className="h-[70vh] w-full flex-1 rounded-md border bg-white lg:h-auto" />
              </div>
            </div>
            </div>

            {scheduleOpen && (
              <div className="flex flex-wrap items-end gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <div className="space-y-1">
                  <Label className="text-xs">How often</Label>
                  <Select value={frequency} onValueChange={(v) => setFrequency(v as typeof frequency)}>
                    <SelectTrigger className="h-9 w-[150px] bg-white">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="DAILY">Every day</SelectItem>
                      <SelectItem value="WEEKLY">Every week</SelectItem>
                      <SelectItem value="MONTHLY">Every month</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {frequency === "WEEKLY" && (
                  <div className="space-y-1">
                    <Label className="text-xs">On</Label>
                    <Select value={String(weekday)} onValueChange={(v) => setWeekday(Number(v))}>
                      <SelectTrigger className="h-9 w-[150px] bg-white">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {WEEKDAYS.map((d, i) => (
                          <SelectItem key={d} value={String(i + 1)}>
                            {d}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {frequency === "MONTHLY" && (
                  <div className="space-y-1">
                    <Label className="text-xs">Day of month</Label>
                    <Input type="number" min={1} max={31} className="h-9 w-24 bg-white" value={monthDay} onChange={(e) => setMonthDay(Math.min(31, Math.max(1, Number(e.target.value) || 1)))} />
                  </div>
                )}
                <p className="flex-1 pb-2 text-xs text-amber-900">
                  Sent at 9:00 AM IST with the report for {periodText?.toLowerCase()}, built fresh each time. It waits for approval in Mail Center → Automations.
                </p>
                <Button size="sm" disabled={busy !== "" || Boolean(formError)} onClick={schedule} className="bg-amber-600 text-white hover:bg-amber-700">
                  {busy === "schedule" && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                  Request schedule
                </Button>
              </div>
            )}

            <DialogFooter className="items-center gap-2 sm:justify-between">
              <p className="text-xs text-red-600">{formError}</p>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={busy !== "" || Boolean(scheduleBlock)}
                  title={scheduleBlock || "Send this email on a schedule"}
                  onClick={() => setScheduleOpen((v) => !v)}
                >
                  <CalendarClock className="mr-1.5 h-4 w-4" /> Schedule…
                </Button>
                <Button onClick={send} disabled={busy !== "" || Boolean(formError)} className="bg-emerald-700 text-white hover:bg-emerald-800">
                  {busy === "send" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />}
                  Send now
                </Button>
              </div>
            </DialogFooter>
            {scheduleBlock && <p className="text-right text-[11px] text-slate-500">{scheduleBlock}</p>}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Shows the email button only where Mail Center switched it on and the person may send. */
export function usePageMailAvailable(page: string): boolean {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let alive = true
    api<PageMailData>("GET", undefined, `?page=${encodeURIComponent(page)}`)
      .then((d) => alive && setAvailable(d.enabled && d.canSend))
      .catch(() => alive && setAvailable(false))
    return () => {
      alive = false
    }
  }, [page])
  return available
}

export function PageMailButton({
  page,
  label = "Email",
  size = "sm",
  variant = "outline",
  className,
  initialReport,
  initialParams,
}: {
  page: string
  label?: string
  size?: "sm" | "default"
  variant?: "outline" | "default" | "secondary" | "ghost"
  className?: string
  initialReport?: string
  initialParams?: Partial<StockCardReportParams>
}) {
  const available = usePageMailAvailable(page)
  const [open, setOpen] = useState(false)
  if (!available) return null
  return (
    <>
      <Button size={size} variant={variant} className={className} onClick={() => setOpen(true)}>
        <Mail className="mr-1.5 h-4 w-4" /> {label}
      </Button>
      <PageMailDialog page={page} open={open} onOpenChange={setOpen} initialReport={initialReport} initialParams={initialParams} />
    </>
  )
}
