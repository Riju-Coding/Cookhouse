"use client"

import type React from "react"
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertTriangle,
  Bold,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  FileText,
  FlaskConical,
  LayoutGrid,
  Link2,
  List,
  ListChecks,
  Loader2,
  Mail,
  MousePointerClick,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  Users,
  Workflow,
  XCircle,
  Zap,
} from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { MailSettings } from "@/components/admin/mail-settings"
import { PageButtonsSettings } from "@/components/mail/page-buttons-settings"
import { mailPage, mailReport } from "@/src/core/notify/mail-pages"

// ─── Types (as the API returns them) ────────────────────────────────────────

type OrgType = "PLATFORM_OPERATOR" | "VENDOR" | "CLIENT"

interface Person {
  userId: string
  name: string
  email: string
  lastLoginAt: string | null
  isTester: boolean
  orgs: Array<{ id: string; name: string; type: OrgType; roles: string[] }>
}

interface Template {
  id: string
  name: string
  category: Category
  subject: string
  body: string
  systemKey: string | null
  scope: "PLATFORM" | "ORG"
  placeholders: string[]
  canEdit: boolean
  updatedAt: string
}

interface MailList {
  id: string
  name: string
  userIds: string[]
  emails: string[]
  updatedAt: string
}

type Audience =
  | { kind: "TRIGGER_USER" }
  | { kind: "TESTERS" }
  | { kind: "LIST"; listId: string }
  | { kind: "USERS"; userIds: string[] }
  /** A schedule made with a page's email button. */
  | { kind: "ADDRESSES"; to: AddressSet; cc: AddressSet; bcc: AddressSet }

interface AddressSet {
  userIds: string[]
  emails: string[]
}

type TriggerType = "USER_CREATED" | "TESTING_ROUND_STARTED" | "SCHEDULE"

interface TriggerConfig {
  orgTypes?: OrgType[]
  frequency?: "DAILY" | "WEEKLY" | "MONTHLY"
  weekday?: number
  monthDay?: number
}

interface Automation {
  id: string
  name: string
  trigger_type: TriggerType
  trigger_config: TriggerConfig
  template_id: string
  template_name: string
  audience: Audience
  status: "PENDING_APPROVAL" | "ACTIVE" | "PAUSED" | "REJECTED"
  self_approved: boolean
  decision_note: string | null
  approved_at: string | null
  last_run_at: string | null
  last_run_status: string | null
  run_count: number
  requested_by: string | null
  requested_by_id: string | null
  approved_by: string | null
  page_key: string | null
  report_key: string | null
}

interface Batch {
  id: string
  source: "COMPOSE" | "AUTOMATION" | "PAGE"
  page_key: string | null
  report_key: string | null
  subject: string
  recipient_count: number
  sent_count: number
  failed_count: number
  created_at: string
  sent_by: string | null
  automation: string | null
  template: string | null
}

interface Variable {
  key: string
  label: string
  group: string
  example: string
}

interface CenterData {
  me: { canSend: boolean; canManage: boolean; canApprove: boolean; userId: string; orgType: OrgType; orgName: string }
  limits: { perSend: number; perDay: number | null }
  people: Person[]
  templates: Template[]
  lists: MailList[]
  automations: Automation[]
  batches: Batch[]
  variables: Variable[]
  release: { number: string; title: string; testingUrl: string | null; status: string } | null
}

type Category = "ONBOARDING" | "TESTING" | "NOTICE" | "REMINDER" | "REPORT" | "OTHER"

const CATEGORY_LABEL: Record<Category, string> = {
  ONBOARDING: "Onboarding",
  TESTING: "Testing",
  NOTICE: "Notice",
  REMINDER: "Reminder",
  REPORT: "Report",
  OTHER: "Other",
}

const CATEGORY_TONE: Record<Category, string> = {
  ONBOARDING: "bg-emerald-50 text-emerald-700 border-emerald-200",
  TESTING: "bg-violet-50 text-violet-700 border-violet-200",
  NOTICE: "bg-sky-50 text-sky-700 border-sky-200",
  REMINDER: "bg-amber-50 text-amber-700 border-amber-200",
  REPORT: "bg-teal-50 text-teal-700 border-teal-200",
  OTHER: "bg-slate-50 text-slate-700 border-slate-200",
}

const ORG_TYPE_LABEL: Record<OrgType, string> = { PLATFORM_OPERATOR: "INhouseFM", VENDOR: "Vendor", CLIENT: "Company" }

const STATUS_LABEL: Record<Automation["status"], string> = {
  PENDING_APPROVAL: "Waiting for approval",
  ACTIVE: "On",
  PAUSED: "Paused",
  REJECTED: "Rejected",
}

const STATUS_TONE: Record<Automation["status"], string> = {
  PENDING_APPROVAL: "bg-amber-100 text-amber-800 border-amber-200",
  ACTIVE: "bg-emerald-100 text-emerald-800 border-emerald-200",
  PAUSED: "bg-slate-100 text-slate-700 border-slate-200",
  REJECTED: "bg-rose-100 text-rose-700 border-rose-200",
}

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
  const res = await fetch(`/api/v1/platform/mail-center${query}`, {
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

const fmtTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
    : "—"

function primaryOrg(p: Person) {
  return p.orgs[0]
}

function describeTrigger(a: { trigger_type: TriggerType; trigger_config: TriggerConfig }): string {
  if (a.trigger_type === "USER_CREATED") {
    const types = a.trigger_config.orgTypes ?? []
    return types.length ? `When a ${types.map((t) => ORG_TYPE_LABEL[t]).join(" / ")} user first gets access` : "When anyone first gets access"
  }
  if (a.trigger_type === "TESTING_ROUND_STARTED") return "When a testing round starts"
  const c = a.trigger_config
  if (c.frequency === "WEEKLY") return `Every ${WEEKDAYS[(c.weekday ?? 1) - 1]} at 9:00 IST`
  if (c.frequency === "MONTHLY") return `Monthly on day ${c.monthDay ?? 1} at 9:00 IST`
  return "Every day at 9:00 IST"
}

function describeAudience(a: Audience, lists: MailList[], people: Person[]): string {
  if (a.kind === "TRIGGER_USER") return "The new user"
  if (a.kind === "TESTERS") return "Everyone who can test releases"
  if (a.kind === "LIST") return `List: ${lists.find((l) => l.id === a.listId)?.name ?? "(removed)"}`
  if (a.kind === "ADDRESSES") {
    const n = (s: AddressSet | undefined) => (s?.userIds.length ?? 0) + (s?.emails.length ?? 0)
    const named = (a.to?.userIds ?? []).map((id) => people.find((p) => p.userId === id)?.name).filter(Boolean)
    const to = named.length && named.length === n(a.to) && named.length <= 3 ? named.join(", ") : `${n(a.to)} in To`
    return [to, n(a.cc) ? `${n(a.cc)} CC` : "", n(a.bcc) ? `${n(a.bcc)} BCC` : ""].filter(Boolean).join(" · ")
  }
  const names = a.userIds.map((id) => people.find((p) => p.userId === id)?.name).filter(Boolean)
  return names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} +${names.length - 3}`
}

// ─── People picker ──────────────────────────────────────────────────────────

function PeoplePicker({
  people,
  selected,
  onChange,
  height = "h-[360px]",
}: {
  people: Person[]
  selected: Set<string>
  onChange: (next: Set<string>) => void
  height?: string
}) {
  const [q, setQ] = useState("")
  const [org, setOrg] = useState("all")
  const [quick, setQuick] = useState<"all" | "never" | "testers" | "selected">("all")

  const orgs = useMemo(() => {
    const m = new Map<string, { name: string; type: OrgType; n: number }>()
    for (const p of people) for (const o of p.orgs) m.set(o.id, { name: o.name, type: o.type, n: (m.get(o.id)?.n ?? 0) + 1 })
    return [...m.entries()].sort((a, b) => a[1].type.localeCompare(b[1].type) || a[1].name.localeCompare(b[1].name))
  }, [people])

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return people.filter((p) => {
      if (org !== "all" && !p.orgs.some((o) => o.id === org)) return false
      if (quick === "never" && p.lastLoginAt) return false
      if (quick === "testers" && !p.isTester) return false
      if (quick === "selected" && !selected.has(p.userId)) return false
      if (!needle) return true
      return (
        p.name.toLowerCase().includes(needle) ||
        p.email.toLowerCase().includes(needle) ||
        p.orgs.some((o) => o.name.toLowerCase().includes(needle) || o.roles.some((r) => r.toLowerCase().includes(needle)))
      )
    })
  }, [people, q, org, quick, selected])

  const toggle = (id: string) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onChange(next)
  }
  const allShownSelected = shown.length > 0 && shown.every((p) => selected.has(p.userId))

  return (
    <div className="space-y-2">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email, company or role" className="h-9" />
      <div className="flex flex-wrap gap-2">
        <Select value={org} onValueChange={setOrg}>
          <SelectTrigger className="h-8 w-[200px] text-xs">
            <SelectValue placeholder="Organisation" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All organisations</SelectItem>
            {orgs.map(([id, o]) => (
              <SelectItem key={id} value={id}>
                {o.name} · {ORG_TYPE_LABEL[o.type]} ({o.n})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex rounded-md border bg-white p-0.5 text-xs">
          {(
            [
              ["all", "All"],
              ["never", "Never signed in"],
              ["testers", "Testers"],
              ["selected", `Chosen (${selected.size})`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setQuick(k)}
              className={`rounded px-2 py-1 ${quick === k ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>
          {shown.length} shown · {selected.size} chosen
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            className="text-indigo-600 hover:underline disabled:text-slate-300"
            disabled={!shown.length}
            onClick={() => {
              const next = new Set(selected)
              for (const p of shown) allShownSelected ? next.delete(p.userId) : next.add(p.userId)
              onChange(next)
            }}
          >
            {allShownSelected ? "Unchoose shown" : "Choose all shown"}
          </button>
          {selected.size > 0 && (
            <button type="button" className="text-slate-500 hover:underline" onClick={() => onChange(new Set())}>
              Clear
            </button>
          )}
        </div>
      </div>
      <div className={`${height} overflow-y-auto rounded-md border bg-white`}>
        {shown.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">No one matches.</p>
        ) : (
          shown.map((p) => {
            const o = primaryOrg(p)
            return (
              <label
                key={p.userId}
                className={`flex cursor-pointer items-start gap-3 border-b px-3 py-2 last:border-b-0 hover:bg-slate-50 ${selected.has(p.userId) ? "bg-indigo-50/60" : ""}`}
              >
                <Checkbox checked={selected.has(p.userId)} onCheckedChange={() => toggle(p.userId)} className="mt-0.5" />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-slate-900">{p.name}</span>
                    {!p.lastLoginAt && (
                      <Badge variant="outline" className="h-4 border-amber-200 bg-amber-50 px-1 text-[10px] text-amber-700">
                        never signed in
                      </Badge>
                    )}
                    {p.isTester && (
                      <Badge variant="outline" className="h-4 border-violet-200 bg-violet-50 px-1 text-[10px] text-violet-700">
                        tester
                      </Badge>
                    )}
                  </span>
                  <span className="block truncate text-xs text-slate-500">{p.email}</span>
                  {o && (
                    <span className="block truncate text-[11px] text-slate-400">
                      {o.name} · {o.roles[0] ?? ORG_TYPE_LABEL[o.type]}
                      {p.orgs.length > 1 ? ` · +${p.orgs.length - 1} more` : ""}
                    </span>
                  )}
                </span>
              </label>
            )
          })
        )}
      </div>
    </div>
  )
}

// ─── Body editor with toolbar and placeholders ──────────────────────────────

function BodyEditor({
  value,
  onChange,
  variables,
  minHeight = "min-h-[260px]",
}: {
  value: string
  onChange: (v: string) => void
  variables: Variable[]
  minHeight?: string
}) {
  const ref = useRef<HTMLTextAreaElement>(null)

  const insert = (before: string, after = "", placeholder = "") => {
    const el = ref.current
    const start = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? value.length
    const chosen = value.slice(start, end) || placeholder
    const next = value.slice(0, start) + before + chosen + after + value.slice(end)
    onChange(next)
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      const pos = start + before.length
      el.setSelectionRange(pos, pos + chosen.length)
    })
  }
  const insertBlock = (text: string) => {
    const el = ref.current
    const start = el?.selectionStart ?? value.length
    const prefix = start > 0 && value[start - 1] !== "\n" ? "\n\n" : start > 1 && value[start - 2] !== "\n" ? "\n" : ""
    onChange(value.slice(0, start) + prefix + text + "\n\n" + value.slice(start))
    requestAnimationFrame(() => el?.focus())
  }

  const groups = useMemo(() => {
    const m = new Map<string, Variable[]>()
    for (const v of variables) m.set(v.group, [...(m.get(v.group) ?? []), v])
    return [...m.entries()]
  }, [variables])

  return (
    <div className="rounded-md border bg-white">
      <div className="flex flex-wrap items-center gap-1 border-b bg-slate-50 px-2 py-1.5">
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2" title="Bold" onClick={() => insert("**", "**", "bold text")}>
          <Bold className="h-3.5 w-3.5" />
        </Button>
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2" title="Bulleted list" onClick={() => insertBlock("- First point\n- Second point")}>
          <List className="h-3.5 w-3.5" />
        </Button>
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2" title="Link" onClick={() => insert("[", "]({{live_link}})", "link text")}>
          <Link2 className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          title="Button"
          onClick={() => insertBlock("[[Open Cookhouse Admin|{{login_link}}]]")}
        >
          <MousePointerClick className="mr-1 h-3.5 w-3.5" /> Button
        </Button>
        <div className="mx-1 h-4 w-px bg-slate-200" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs">
              {"{ }"} Insert placeholder <ChevronDown className="ml-1 h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-[360px] w-72 overflow-y-auto">
            {groups.map(([group, vars], i) => (
              <div key={group}>
                {i > 0 && <DropdownMenuSeparator />}
                <DropdownMenuLabel className="text-xs text-slate-500">{group}</DropdownMenuLabel>
                {vars.map((v) => (
                  <DropdownMenuItem key={v.key} onSelect={() => insert(`{{${v.key}}}`)} className="flex flex-col items-start gap-0">
                    <span className="text-xs font-medium">{v.label}</span>
                    <span className="font-mono text-[10px] text-slate-500">{`{{${v.key}}}`}</span>
                  </DropdownMenuItem>
                ))}
              </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Textarea
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${minHeight} resize-y rounded-none border-0 font-mono text-[13px] leading-relaxed focus-visible:ring-0`}
        placeholder="Write the email. A blank line starts a new paragraph."
      />
      <p className="border-t bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500">
        **bold** · lines starting with “- ” become a list · [text](link) · [[Button text|link]] on its own line · {"{{placeholders}}"} are filled for each person
      </p>
    </div>
  )
}

// ─── Live preview ───────────────────────────────────────────────────────────

function usePreview(subject: string, body: string, userId: string | undefined, enabled: boolean) {
  const [preview, setPreview] = useState<{ subject: string; html: string; unknown: string[]; recipient: string | null } | null>(null)
  const [error, setError] = useState("")
  useEffect(() => {
    if (!enabled || (!subject && !body)) {
      setPreview(null)
      return
    }
    const t = setTimeout(async () => {
      try {
        setPreview(await api("POST", { action: "PREVIEW", mail: { subject, body, userId } }))
        setError("")
      } catch (e: any) {
        setError(e.message)
      }
    }, 450)
    return () => clearTimeout(t)
  }, [subject, body, userId, enabled])
  return { preview, error }
}

function PreviewPane({
  preview,
  error,
  note,
}: {
  preview: { subject: string; html: string; unknown: string[]; recipient: string | null } | null
  error: string
  note?: string
}) {
  return (
    <div className="overflow-hidden rounded-md border bg-slate-100">
      <div className="flex items-center justify-between gap-2 border-b bg-white px-3 py-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-slate-400">
            <Eye className="h-3 w-3" /> Preview {preview?.recipient ? `as ${preview.recipient}` : "with example values"}
          </p>
          <p className="truncate text-sm font-semibold text-slate-900">{preview?.subject || "(no subject)"}</p>
        </div>
      </div>
      {error && <p className="bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>}
      {preview?.unknown.length ? (
        <p className="bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Unknown placeholder{preview.unknown.length > 1 ? "s" : ""}: {preview.unknown.map((k) => `{{${k}}}`).join(", ")}. They will be empty.
        </p>
      ) : null}
      {preview ? (
        <iframe title="Email preview" sandbox="" srcDoc={preview.html} className="h-[420px] w-full bg-white" />
      ) : (
        <p className="p-10 text-center text-sm text-slate-500">Start writing to see the email.</p>
      )}
      {note && <p className="border-t bg-white px-3 py-1.5 text-[11px] text-slate-500">{note}</p>}
    </div>
  )
}

// ─── Main ───────────────────────────────────────────────────────────────────

interface TemplateForm {
  id?: string
  name: string
  category: Category
  scope: "PLATFORM" | "ORG"
  subject: string
  body: string
}

interface AutomationForm {
  id?: string
  name: string
  triggerType: TriggerType
  orgTypes: OrgType[]
  frequency: "DAILY" | "WEEKLY" | "MONTHLY"
  weekday: number
  monthDay: number
  templateId: string
  audienceKind: Exclude<Audience["kind"], "ADDRESSES">
  listId: string
  userIds: Set<string>
}

interface ListForm {
  id?: string
  name: string
  userIds: Set<string>
  emails: string
}

export function MailCenter() {
  const [data, setData] = useState<CenterData | null>(null)
  const [loadError, setLoadError] = useState("")
  const [refreshing, setRefreshing] = useState(false)
  const [tab, setTab] = useState("compose")
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  // Compose
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [chosenLists, setChosenLists] = useState<Set<string>>(new Set())
  const [extraEmails, setExtraEmails] = useState("")
  const [templateId, setTemplateId] = useState<string>("")
  const [subject, setSubject] = useState("")
  const [body, setBody] = useState("")
  const [confirmSend, setConfirmSend] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendResult, setSendResult] = useState<{ sent: number; failed: number; skipped: number; failures: Array<{ email: string; error: string }> } | null>(null)
  const appliedQuery = useRef(false)

  // Dialogs
  const [templateForm, setTemplateForm] = useState<TemplateForm | null>(null)
  const [automationForm, setAutomationForm] = useState<AutomationForm | null>(null)
  const [listForm, setListForm] = useState<ListForm | null>(null)
  const [dialogError, setDialogError] = useState("")
  const [saving, setSaving] = useState(false)
  const [rejecting, setRejecting] = useState<Automation | null>(null)
  const [rejectNote, setRejectNote] = useState("")
  const [confirmDelete, setConfirmDelete] = useState<{ title: string; body: unknown; message: string } | null>(null)
  const [openBatch, setOpenBatch] = useState<string | null>(null)
  const [batchRows, setBatchRows] = useState<Record<string, Array<{ id: string; recipients: string[]; status: string; error: string | null }>>>({})

  const load = useCallback(async () => {
    setRefreshing(true)
    try {
      setData(await api<CenterData>("GET"))
      setLoadError("")
    } catch (e: any) {
      setLoadError(e.message || "Could not load the Mail Center.")
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const applyTemplate = useCallback((t: Template) => {
    setTemplateId(t.id)
    setSubject(t.subject)
    setBody(t.body)
    setTab("compose")
  }, [])

  // Links from other pages: ?compose=tester_invite (DevOps), ?compose=onboarding&user=<id>.
  useEffect(() => {
    if (!data || appliedQuery.current || typeof window === "undefined") return
    appliedQuery.current = true
    const sp = new URLSearchParams(window.location.search)
    const key = sp.get("compose")
    if (!key) return
    const t = data.templates.find((x) => x.systemKey === key)
    if (t) applyTemplate(t)
    if (key === "tester_invite") setSelected(new Set(data.people.filter((p) => p.isTester).map((p) => p.userId)))
    const user = sp.get("user")
    if (user && data.people.some((p) => p.userId === user)) setSelected(new Set([user]))
  }, [data, applyTemplate])

  const firstRecipient = useMemo(() => [...selected][0], [selected])
  const { preview, error: previewError } = usePreview(subject, body, firstRecipient, tab === "compose" && Boolean(data?.me.canSend))

  const templateDialogPreview = usePreview(templateForm?.subject ?? "", templateForm?.body ?? "", undefined, Boolean(templateForm))

  const recipientCount = useMemo(() => {
    if (!data) return 0
    const ids = new Set(selected)
    const emails = new Set(
      extraEmails
        .split(/[\s,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    )
    for (const l of data.lists) {
      if (!chosenLists.has(l.id)) continue
      l.userIds.forEach((id) => ids.add(id))
      l.emails.forEach((e) => emails.add(e))
    }
    const known = new Set(data.people.filter((p) => ids.has(p.userId)).map((p) => p.email.toLowerCase()))
    return ids.size + [...emails].filter((e) => !known.has(e)).length
  }, [data, selected, chosenLists, extraEmails])

  if (loadError && !data) {
    return (
      <div className="mx-auto max-w-6xl p-6">
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      </div>
    )
  }
  if (!data) {
    return (
      <div className="flex items-center justify-center p-20 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading the Mail Center…
      </div>
    )
  }

  const { me } = data
  const pendingApprovals = data.automations.filter((a) => a.status === "PENDING_APPROVAL").length
  const platformTemplates = data.templates.filter((t) => t.scope === "PLATFORM")
  const reach =
    me.orgType === "PLATFORM_OPERATOR"
      ? "everyone on the platform"
      : me.orgType === "VENDOR"
        ? `${me.orgName} and the companies you serve`
        : `${me.orgName} and its assigned vendor staff`

  const act = async (body: unknown, message: string) => {
    try {
      await api("POST", body)
      setNotice({ ok: true, text: message })
      await load()
    } catch (e: any) {
      setNotice({ ok: false, text: e.message })
    }
  }

  const doSend = async () => {
    setSending(true)
    setSendResult(null)
    try {
      const r = await api<{ sent: number; failed: number; skipped: number; failures: Array<{ email: string; error: string }> }>("POST", {
        action: "SEND",
        mail: {
          templateId: templateId || undefined,
          subject,
          body,
          userIds: [...selected],
          listIds: [...chosenLists],
          emails: me.canManage
            ? extraEmails
                .split(/[\s,;]+/)
                .map((e) => e.trim().toLowerCase())
                .filter(Boolean)
            : [],
        },
      })
      setSendResult(r)
      if (r.failed === 0) {
        setSelected(new Set())
        setChosenLists(new Set())
        setExtraEmails("")
      }
      await load()
    } catch (e: any) {
      setSendResult({ sent: 0, failed: 0, skipped: 0, failures: [{ email: "", error: e.message }] })
    } finally {
      setSending(false)
      setConfirmSend(false)
    }
  }

  const saveTemplateForm = async () => {
    if (!templateForm) return
    setSaving(true)
    setDialogError("")
    try {
      const r = await api<{ template: Template }>("POST", { action: "SAVE_TEMPLATE", template: templateForm })
      setTemplateForm(null)
      setNotice({ ok: true, text: `Saved the template “${r.template.name}”.` })
      await load()
    } catch (e: any) {
      setDialogError(e.message)
    } finally {
      setSaving(false)
    }
  }

  const saveAutomationForm = async () => {
    if (!automationForm) return
    const f = automationForm
    const audience: Audience =
      f.audienceKind === "LIST"
        ? { kind: "LIST", listId: f.listId }
        : f.audienceKind === "USERS"
          ? { kind: "USERS", userIds: [...f.userIds] }
          : { kind: f.audienceKind }
    const triggerConfig: TriggerConfig =
      f.triggerType === "USER_CREATED"
        ? { orgTypes: f.orgTypes }
        : f.triggerType === "SCHEDULE"
          ? { frequency: f.frequency, weekday: f.frequency === "WEEKLY" ? f.weekday : undefined, monthDay: f.frequency === "MONTHLY" ? f.monthDay : undefined }
          : {}
    setSaving(true)
    setDialogError("")
    try {
      await api("POST", {
        action: "SAVE_AUTOMATION",
        automation: { id: f.id, name: f.name, triggerType: f.triggerType, triggerConfig, templateId: f.templateId, audience },
      })
      setAutomationForm(null)
      setNotice({ ok: true, text: `Saved “${f.name}”. It sends nothing until an approver switches it on.` })
      setTab("automations")
      await load()
    } catch (e: any) {
      setDialogError(e.message)
    } finally {
      setSaving(false)
    }
  }

  const saveListForm = async () => {
    if (!listForm) return
    setSaving(true)
    setDialogError("")
    try {
      await api("POST", {
        action: "SAVE_LIST",
        list: {
          id: listForm.id,
          name: listForm.name,
          userIds: [...listForm.userIds],
          emails: listForm.emails
            .split(/[\s,;]+/)
            .map((e) => e.trim().toLowerCase())
            .filter(Boolean),
        },
      })
      setListForm(null)
      setNotice({ ok: true, text: `Saved the list “${listForm.name}”.` })
      await load()
    } catch (e: any) {
      setDialogError(e.message)
    } finally {
      setSaving(false)
    }
  }

  const toggleBatch = async (id: string) => {
    if (openBatch === id) {
      setOpenBatch(null)
      return
    }
    setOpenBatch(id)
    if (!batchRows[id]) {
      try {
        const r = await api<{ deliveries: Array<{ id: string; recipients: string[]; status: string; error: string | null }> }>("GET", undefined, `?batch=${id}`)
        setBatchRows((prev) => ({ ...prev, [id]: r.deliveries }))
      } catch (e: any) {
        setNotice({ ok: false, text: e.message })
      }
    }
  }

  const newAutomation = (preset?: Partial<AutomationForm>) => {
    setDialogError("")
    setAutomationForm({
      name: "",
      triggerType: "USER_CREATED",
      orgTypes: [],
      frequency: "DAILY",
      weekday: 1,
      monthDay: 1,
      templateId: platformTemplates.find((t) => t.systemKey === "onboarding")?.id ?? platformTemplates[0]?.id ?? "",
      audienceKind: "TRIGGER_USER",
      listId: data.lists[0]?.id ?? "",
      userIds: new Set(),
      ...preset,
    })
  }

  const editAutomation = (a: Automation) => {
    setDialogError("")
    setAutomationForm({
      id: a.id,
      name: a.name,
      triggerType: a.trigger_type,
      orgTypes: a.trigger_config.orgTypes ?? [],
      frequency: a.trigger_config.frequency ?? "DAILY",
      weekday: a.trigger_config.weekday ?? 1,
      monthDay: a.trigger_config.monthDay ?? 1,
      templateId: a.template_id,
      audienceKind: a.audience.kind === "ADDRESSES" ? "USERS" : a.audience.kind,
      listId: a.audience.kind === "LIST" ? a.audience.listId : data.lists[0]?.id ?? "",
      userIds: new Set(a.audience.kind === "USERS" ? a.audience.userIds : []),
    })
  }

  const templatesByCategory = (list: Template[]) => {
    const m = new Map<Category, Template[]>()
    for (const t of list) m.set(t.category, [...(m.get(t.category) ?? []), t])
    return [...m.entries()]
  }

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Mail className="h-6 w-6 text-indigo-600" /> Mail Center
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Email the people you work with from ready templates, save groups, and let approved automations send the routine ones.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="h-7 gap-1 bg-white text-xs font-normal">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> You can email {reach}
          </Badge>
          <Button variant="outline" size="sm" onClick={load} disabled={refreshing}>
            <RefreshCw className={`mr-1.5 h-4 w-4 ${refreshing ? "animate-spin" : ""}`} /> Refresh
          </Button>
        </div>
      </div>

      {notice && (
        <Alert variant={notice.ok ? "default" : "destructive"}>
          {notice.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
          <AlertDescription className="flex items-start justify-between gap-3">
            <span>{notice.text}</span>
            <button type="button" className="text-xs text-slate-500 hover:underline" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </AlertDescription>
        </Alert>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap justify-start gap-1 bg-slate-100 p-1">
          {me.canSend && (
            <TabsTrigger value="compose" className="gap-1.5">
              <Send className="h-3.5 w-3.5" /> Compose
            </TabsTrigger>
          )}
          {me.canSend && (
            <TabsTrigger value="templates" className="gap-1.5">
              <FileText className="h-3.5 w-3.5" /> Templates <span className="text-xs text-slate-400">{data.templates.length}</span>
            </TabsTrigger>
          )}
          {(me.canManage || me.canApprove) && (
            <TabsTrigger value="automations" className="gap-1.5">
              <Workflow className="h-3.5 w-3.5" /> Automations
              {pendingApprovals > 0 && <Badge className="ml-0.5 h-5 bg-amber-500 px-1.5 text-[10px] hover:bg-amber-500">{pendingApprovals} to approve</Badge>}
            </TabsTrigger>
          )}
          {me.canSend && (
            <TabsTrigger value="lists" className="gap-1.5">
              <Users className="h-3.5 w-3.5" /> Lists <span className="text-xs text-slate-400">{data.lists.length}</span>
            </TabsTrigger>
          )}
          <TabsTrigger value="sent" className="gap-1.5">
            <ListChecks className="h-3.5 w-3.5" /> Sent
          </TabsTrigger>
          {me.canManage && (
            <TabsTrigger value="pages" className="gap-1.5">
              <LayoutGrid className="h-3.5 w-3.5" /> Page buttons
            </TabsTrigger>
          )}
          {me.canManage && (
            <TabsTrigger value="servers" className="gap-1.5">
              <Zap className="h-3.5 w-3.5" /> Servers &amp; log
            </TabsTrigger>
          )}
        </TabsList>

        {/* ── Compose ── */}
        <TabsContent value="compose" className="mt-4">
          {sendResult && (
            <Alert variant={sendResult.failed || (!sendResult.sent && sendResult.failures.length) ? "destructive" : "default"} className="mb-4">
              {sendResult.sent && !sendResult.failed ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
              <AlertDescription>
                {sendResult.sent > 0 && (
                  <>
                    Sent to <strong>{sendResult.sent}</strong> {sendResult.sent === 1 ? "person" : "people"}.{" "}
                  </>
                )}
                {sendResult.failed > 0 && <>{sendResult.failed} could not be sent. </>}
                {sendResult.skipped > 0 && <>{sendResult.skipped} skipped (outside the people you can email). </>}
                {sendResult.failures.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-xs">
                    {sendResult.failures.map((f, i) => (
                      <li key={i}>
                        {f.email ? `${f.email}: ` : ""}
                        {f.error}
                      </li>
                    ))}
                  </ul>
                )}
              </AlertDescription>
            </Alert>
          )}
          <div className="grid gap-4 lg:grid-cols-5">
            <Card className="lg:col-span-2">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users className="h-4 w-4 text-indigo-600" /> Recipients
                </CardTitle>
                <CardDescription>Pick people with an email in the system. Each person gets their own copy.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <PeoplePicker people={data.people} selected={selected} onChange={setSelected} />
                {data.lists.length > 0 && (
                  <div>
                    <Label className="text-xs text-slate-500">Add a saved list</Label>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {data.lists.map((l) => {
                        const on = chosenLists.has(l.id)
                        return (
                          <button
                            key={l.id}
                            type="button"
                            onClick={() => {
                              const next = new Set(chosenLists)
                              on ? next.delete(l.id) : next.add(l.id)
                              setChosenLists(next)
                            }}
                            className={`rounded-full border px-2.5 py-1 text-xs ${on ? "border-indigo-600 bg-indigo-600 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}
                          >
                            {l.name} · {l.userIds.length + l.emails.length}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
                {me.canManage && (
                  <div>
                    <Label className="text-xs text-slate-500">Other addresses (not users), separated by commas</Label>
                    <Input value={extraEmails} onChange={(e) => setExtraEmails(e.target.value)} placeholder="name@company.com" className="mt-1 h-8 text-xs" />
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="lg:col-span-3">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Pencil className="h-4 w-4 text-indigo-600" /> Message
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs">Template</Label>
                    <Select
                      value={templateId || "none"}
                      onValueChange={(v) => {
                        if (v === "none") {
                          setTemplateId("")
                          return
                        }
                        const t = data.templates.find((x) => x.id === v)
                        if (t) applyTemplate(t)
                      }}
                    >
                      <SelectTrigger className="mt-1 h-9">
                        <SelectValue placeholder="Start from a template" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Blank email</SelectItem>
                        {templatesByCategory(data.templates).map(([cat, list]) => (
                          <SelectGroup key={cat}>
                            <SelectLabel>{CATEGORY_LABEL[cat]}</SelectLabel>
                            {list.map((t) => (
                              <SelectItem key={t.id} value={t.id}>
                                {t.name}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Subject</Label>
                    <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" className="mt-1 h-9" />
                  </div>
                </div>
                <BodyEditor value={body} onChange={setBody} variables={data.variables} />
                <PreviewPane
                  preview={preview}
                  error={previewError}
                  note={
                    body.includes("{{set_password_link}}")
                      ? "Each person gets their own one-time “choose your password” link (72 hours). You never see it."
                      : body.includes("{{testing_link}}") && data.release?.testingUrl
                        ? `Testing link: ${data.release.testingUrl}`
                        : undefined
                  }
                />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                  <p className="text-xs text-slate-500">
                    Replies go to you. Up to {data.limits.perSend} people per send
                    {data.limits.perDay ? `, ${data.limits.perDay} a day` : ""}.
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!subject || !body}
                      onClick={() => {
                        setDialogError("")
                        setTemplateForm({ name: subject.slice(0, 80), category: "OTHER", scope: "ORG", subject, body })
                      }}
                    >
                      <Save className="mr-1.5 h-4 w-4" /> Save as template
                    </Button>
                    <Button size="sm" disabled={!subject || !body || recipientCount === 0 || sending} onClick={() => setConfirmSend(true)}>
                      {sending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />}
                      Send to {recipientCount} {recipientCount === 1 ? "person" : "people"}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ── Templates ── */}
        <TabsContent value="templates" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-600">
              Built-in and saved emails. Templates marked <em>Everyone</em> are shared across the platform; others belong to {me.orgName}.
            </p>
            <Button
              size="sm"
              onClick={() => {
                setDialogError("")
                setTemplateForm({ name: "", category: "NOTICE", scope: "ORG", subject: "", body: "Hello {{first_name}},\n\n\n\nRegards,\n{{sender_name}}" })
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" /> New template
            </Button>
          </div>
          {templatesByCategory(data.templates).map(([cat, list]) => (
            <div key={cat}>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{CATEGORY_LABEL[cat]}</h3>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {list.map((t) => (
                  <Card key={t.id} className="flex flex-col">
                    <CardHeader className="pb-2">
                      <div className="flex items-start justify-between gap-2">
                        <CardTitle className="text-sm leading-snug">{t.name}</CardTitle>
                        <div className="flex shrink-0 gap-1">
                          <Badge variant="outline" className={`text-[10px] ${CATEGORY_TONE[t.category]}`}>
                            {CATEGORY_LABEL[t.category]}
                          </Badge>
                          <Badge variant="outline" className="text-[10px]">
                            {t.scope === "PLATFORM" ? "Everyone" : me.orgName}
                          </Badge>
                        </div>
                      </div>
                      <CardDescription className="line-clamp-1 text-xs">{t.subject}</CardDescription>
                    </CardHeader>
                    <CardContent className="mt-auto space-y-3">
                      <p className="line-clamp-3 whitespace-pre-line text-xs text-slate-500">{t.body}</p>
                      <div className="flex flex-wrap gap-1">
                        {t.placeholders.slice(0, 6).map((k) => (
                          <span key={k} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                            {k}
                          </span>
                        ))}
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" className="h-8" onClick={() => applyTemplate(t)}>
                          <Send className="mr-1 h-3.5 w-3.5" /> Use
                        </Button>
                        {t.canEdit && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8"
                            onClick={() => {
                              setDialogError("")
                              setTemplateForm({ id: t.id, name: t.name, category: t.category, scope: t.scope, subject: t.subject, body: t.body })
                            }}
                          >
                            <Pencil className="mr-1 h-3.5 w-3.5" /> Edit
                          </Button>
                        )}
                        {t.canEdit && !t.systemKey && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 text-rose-600 hover:text-rose-700"
                            onClick={() =>
                              setConfirmDelete({
                                title: `Remove “${t.name}”?`,
                                body: { action: "ARCHIVE_TEMPLATE", id: t.id },
                                message: `Removed the template “${t.name}”.`,
                              })
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {t.systemKey && <span className="ml-auto self-center text-[10px] text-slate-400">Built-in</span>}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          ))}
        </TabsContent>

        {/* ── Automations ── */}
        <TabsContent value="automations" className="mt-4 space-y-4">
          <Alert>
            <ShieldCheck className="h-4 w-4" />
            <AlertDescription>
              Automations never send on their own. An approver has to switch each one on, and <strong>any change sends it back for approval</strong>.
              Every email they send is in the Sent tab, in the approver’s name.
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              {me.canManage && (
                <>
                  <Button size="sm" variant="outline" onClick={() => newAutomation({ name: "Welcome email for new users" })}>
                    <Mail className="mr-1.5 h-4 w-4" /> Welcome new users
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      newAutomation({
                        name: "Invite testers when a round starts",
                        triggerType: "TESTING_ROUND_STARTED",
                        audienceKind: "TESTERS",
                        templateId: platformTemplates.find((t) => t.systemKey === "tester_invite")?.id ?? "",
                      })
                    }
                  >
                    <FlaskConical className="mr-1.5 h-4 w-4" /> Invite testers
                  </Button>
                </>
              )}
            </div>
            {me.canManage && (
              <Button size="sm" onClick={() => newAutomation()}>
                <Plus className="mr-1.5 h-4 w-4" /> New automation
              </Button>
            )}
          </div>
          {data.automations.length === 0 ? (
            <Card>
              <CardContent className="p-10 text-center text-sm text-slate-500">
                No automations yet. Start with “Welcome new users”: every person who gets access receives the welcome email with their
                choose-password link.
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {data.automations.map((a) => {
                const mine = a.requested_by_id === me.userId
                return (
                  <Card key={a.id} className={a.status === "PENDING_APPROVAL" ? "border-amber-300" : ""}>
                    <CardHeader className="pb-2">
                      <div className="flex items-start justify-between gap-2">
                        <CardTitle className="text-sm">{a.name}</CardTitle>
                        <Badge variant="outline" className={`shrink-0 text-[10px] ${STATUS_TONE[a.status]}`}>
                          {STATUS_LABEL[a.status]}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3 text-xs">
                      <dl className="grid grid-cols-[90px_1fr] gap-x-3 gap-y-1.5">
                        <dt className="text-slate-500">When</dt>
                        <dd className="flex items-center gap-1">
                          <Clock className="h-3 w-3 text-slate-400" /> {describeTrigger(a)}
                        </dd>
                        <dt className="text-slate-500">Sends</dt>
                        <dd>
                          {a.report_key ? `${mailReport(a.report_key)?.label ?? a.report_key} (attached) · ` : ""}
                          {a.template_name}
                          {a.page_key && <span className="text-slate-500"> · from {mailPage(a.page_key)?.label ?? a.page_key}</span>}
                        </dd>
                        <dt className="text-slate-500">To</dt>
                        <dd>{describeAudience(a.audience, data.lists, data.people)}</dd>
                        <dt className="text-slate-500">Requested</dt>
                        <dd>{a.requested_by ?? "—"}</dd>
                        <dt className="text-slate-500">Approved</dt>
                        <dd>
                          {a.approved_by && a.status !== "PENDING_APPROVAL" ? (
                            <>
                              {a.approved_by} · {fmtTime(a.approved_at)}
                              {a.self_approved && <span className="ml-1 text-amber-700">(self-approved)</span>}
                            </>
                          ) : (
                            "—"
                          )}
                        </dd>
                        <dt className="text-slate-500">Last run</dt>
                        <dd>
                          {a.last_run_at ? `${fmtTime(a.last_run_at)} · ${a.last_run_status}` : "Never"} · {a.run_count} sends
                        </dd>
                      </dl>
                      {a.decision_note && <p className="rounded bg-rose-50 px-2 py-1 text-rose-700">Note: {a.decision_note}</p>}
                      <div className="flex flex-wrap gap-2 border-t pt-3">
                        {me.canApprove && (a.status === "PENDING_APPROVAL" || a.status === "PAUSED") && (
                          <>
                            <Button
                              size="sm"
                              className="h-7 bg-emerald-600 text-xs hover:bg-emerald-700"
                              onClick={() =>
                                act(
                                  { action: "DECIDE_AUTOMATION", id: a.id, decision: "APPROVE" },
                                  `“${a.name}” is on${mine ? " (self-approved, recorded)" : ""}.`
                                )
                              }
                            >
                              <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> {a.status === "PAUSED" ? "Resume" : "Approve & switch on"}
                            </Button>
                            {a.status === "PENDING_APPROVAL" && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() => {
                                  setRejectNote("")
                                  setRejecting(a)
                                }}
                              >
                                <XCircle className="mr-1 h-3.5 w-3.5" /> Reject
                              </Button>
                            )}
                          </>
                        )}
                        {a.status === "ACTIVE" && (
                          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => act({ action: "PAUSE_AUTOMATION", id: a.id }, `Paused “${a.name}”.`)}>
                            <Pause className="mr-1 h-3.5 w-3.5" /> Pause
                          </Button>
                        )}
                        {me.canApprove && a.status === "ACTIVE" && a.audience.kind !== "TRIGGER_USER" && (
                          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => act({ action: "RUN_AUTOMATION_NOW", id: a.id }, `Sent “${a.name}” now.`)}>
                            <Play className="mr-1 h-3.5 w-3.5" /> Send now
                          </Button>
                        )}
                        {me.canManage && !a.page_key && (
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => editAutomation(a)}>
                            <Pencil className="mr-1 h-3.5 w-3.5" /> Edit
                          </Button>
                        )}
                        {me.canManage && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="ml-auto h-7 text-xs text-rose-600 hover:text-rose-700"
                            onClick={() =>
                              setConfirmDelete({ title: `Delete “${a.name}”?`, body: { action: "DELETE_AUTOMATION", id: a.id }, message: `Deleted “${a.name}”.` })
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          )}
        </TabsContent>

        {/* ── Lists ── */}
        <TabsContent value="lists" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-600">Saved groups for {me.orgName}, e.g. “All kitchen managers” or “SRF contacts”.</p>
            <Button
              size="sm"
              onClick={() => {
                setDialogError("")
                setListForm({ name: "", userIds: new Set(), emails: "" })
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" /> New list
            </Button>
          </div>
          {data.lists.length === 0 ? (
            <Card>
              <CardContent className="p-10 text-center text-sm text-slate-500">No lists yet.</CardContent>
            </Card>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {data.lists.map((l) => {
                const names = l.userIds.map((id) => data.people.find((p) => p.userId === id)?.name ?? "(no longer visible)")
                return (
                  <Card key={l.id}>
                    <CardHeader className="pb-2">
                      <CardTitle className="flex items-center justify-between text-sm">
                        {l.name}
                        <Badge variant="outline" className="text-[10px]">
                          {l.userIds.length + l.emails.length} people
                        </Badge>
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <p className="line-clamp-2 text-xs text-slate-500">{[...names, ...l.emails].join(", ")}</p>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          className="h-8"
                          onClick={() => {
                            setChosenLists(new Set([...chosenLists, l.id]))
                            setTab("compose")
                          }}
                        >
                          <Send className="mr-1 h-3.5 w-3.5" /> Email this list
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8"
                          onClick={() => {
                            setDialogError("")
                            setListForm({ id: l.id, name: l.name, userIds: new Set(l.userIds), emails: l.emails.join(", ") })
                          }}
                        >
                          <Pencil className="mr-1 h-3.5 w-3.5" /> Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 text-rose-600 hover:text-rose-700"
                          onClick={() => setConfirmDelete({ title: `Delete the list “${l.name}”?`, body: { action: "DELETE_LIST", id: l.id }, message: `Deleted “${l.name}”.` })}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          )}
        </TabsContent>

        {/* ── Sent ── */}
        <TabsContent value="sent" className="mt-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Sent</CardTitle>
              <CardDescription>The last 50 sends {me.canManage && me.orgType === "PLATFORM_OPERATOR" ? "on the platform" : `from ${me.orgName}`}. Open one to see each email.</CardDescription>
            </CardHeader>
            <CardContent>
              {data.batches.length === 0 ? (
                <p className="py-8 text-center text-sm text-slate-500">Nothing sent yet.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-6" />
                      <TableHead>When</TableHead>
                      <TableHead>Subject</TableHead>
                      <TableHead>From</TableHead>
                      <TableHead className="text-right">People</TableHead>
                      <TableHead className="text-right">Sent</TableHead>
                      <TableHead className="text-right">Failed</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.batches.map((b) => (
                      <Fragment key={b.id}>
                        <TableRow className="cursor-pointer" onClick={() => toggleBatch(b.id)}>
                          <TableCell>{openBatch === b.id ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}</TableCell>
                          <TableCell className="whitespace-nowrap text-xs">{fmtTime(b.created_at)}</TableCell>
                          <TableCell className="max-w-[320px] truncate text-sm">{b.subject}</TableCell>
                          <TableCell className="text-xs">
                            {b.source === "AUTOMATION" ? (
                              <span className="inline-flex items-center gap-1">
                                <Workflow className="h-3 w-3 text-violet-600" /> {b.automation ?? "Automation"}
                              </span>
                            ) : b.source === "PAGE" ? (
                              <span className="inline-flex items-center gap-1" title={b.report_key ? mailReport(b.report_key)?.label : undefined}>
                                <Paperclip className="h-3 w-3 text-teal-600" /> {b.sent_by ?? "—"} · {mailPage(b.page_key ?? "")?.label ?? "Page"}
                              </span>
                            ) : (
                              b.sent_by ?? "—"
                            )}
                          </TableCell>
                          <TableCell className="text-right">{b.recipient_count}</TableCell>
                          <TableCell className="text-right text-emerald-700">{b.sent_count}</TableCell>
                          <TableCell className={`text-right ${b.failed_count ? "font-semibold text-rose-600" : "text-slate-400"}`}>{b.failed_count}</TableCell>
                        </TableRow>
                        {openBatch === b.id && (
                          <TableRow className="bg-slate-50 hover:bg-slate-50">
                            <TableCell />
                            <TableCell colSpan={6}>
                              {!batchRows[b.id] ? (
                                <span className="text-xs text-slate-500">Loading…</span>
                              ) : (
                                <ul className="space-y-1 text-xs">
                                  {batchRows[b.id].map((d) => (
                                    <li key={d.id} className="flex items-start gap-2">
                                      {d.status === "SENT" ? (
                                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 text-emerald-600" />
                                      ) : (
                                        <XCircle className="mt-0.5 h-3.5 w-3.5 text-rose-600" />
                                      )}
                                      <span>
                                        {d.recipients.join(", ")}
                                        {d.error && <span className="text-rose-600"> — {d.error}</span>}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {me.canManage && (
          <TabsContent value="pages" className="mt-4">
            <PageButtonsSettings templates={data.templates.filter((t) => t.scope === "PLATFORM")} people={data.people} />
          </TabsContent>
        )}

        {me.canManage && (
          <TabsContent value="servers" className="mt-4">
            <MailSettings embedded />
          </TabsContent>
        )}
      </Tabs>

      {/* Send confirmation */}
      <AlertDialog open={confirmSend} onOpenChange={setConfirmSend}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Send to {recipientCount} {recipientCount === 1 ? "person" : "people"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              “{subject}” goes out now, one personal email each.
              {body.includes("{{set_password_link}}") && " Each one gets a new choose-password link; older links stop working."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={sending}
              onClick={(e) => {
                e.preventDefault()
                doSend()
              }}
            >
              {sending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />} Send
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Generic delete confirmation */}
      <AlertDialog open={Boolean(confirmDelete)} onOpenChange={(o) => !o && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmDelete?.title}</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone. Emails already sent stay in the log.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-rose-600 hover:bg-rose-700"
              onClick={() => {
                if (confirmDelete) act(confirmDelete.body, confirmDelete.message)
                setConfirmDelete(null)
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Reject */}
      <Dialog open={Boolean(rejecting)} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject “{rejecting?.name}”</DialogTitle>
            <DialogDescription>Say what to change. The person who asked sees this note.</DialogDescription>
          </DialogHeader>
          <Textarea value={rejectNote} onChange={(e) => setRejectNote(e.target.value)} placeholder="e.g. Send only to vendor users" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!rejectNote.trim()}
              onClick={() => {
                if (rejecting) act({ action: "DECIDE_AUTOMATION", id: rejecting.id, decision: "REJECT", note: rejectNote }, `Rejected “${rejecting.name}”.`)
                setRejecting(null)
              }}
            >
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Template editor */}
      <Dialog open={Boolean(templateForm)} onOpenChange={(o) => !o && setTemplateForm(null)}>
        <DialogContent className="max-h-[92vh] max-w-6xl sm:max-w-6xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{templateForm?.id ? "Edit template" : "New template"}</DialogTitle>
            <DialogDescription>Write it once with placeholders; each person sees their own name, company and links.</DialogDescription>
          </DialogHeader>
          {templateForm && (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-3">
                    <Label className="text-xs">Name</Label>
                    <Input value={templateForm.name} onChange={(e) => setTemplateForm({ ...templateForm, name: e.target.value })} className="mt-1 h-9" />
                  </div>
                  <div>
                    <Label className="text-xs">Kind</Label>
                    <Select value={templateForm.category} onValueChange={(v) => setTemplateForm({ ...templateForm, category: v as Category })}>
                      <SelectTrigger className="mt-1 h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(CATEGORY_LABEL) as Category[]).map((c) => (
                          <SelectItem key={c} value={c}>
                            {CATEGORY_LABEL[c]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="sm:col-span-2">
                    <Label className="text-xs">Who can use it</Label>
                    <Select
                      value={templateForm.scope}
                      disabled={Boolean(templateForm.id) || !me.canManage}
                      onValueChange={(v) => setTemplateForm({ ...templateForm, scope: v as "PLATFORM" | "ORG" })}
                    >
                      <SelectTrigger className="mt-1 h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ORG">{me.orgName} only</SelectItem>
                        {me.canManage && <SelectItem value="PLATFORM">Everyone (can be used by automations)</SelectItem>}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div>
                  <Label className="text-xs">Subject</Label>
                  <Input value={templateForm.subject} onChange={(e) => setTemplateForm({ ...templateForm, subject: e.target.value })} className="mt-1 h-9" />
                </div>
                <BodyEditor value={templateForm.body} onChange={(v) => setTemplateForm({ ...templateForm, body: v })} variables={data.variables} minHeight="min-h-[320px]" />
              </div>
              <PreviewPane preview={templateDialogPreview.preview} error={templateDialogPreview.error} />
            </div>
          )}
          {dialogError && (
            <Alert variant="destructive">
              <AlertDescription>{dialogError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTemplateForm(null)}>
              Cancel
            </Button>
            <Button onClick={saveTemplateForm} disabled={saving || !templateForm?.name || !templateForm?.subject || !templateForm?.body}>
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Save template
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Automation editor */}
      <Dialog open={Boolean(automationForm)} onOpenChange={(o) => !o && setAutomationForm(null)}>
        <DialogContent className="max-h-[92vh] max-w-3xl sm:max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{automationForm?.id ? "Edit automation" : "New automation"}</DialogTitle>
            <DialogDescription>Saving sends it for approval. Nothing goes out until an approver switches it on.</DialogDescription>
          </DialogHeader>
          {automationForm && (
            <div className="space-y-4">
              <div>
                <Label className="text-xs">Name</Label>
                <Input value={automationForm.name} onChange={(e) => setAutomationForm({ ...automationForm, name: e.target.value })} className="mt-1 h-9" />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">When</Label>
                  <Select
                    value={automationForm.triggerType}
                    onValueChange={(v) => {
                      const triggerType = v as TriggerType
                      const audienceKind =
                        triggerType === "USER_CREATED" ? "TRIGGER_USER" : automationForm.audienceKind === "TRIGGER_USER" ? (triggerType === "TESTING_ROUND_STARTED" ? "TESTERS" : "LIST") : automationForm.audienceKind
                      setAutomationForm({ ...automationForm, triggerType, audienceKind })
                    }}
                  >
                    <SelectTrigger className="mt-1 h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="USER_CREATED">When a user first gets access</SelectItem>
                      <SelectItem value="TESTING_ROUND_STARTED">When a testing round starts</SelectItem>
                      <SelectItem value="SCHEDULE">On a schedule (9:00 IST)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Template (shared templates only)</Label>
                  <Select value={automationForm.templateId} onValueChange={(v) => setAutomationForm({ ...automationForm, templateId: v })}>
                    <SelectTrigger className="mt-1 h-9">
                      <SelectValue placeholder="Choose a template" />
                    </SelectTrigger>
                    <SelectContent>
                      {platformTemplates.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {automationForm.triggerType === "USER_CREATED" && (
                <div>
                  <Label className="text-xs">For new users of</Label>
                  <div className="mt-1.5 flex flex-wrap gap-4">
                    {(Object.keys(ORG_TYPE_LABEL) as OrgType[]).map((t) => (
                      <label key={t} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={automationForm.orgTypes.includes(t)}
                          onCheckedChange={(c) =>
                            setAutomationForm({
                              ...automationForm,
                              orgTypes: c ? [...automationForm.orgTypes, t] : automationForm.orgTypes.filter((x) => x !== t),
                            })
                          }
                        />
                        {ORG_TYPE_LABEL[t]}
                      </label>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">None ticked = everyone. Sent once per person, right after they first get access.</p>
                </div>
              )}

              {automationForm.triggerType === "SCHEDULE" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs">How often</Label>
                    <Select value={automationForm.frequency} onValueChange={(v) => setAutomationForm({ ...automationForm, frequency: v as AutomationForm["frequency"] })}>
                      <SelectTrigger className="mt-1 h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="DAILY">Every day</SelectItem>
                        <SelectItem value="WEEKLY">Every week</SelectItem>
                        <SelectItem value="MONTHLY">Every month</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {automationForm.frequency === "WEEKLY" && (
                    <div>
                      <Label className="text-xs">On</Label>
                      <Select value={String(automationForm.weekday)} onValueChange={(v) => setAutomationForm({ ...automationForm, weekday: Number(v) })}>
                        <SelectTrigger className="mt-1 h-9">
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
                  {automationForm.frequency === "MONTHLY" && (
                    <div>
                      <Label className="text-xs">Day of the month</Label>
                      <Input
                        type="number"
                        min={1}
                        max={31}
                        value={automationForm.monthDay}
                        onChange={(e) => setAutomationForm({ ...automationForm, monthDay: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })}
                        className="mt-1 h-9"
                      />
                    </div>
                  )}
                </div>
              )}

              <div>
                <Label className="text-xs">Send to</Label>
                <Select value={automationForm.audienceKind} onValueChange={(v) => setAutomationForm({ ...automationForm, audienceKind: v as Exclude<Audience["kind"], "ADDRESSES"> })}>
                  <SelectTrigger className="mt-1 h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {automationForm.triggerType === "USER_CREATED" && <SelectItem value="TRIGGER_USER">The new user</SelectItem>}
                    <SelectItem value="TESTERS">Everyone who can test releases</SelectItem>
                    <SelectItem value="LIST" disabled={!data.lists.length}>
                      A saved list{!data.lists.length ? " (make one in Lists)" : ""}
                    </SelectItem>
                    <SelectItem value="USERS">Chosen people</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {automationForm.audienceKind === "LIST" && (
                <Select value={automationForm.listId} onValueChange={(v) => setAutomationForm({ ...automationForm, listId: v })}>
                  <SelectTrigger className="h-9">
                    <SelectValue placeholder="Choose a list" />
                  </SelectTrigger>
                  <SelectContent>
                    {data.lists.map((l) => (
                      <SelectItem key={l.id} value={l.id}>
                        {l.name} ({l.userIds.length + l.emails.length})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {automationForm.audienceKind === "USERS" && (
                <PeoplePicker
                  people={data.people}
                  selected={automationForm.userIds}
                  onChange={(next) => setAutomationForm({ ...automationForm, userIds: next })}
                  height="h-[260px]"
                />
              )}
            </div>
          )}
          {dialogError && (
            <Alert variant="destructive">
              <AlertDescription>{dialogError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setAutomationForm(null)}>
              Cancel
            </Button>
            <Button onClick={saveAutomationForm} disabled={saving || !automationForm?.name || !automationForm?.templateId}>
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Save and ask for approval
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* List editor */}
      <Dialog open={Boolean(listForm)} onOpenChange={(o) => !o && setListForm(null)}>
        <DialogContent className="max-h-[92vh] max-w-2xl sm:max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{listForm?.id ? "Edit list" : "New list"}</DialogTitle>
            <DialogDescription>Only people you can email can be in your lists.</DialogDescription>
          </DialogHeader>
          {listForm && (
            <div className="space-y-3">
              <div>
                <Label className="text-xs">Name</Label>
                <Input value={listForm.name} onChange={(e) => setListForm({ ...listForm, name: e.target.value })} placeholder="e.g. Kitchen managers" className="mt-1 h-9" />
              </div>
              <PeoplePicker people={data.people} selected={listForm.userIds} onChange={(next) => setListForm({ ...listForm, userIds: next })} height="h-[300px]" />
              {me.canManage && (
                <div>
                  <Label className="text-xs">Other addresses (not users)</Label>
                  <Input value={listForm.emails} onChange={(e) => setListForm({ ...listForm, emails: e.target.value })} placeholder="a@company.com, b@company.com" className="mt-1 h-9" />
                </div>
              )}
            </div>
          )}
          {dialogError && (
            <Alert variant="destructive">
              <AlertDescription>{dialogError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setListForm(null)}>
              Cancel
            </Button>
            <Button onClick={saveListForm} disabled={saving || !listForm?.name}>
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Save list
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
