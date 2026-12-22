"use client"

/**
 * Mail Center → Page buttons (ENG-0025): which pages show the email button, and for each
 * report its template, default To / CC / BCC and whether people may schedule it.
 */
import React, { useCallback, useEffect, useState } from "react"
import { CalendarClock, ExternalLink, FileSpreadsheet, Loader2, Save } from "lucide-react"
import { toast } from "@/hooks/use-toast"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { RecipientField } from "@/components/mail/page-mail-button"

interface AddressSet {
  userIds: string[]
  emails: string[]
}
type Recipients = { to: AddressSet; cc: AddressSet; bcc: AddressSet }

interface ReportSettings {
  key: string
  label: string
  description: string
  templateId: string | null
  recipients: Recipients
  allowSchedule: boolean
}

interface PageSettings {
  key: string
  label: string
  path: string
  description: string
  enabled: boolean
  templateId: string | null
  reports: ReportSettings[]
}

interface TemplateOption {
  id: string
  name: string
  category: string
}

interface PersonOption {
  userId: string
  name: string
  email: string
  orgs: Array<{ id: string; name: string; type: string; roles: string[] }>
}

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
  const res = await fetch(`/api/v1/platform/mail-center${query}`, { method, headers, credentials: "include", body: body ? JSON.stringify(body) : undefined })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || data.title || `HTTP ${res.status}`)
  return data as T
}

const NONE = "__default__"

function ReportCard({
  report,
  templates,
  people,
  onSaved,
}: {
  report: ReportSettings
  templates: TemplateOption[]
  people: PersonOption[]
  onSaved: () => void
}) {
  const [draft, setDraft] = useState(report)
  const [saving, setSaving] = useState(false)
  useEffect(() => setDraft(report), [report])
  const dirty = JSON.stringify(draft) !== JSON.stringify(report)
  const set = (f: keyof Recipients) => (v: AddressSet) => setDraft((d) => ({ ...d, recipients: { ...d.recipients, [f]: v } }))

  const save = async () => {
    if (!draft.templateId) return
    setSaving(true)
    try {
      await api("POST", {
        action: "SAVE_REPORT_SETTINGS",
        settings: { reportKey: draft.key, templateId: draft.templateId, recipients: draft.recipients, allowSchedule: draft.allowSchedule },
      })
      toast({ title: "Saved", description: `${draft.label}: template and default recipients.` })
      onSaved()
    } catch (e: any) {
      toast({ title: "Could not save", description: e.message, variant: "destructive" })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-3 rounded-lg border bg-slate-50/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold">
            <FileSpreadsheet className="h-4 w-4 text-emerald-700" /> {draft.label}
          </div>
          <p className="text-xs text-slate-500">{draft.description}</p>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-600">
          <CalendarClock className="h-3.5 w-3.5" /> People may schedule it
          <Switch checked={draft.allowSchedule} onCheckedChange={(v) => setDraft((d) => ({ ...d, allowSchedule: v }))} />
        </label>
      </div>
      <div className="grid grid-cols-[120px_1fr] items-center gap-2">
        <Label className="text-xs">Template</Label>
        <Select value={draft.templateId ?? ""} onValueChange={(v) => setDraft((d) => ({ ...d, templateId: v }))}>
          <SelectTrigger className="h-9 bg-white">
            <SelectValue placeholder="Choose a template" />
          </SelectTrigger>
          <SelectContent>
            {templates.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label className="text-xs">Default recipients (filled in when someone opens the email; they can change them)</Label>
        <RecipientField label="To" value={draft.recipients.to} onChange={set("to")} people={people} allowTyped presetEmails={new Set()} />
        <RecipientField label="CC" value={draft.recipients.cc} onChange={set("cc")} people={people} allowTyped presetEmails={new Set()} />
        <RecipientField label="BCC" value={draft.recipients.bcc} onChange={set("bcc")} people={people} allowTyped presetEmails={new Set()} />
        <p className="text-[11px] text-slate-500">
          Senders only see the default people they are allowed to email. Addresses typed here are allowed for every sender of this report.
        </p>
      </div>
      <div className="flex justify-end">
        <Button size="sm" disabled={!dirty || saving || !draft.templateId} onClick={save}>
          {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Save className="mr-1.5 h-4 w-4" />}
          Save
        </Button>
      </div>
    </div>
  )
}

export function PageButtonsSettings({ templates, people }: { templates: TemplateOption[]; people: PersonOption[] }) {
  const [pages, setPages] = useState<PageSettings[] | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState("")

  const load = useCallback(async () => {
    try {
      setPages((await api<{ pages: PageSettings[] }>("GET", undefined, "?view=pages")).pages)
      setError("")
    } catch (e: any) {
      setError(e.message)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const savePage = async (p: PageSettings, change: Partial<Pick<PageSettings, "enabled" | "templateId">>) => {
    setBusy(p.key)
    try {
      const next = { ...p, ...change }
      await api("POST", { action: "SAVE_PAGE_SETTINGS", settings: { pageKey: p.key, enabled: next.enabled, templateId: next.templateId } })
      setPages((cur) => cur?.map((x) => (x.key === p.key ? next : x)) ?? null)
      if (change.enabled !== undefined) toast({ title: change.enabled ? `Email button on for ${p.label}` : `Email button off for ${p.label}` })
    } catch (e: any) {
      toast({ title: "Could not save", description: e.message, variant: "destructive" })
    } finally {
      setBusy("")
    }
  }

  if (error)
    return (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  if (!pages)
    return (
      <div className="flex items-center justify-center py-12 text-sm text-slate-500">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
      </div>
    )

  return (
    <div className="space-y-4">
      <Alert>
        <AlertDescription>
          Each page below can show an <strong>Email</strong> button. It always works the same way: pick a report, To / CC / BCC, the template set
          here (editable before sending), check the attachment, then send or schedule. Schedules wait for approval in Automations.
        </AlertDescription>
      </Alert>
      {pages.map((p) => (
        <Card key={p.key} className={p.enabled ? "" : "opacity-80"}>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  {p.label}
                  <a href={p.path} className="text-slate-400 hover:text-slate-700" title="Open the page">
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                  <Badge variant="outline" className={p.enabled ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "text-slate-500"}>
                    {p.enabled ? "Button on" : "Off"}
                  </Badge>
                </CardTitle>
                <CardDescription>{p.description}</CardDescription>
              </div>
              <div className="flex items-center gap-2">
                {busy === p.key && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
                <Switch checked={p.enabled} disabled={busy === p.key} onCheckedChange={(v) => savePage(p, { enabled: v })} aria-label={`Email button on ${p.label}`} />
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-[220px_1fr] items-center gap-2">
              <Label className="text-xs">Email with no report uses</Label>
              <Select value={p.templateId ?? NONE} onValueChange={(v) => savePage(p, { templateId: v === NONE ? null : v })}>
                <SelectTrigger className="h-9 max-w-md">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>General notice (default)</SelectItem>
                  {templates.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {p.reports.length === 0 ? (
              <p className="text-xs text-slate-500">This page has no reports to attach yet; its button sends a plain email.</p>
            ) : (
              p.reports.map((r) => <ReportCard key={r.key} report={r} templates={templates} people={people} onSaved={load} />)
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  )
}
