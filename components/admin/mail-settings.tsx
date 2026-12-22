"use client"

import type React from "react"
import { useCallback, useEffect, useState } from "react"
import { CheckCircle2, Mail, Pencil, Plus, RefreshCw, Send, Star, Trash2, XCircle, AlertTriangle } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAuth } from "@/hooks/use-auth"

type Security = "SSL" | "STARTTLS" | "NONE"

interface MailServer {
  id: string
  name: string
  host: string
  port: number
  security: Security
  username: string | null
  hasPassword: boolean
  fromName: string | null
  fromEmail: string
  replyTo: string | null
  isDefault: boolean
  enabled: boolean
  lastTestedAt: string | null
  lastTestOk: boolean | null
  lastTestMessage: string | null
}

interface Delivery {
  id: string
  purpose: string
  recipients: string[]
  subject: string
  attachment_names: string[]
  attachment_bytes: string | number
  status: "SENT" | "FAILED" | "NOT_CONFIGURED"
  error: string | null
  duration_ms: number | null
  created_at: string
  server: string | null
  requested_by_email: string | null
}

interface Setup {
  servers: MailServer[]
  deliveries: Delivery[]
  last7Days: Record<string, number>
  active: { source: "dashboard" | "variables" | "none"; server: string | null }
}

const PRESETS: Array<{ key: string; label: string; host: string; port: number; security: Security; help: string }> = [
  {
    key: "google",
    label: "Google (Gmail / Workspace)",
    host: "smtp.gmail.com",
    port: 465,
    security: "SSL",
    help: "Username is the full address. Password is an app password: Google Account → Security → 2-Step Verification → App passwords.",
  },
  {
    key: "microsoft",
    label: "Microsoft 365 / Outlook",
    host: "smtp.office365.com",
    port: 587,
    security: "STARTTLS",
    help: "Username is the full address. SMTP AUTH must be allowed for the mailbox in the Microsoft 365 admin centre.",
  },
  {
    key: "zoho",
    label: "Zoho Mail (India)",
    host: "smtp.zoho.in",
    port: 465,
    security: "SSL",
    help: "Username is the full address. Use an app-specific password if two-factor sign-in is on.",
  },
  {
    key: "ses",
    label: "Amazon SES (Mumbai)",
    host: "email-smtp.ap-south-1.amazonaws.com",
    port: 587,
    security: "STARTTLS",
    help: "Use SES SMTP credentials (not your AWS login). The sender address must be verified in SES.",
  },
]

const PURPOSE_LABELS: Record<string, string> = {
  password_reset: "Password reset",
  test: "Test",
  menu_delivery: "Menu delivery",
  notification: "Notification",
  stock_change_alert: "Stock change alert",
  stock_change_request: "Stock approval request",
  stock_change_decision: "Stock request decision",
  stock_daily_card: "Stock daily card",
  mail_center: "Mail Center",
  mail_automation: "Mail automation",
  onboarding: "Welcome email",
  tester_invite: "Tester invite",
  set_password_reminder: "Sign-in reminder",
  general_notice: "Notice",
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
  const res = await fetch(`/api/v1/platform/mail${query}`, {
    method,
    headers,
    credentials: "include",
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const fields = Array.isArray(data.errors) && data.errors.length
      ? ` (${data.errors.map((e: any) => `${String(e.field || "").replace(/^server\./, "")}: ${e.message}`).join("; ")})`
      : ""
    throw new Error(`${data.detail || data.title || `HTTP ${res.status}`}${fields}`)
  }
  return data as T
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })

const fmtBytes = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)

type FormState = {
  id?: string
  name: string
  host: string
  port: string
  security: Security
  username: string
  password: string
  clearPassword: boolean
  hasPassword: boolean
  fromName: string
  fromEmail: string
  replyTo: string
  enabled: boolean
  makeDefault: boolean
}

const EMPTY_FORM: FormState = {
  name: "",
  host: "",
  port: "465",
  security: "SSL",
  username: "",
  password: "",
  clearPassword: false,
  hasPassword: false,
  fromName: "Cookhouse IT Team",
  fromEmail: "",
  replyTo: "",
  enabled: true,
  makeDefault: false,
}

export function MailSettings({ embedded = false }: { embedded?: boolean } = {}) {
  const { userProfile } = useAuth()
  const [setup, setSetup] = useState<Setup | null>(null)
  const [loadError, setLoadError] = useState("")
  const [purpose, setPurpose] = useState("all")
  const [refreshing, setRefreshing] = useState(false)
  const [form, setForm] = useState<FormState | null>(null)
  const [preset, setPreset] = useState<string>("")
  const [formError, setFormError] = useState("")
  const [saving, setSaving] = useState(false)
  const [testTarget, setTestTarget] = useState<MailServer | null>(null)
  const [testTo, setTestTo] = useState("")
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [removing, setRemoving] = useState<MailServer | null>(null)
  const [notice, setNotice] = useState("")

  const load = useCallback(async () => {
    setRefreshing(true)
    try {
      const q = purpose === "all" ? "" : `?purpose=${encodeURIComponent(purpose)}`
      setSetup(await api<Setup>("GET", undefined, q))
      setLoadError("")
    } catch (e: any) {
      setLoadError(e.message || "Could not load mail settings.")
    } finally {
      setRefreshing(false)
    }
  }, [purpose])

  useEffect(() => {
    load()
  }, [load])

  const openAdd = () => {
    setForm({ ...EMPTY_FORM, makeDefault: !setup?.servers.length })
    setPreset("")
    setFormError("")
  }

  const openEdit = (s: MailServer) => {
    setForm({
      id: s.id,
      name: s.name,
      host: s.host,
      port: String(s.port),
      security: s.security,
      username: s.username ?? "",
      password: "",
      clearPassword: false,
      hasPassword: s.hasPassword,
      fromName: s.fromName ?? "",
      fromEmail: s.fromEmail,
      replyTo: s.replyTo ?? "",
      enabled: s.enabled,
      makeDefault: s.isDefault,
    })
    setPreset("")
    setFormError("")
  }

  const applyPreset = (key: string) => {
    setPreset(key)
    const p = PRESETS.find((x) => x.key === key)
    if (!p || !form) return
    setForm({
      ...form,
      host: p.host,
      port: String(p.port),
      security: p.security,
      name: form.name || p.label,
      username: form.username || form.fromEmail,
    })
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form) return
    setSaving(true)
    setFormError("")
    try {
      await api("POST", {
        action: "SAVE",
        server: {
          id: form.id,
          name: form.name,
          host: form.host,
          port: Number(form.port),
          security: form.security,
          username: form.username,
          // Blank keeps the saved password; "Remove" sends an empty one.
          ...(form.password ? { password: form.password } : form.clearPassword ? { password: "" } : {}),
          fromName: form.fromName,
          fromEmail: form.fromEmail,
          replyTo: form.replyTo,
          enabled: form.enabled,
          makeDefault: form.makeDefault,
        },
      })
      setNotice(form.id ? `Saved ${form.name}. Send a test email to check it.` : `Added ${form.name}. Send a test email to check it.`)
      setForm(null)
      await load()
    } catch (err: any) {
      setFormError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const runTest = async () => {
    if (!testTarget) return
    setTesting(true)
    setTestResult(null)
    try {
      const r = await api<{ ok: boolean; message: string }>("POST", { action: "TEST", id: testTarget.id, to: testTo })
      setTestResult(r)
      await load()
    } catch (err: any) {
      setTestResult({ ok: false, message: err.message })
    } finally {
      setTesting(false)
    }
  }

  const act = async (body: unknown, message: string) => {
    try {
      await api("POST", body)
      setNotice(message)
      await load()
    } catch (err: any) {
      setNotice("")
      setLoadError(err.message)
    }
  }

  const presetHelp = PRESETS.find((p) => p.key === preset)?.help

  return (
    <div className={embedded ? "space-y-6" : "p-6 max-w-6xl mx-auto space-y-6"}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        {embedded ? (
          <p className="text-sm text-muted-foreground">
            The SMTP servers all email goes through, a test send for each, and the log of every email.
          </p>
        ) : (
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Mail className="h-6 w-6 text-indigo-600" /> Mail Servers
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              The SMTP servers the platform sends email through: password resets now, menu delivery with Excel files next.
            </p>
          </div>
        )}
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={load} disabled={refreshing}>
            <RefreshCw className={`h-4 w-4 mr-1.5 ${refreshing ? "animate-spin" : ""}`} /> Refresh
          </Button>
          <Button size="sm" onClick={openAdd}>
            <Plus className="h-4 w-4 mr-1.5" /> Add mail server
          </Button>
        </div>
      </div>

      {setup && (
        <Alert variant={setup.active.source === "none" ? "destructive" : "default"}>
          {setup.active.source === "none" ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
          <AlertDescription>
            {setup.active.source === "dashboard" && (
              <>Email goes through <strong>{setup.active.server}</strong>.</>
            )}
            {setup.active.source === "variables" && (
              <>
                Email goes through the Vercel variables (<strong>{setup.active.server}</strong>). Add a server here to manage
                it from the dashboard instead.
              </>
            )}
            {setup.active.source === "none" && (
              <>No mail server is set up: password reset emails are not being sent. Add one to start.</>
            )}
          </AlertDescription>
        </Alert>
      )}
      {loadError && (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Servers</CardTitle>
          <CardDescription>
            The default server sends everything. Passwords are stored encrypted and are never shown again.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!setup ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : setup.servers.length === 0 ? (
            <p className="text-sm text-muted-foreground">No servers yet.</p>
          ) : (
            setup.servers.map((s) => (
              <div key={s.id} className="rounded-md border p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{s.name}</span>
                    {s.isDefault && (
                      <Badge className="gap-1">
                        <Star className="h-3 w-3" /> Default
                      </Badge>
                    )}
                    {!s.enabled && <Badge variant="secondary">Off</Badge>}
                    {s.lastTestOk === true && (
                      <Badge variant="outline" className="gap-1 text-emerald-700 border-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> Test passed
                      </Badge>
                    )}
                    {s.lastTestOk === false && (
                      <Badge variant="outline" className="gap-1 text-red-700 border-red-300">
                        <XCircle className="h-3 w-3" /> Test failed
                      </Badge>
                    )}
                    {s.lastTestOk === null && <Badge variant="outline">Not tested</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground font-mono">
                    {s.host}:{s.port} · {s.security} · {s.username ?? "no login"}
                    {s.username ? (s.hasPassword ? " · password saved" : " · no password") : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    From {s.fromName ? `${s.fromName} <${s.fromEmail}>` : s.fromEmail}
                    {s.replyTo ? ` · replies to ${s.replyTo}` : ""}
                  </p>
                  {s.lastTestOk === false && s.lastTestMessage && (
                    <p className="text-xs text-red-700 break-words">{s.lastTestMessage}</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!s.enabled}
                    onClick={() => {
                      setTestTarget(s)
                      setTestTo(userProfile?.email ?? "")
                      setTestResult(null)
                    }}
                  >
                    <Send className="h-4 w-4 mr-1.5" /> Send test
                  </Button>
                  {!s.isDefault && s.enabled && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => act({ action: "SET_DEFAULT", id: s.id }, `${s.name} is now the default.`)}
                    >
                      <Star className="h-4 w-4 mr-1.5" /> Make default
                    </Button>
                  )}
                  <Button size="sm" variant="outline" onClick={() => openEdit(s)}>
                    <Pencil className="h-4 w-4 mr-1.5" /> Edit
                  </Button>
                  <Button size="sm" variant="outline" className="text-red-700" onClick={() => setRemoving(s)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="text-base">Delivery log</CardTitle>
            <CardDescription>
              Every email the platform tried to send.
              {setup && (
                <>
                  {" "}Last 7 days: {setup.last7Days.SENT ?? 0} sent, {setup.last7Days.FAILED ?? 0} failed
                  {setup.last7Days.NOT_CONFIGURED ? `, ${setup.last7Days.NOT_CONFIGURED} not sent (no server)` : ""}.
                </>
              )}
            </CardDescription>
          </div>
          <Select value={purpose} onValueChange={setPurpose}>
            <SelectTrigger className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All emails</SelectItem>
              {Object.entries(PURPOSE_LABELS).map(([k, v]) => (
                <SelectItem key={k} value={k}>
                  {v}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent>
          {!setup || setup.deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When (IST)</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>To</TableHead>
                    <TableHead>Subject</TableHead>
                    <TableHead>Files</TableHead>
                    <TableHead>Result</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {setup.deliveries.map((d) => (
                    <TableRow key={d.id}>
                      <TableCell className="whitespace-nowrap text-xs">{fmtTime(d.created_at)}</TableCell>
                      <TableCell className="text-xs">{PURPOSE_LABELS[d.purpose] ?? d.purpose}</TableCell>
                      <TableCell className="text-xs max-w-[200px] truncate" title={d.recipients.join(", ")}>
                        {d.recipients.join(", ")}
                      </TableCell>
                      <TableCell className="text-xs max-w-[260px] truncate" title={d.subject}>
                        {d.subject}
                      </TableCell>
                      <TableCell className="text-xs">
                        {d.attachment_names.length
                          ? `${d.attachment_names.length} · ${fmtBytes(Number(d.attachment_bytes))}`
                          : "—"}
                      </TableCell>
                      <TableCell className="text-xs">
                        {d.status === "SENT" && <Badge className="bg-emerald-600">Sent</Badge>}
                        {d.status === "FAILED" && (
                          <span title={d.error ?? ""}>
                            <Badge variant="destructive">Failed</Badge>
                            <span className="block text-red-700 max-w-[240px] truncate">{d.error}</span>
                          </span>
                        )}
                        {d.status === "NOT_CONFIGURED" && <Badge variant="secondary">No server</Badge>}
                        {d.server && <span className="block text-muted-foreground">{d.server}</span>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Add / edit */}
      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          {form && (
            <form onSubmit={save} className="space-y-4">
              <DialogHeader>
                <DialogTitle>{form.id ? `Edit ${form.name}` : "Add mail server"}</DialogTitle>
                <DialogDescription>SMTP details from your email provider.</DialogDescription>
              </DialogHeader>

              {!form.id && (
                <div className="space-y-2">
                  <Label>Provider</Label>
                  <Select value={preset} onValueChange={applyPreset}>
                    <SelectTrigger>
                      <SelectValue placeholder="Pick a provider to fill in the server details" />
                    </SelectTrigger>
                    <SelectContent>
                      {PRESETS.map((p) => (
                        <SelectItem key={p.key} value={p.key}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {presetHelp && <p className="text-xs text-muted-foreground">{presetHelp}</p>}
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor="ms-name">Name</Label>
                <Input id="ms-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Cookhouse Gmail" required />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2 space-y-2">
                  <Label htmlFor="ms-host">Server (host)</Label>
                  <Input id="ms-host" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value.trim() })} placeholder="smtp.gmail.com" required />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ms-port">Port</Label>
                  <Input id="ms-port" inputMode="numeric" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value.replace(/\D/g, "") })} required />
                </div>
              </div>
              <div className="space-y-2">
                <Label>Encryption</Label>
                <Select value={form.security} onValueChange={(v) => setForm({ ...form, security: v as Security })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="SSL">SSL/TLS (usually port 465)</SelectItem>
                    <SelectItem value="STARTTLS">STARTTLS (usually port 587)</SelectItem>
                    <SelectItem value="NONE">None (relay without login only)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-2">
                  <Label htmlFor="ms-user">Username (login)</Label>
                  <Input id="ms-user" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="it-team@cookhouse.in" autoComplete="off" />
                  {!form.username.trim() && (form.password || (form.hasPassword && !form.clearPassword)) && (
                    <p className="text-xs text-amber-700">Add the username too: usually the full email address.</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ms-pass">Password</Label>
                  <Input
                    id="ms-pass"
                    type="password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value, clearPassword: false })}
                    placeholder={form.hasPassword && !form.clearPassword ? "Saved — leave blank to keep" : ""}
                    autoComplete="new-password"
                  />
                  {form.hasPassword && !form.password && (
                    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={form.clearPassword}
                        onChange={(e) => setForm({ ...form, clearPassword: e.target.checked })}
                      />
                      Remove the saved password
                    </label>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-2">
                  <Label htmlFor="ms-from-name">Sender name</Label>
                  <Input id="ms-from-name" value={form.fromName} onChange={(e) => setForm({ ...form, fromName: e.target.value })} placeholder="Cookhouse IT Team" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ms-from">Sender email</Label>
                  <Input id="ms-from" type="email" value={form.fromEmail} onChange={(e) => setForm({ ...form, fromEmail: e.target.value })} placeholder="it-team@cookhouse.in" required />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ms-reply">Replies go to (optional)</Label>
                <Input id="ms-reply" type="email" value={form.replyTo} onChange={(e) => setForm({ ...form, replyTo: e.target.value })} placeholder="Leave blank to use the sender email" />
              </div>
              <div className="flex flex-wrap gap-6">
                <label className="flex items-center gap-2 text-sm">
                  <Switch checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} /> On
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Switch checked={form.makeDefault} disabled={!form.enabled} onCheckedChange={(v) => setForm({ ...form, makeDefault: v })} /> Default server
                </label>
              </div>
              {form.username.toLowerCase().endsWith("@gmail.com") || form.host === "smtp.gmail.com" ? (
                <p className="text-xs text-muted-foreground">
                  Gmail needs an <strong>app password</strong>, not the normal password: Google Account → Security →
                  2-Step Verification → App passwords.
                </p>
              ) : null}
              {formError && (
                <Alert variant="destructive">
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setForm(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? "Saving…" : "Save"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Test */}
      <Dialog open={!!testTarget} onOpenChange={(o) => !o && setTestTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Send a test email</DialogTitle>
            <DialogDescription>Through {testTarget?.name}. Check the inbox and the spam folder.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="ms-test-to">Send to</Label>
            <Input id="ms-test-to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
          </div>
          {testResult && (
            <Alert variant={testResult.ok ? "default" : "destructive"}>
              {testResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
              <AlertDescription className="break-words">
                {testResult.ok ? `${testResult.message}. The server works.` : testResult.message}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTestTarget(null)}>
              Close
            </Button>
            <Button onClick={runTest} disabled={testing || !testTo.trim()}>
              {testing ? "Sending…" : "Send test"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Remove */}
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing?.isDefault
                ? "It is the default server. Until you choose another one, email goes through the Vercel variables if they are set, otherwise nothing is sent."
                : "Its saved password is deleted too. The delivery log is kept."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={() => {
                if (removing) act({ action: "DELETE", id: removing.id }, `Removed ${removing.name}.`)
                setRemoving(null)
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
