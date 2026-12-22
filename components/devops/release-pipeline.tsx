"use client"

import React, { useCallback, useEffect, useMemo, useState } from "react"
import { AlertTriangle, CheckCircle2, ChevronDown, CircleDot, ExternalLink, FlaskConical, GitBranch, GitCommitHorizontal, History, Loader2, PlayCircle, RefreshCw, Rocket, RotateCcw, ShieldCheck, ThumbsDown, ThumbsUp, Undo2, Workflow, XCircle, Mail } from "lucide-react"
import { Button } from "@/components/ui/button"
import { PageMailButton } from "@/components/mail/page-mail-button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { EmptyStatePanel, StatusPill, type WorkspaceTone } from "@/components/admin/workspace"
import { cn } from "@/lib/utils"

// ─── API ────────────────────────────────────────────────────────────────────

function readCsrfCookie(): string {
  if (typeof document === "undefined") return ""
  const match = document.cookie.match(/(?:^|;\s*)inhousefm_csrf=([^;]+)/)
  return match ? decodeURIComponent(match[1]) : ""
}

async function pipelineApi(method: "GET" | "POST", body?: unknown, query = "") {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (method === "POST") headers["x-csrf-token"] = readCsrfCookie()
  const res = await fetch(`/api/v1/workplace/devops/pipeline${query}`, {
    method,
    headers,
    credentials: "include",
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || data.title || `HTTP ${res.status}`)
  return data
}

// ─── Small helpers ──────────────────────────────────────────────────────────

const shortSha = (sha?: string | null) => (sha ? sha.slice(0, 7) : "—")

function timeAgo(iso?: string | null): string {
  if (!iso) return "—"
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
}

const RELEASE_TONE: Record<string, WorkspaceTone> = {
  IN_TESTING: "amber",
  QA_PASSED: "sky",
  QA_FAILED: "rose",
  GOING_LIVE: "violet",
  LIVE: "emerald",
  ROLLED_BACK: "rose",
  CANCELLED: "neutral",
}
const RELEASE_LABEL: Record<string, string> = {
  IN_TESTING: "In testing",
  QA_PASSED: "Passed testing",
  QA_FAILED: "Failed testing",
  GOING_LIVE: "Going live",
  LIVE: "Live",
  ROLLED_BACK: "Rolled back",
  CANCELLED: "Replaced",
}
const BUILD_TONE: Record<string, WorkspaceTone> = {
  PASSED: "emerald",
  DEPLOYED: "emerald",
  FAILED: "rose",
  RUNNING: "amber",
  QUEUED: "amber",
  BUILDING: "amber",
  INACTIVE: "neutral",
}

function CiPill({ ci }: { ci?: { build_status: string; run_url?: string | null } | null }) {
  if (!ci) return <StatusPill tone="neutral">No CI run</StatusPill>
  const pill = <StatusPill tone={BUILD_TONE[ci.build_status] ?? "neutral"}>CI {ci.build_status.toLowerCase()}</StatusPill>
  return ci.run_url ? (
    <a href={ci.run_url} target="_blank" rel="noreferrer" className="hover:opacity-80">
      {pill}
    </a>
  ) : (
    pill
  )
}

function OpenLink({ href, children }: { href?: string | null; children: React.ReactNode }) {
  if (!href) return null
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
    >
      {children}
      <ExternalLink className="h-3 w-3" />
    </a>
  )
}

const DEFAULT_CHECKLIST = [
  "Sign-in works (new password flow)",
  "Main pages open without errors",
  "The changed feature works as described",
  "Nothing that worked before is broken",
]

type Confirm = { title: string; body: React.ReactNode; action: () => Promise<void>; danger?: boolean } | null

// ─── Component ──────────────────────────────────────────────────────────────

export function ReleasePipeline() {
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null)
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [timelineFilter, setTimelineFilter] = useState<"all" | "production" | "staging" | "development">("all")

  const [roundTitle, setRoundTitle] = useState("")
  const [roundNotes, setRoundNotes] = useState("")
  const [roundSignoffs, setRoundSignoffs] = useState(1)
  const [testNotes, setTestNotes] = useState("")
  const [checks, setChecks] = useState<Record<string, boolean>>({})

  const load = useCallback(async (sync = true) => {
    try {
      const res = await pipelineApi("GET", undefined, sync ? "?sync=1" : "")
      setData(res)
      if (res.syncError) setMessage({ tone: "error", text: `GitHub sync: ${res.syncError}` })
    } catch (err: any) {
      setMessage({ tone: "error", text: err.message })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const t = setInterval(() => {
      if (document.visibilityState === "visible") load()
    }, 45_000)
    return () => clearInterval(t)
  }, [load])

  const run = async (key: string, body: unknown, ok: string): Promise<boolean> => {
    setBusy(key)
    setMessage(null)
    try {
      await pipelineApi("POST", body)
      setMessage({ tone: "ok", text: ok })
      await load(false)
      if ((body as any).action !== "SYNC") setTimeout(() => load(), 1500)
      return true
    } catch (err: any) {
      setMessage({ tone: "error", text: err.message })
      return false
    } finally {
      setBusy(null)
    }
  }

  const releases: any[] = data?.releases ?? []
  const openRelease = releases.find((r) => ["IN_TESTING", "QA_PASSED", "QA_FAILED"].includes(r.status))
  const liveRelease = releases.find((r) => ["LIVE", "GOING_LIVE"].includes(r.status))
  const can = data?.can ?? { test: false, request: false, approve: false }

  const timeline = useMemo(() => {
    const items: any[] = data?.timeline ?? []
    return timelineFilter === "all" ? items : items.filter((i) => i.environment === timelineFilter)
  }, [data, timelineFilter])

  if (loading) {
    return (
      <div className="flex items-center gap-2 p-8 text-sm text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading release pipeline…
      </div>
    )
  }

  if (!data?.configured) {
    return (
      <div className="space-y-4">
        {message && <Banner {...message} />}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Workflow className="h-4 w-4 text-indigo-600" /> Connect GitHub to switch on the release pipeline
            </CardTitle>
            <CardDescription>One-time setup by the repository owner. The token is stored encrypted and never shown again.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-slate-700">
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>
                On GitHub (repository owner), create a <b>fine-grained token</b> for this repository only, with{" "}
                <b>Contents: read &amp; write</b>, <b>Actions: read</b>, <b>Deployments: read</b> and <b>Metadata: read</b>.
              </li>
              <li>
                In the <b>DevOps &amp; Releases</b> tab: add a GitHub integration with base URL{" "}
                <code className="rounded bg-slate-100 px-1">https://api.github.com</code> and that token.
              </li>
              <li>Register the repository (owner/name) against that integration, then come back here.</li>
            </ol>
          </CardContent>
        </Card>
        <HowItWorks testing={data?.branches?.testing ?? "staging"} production={data?.branches?.production ?? "main"} />
      </div>
    )
  }

  const { production, testing, development } = data

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Workflow className="h-4 w-4 text-indigo-600" /> Release pipeline
          </h3>
          <p className="text-xs text-slate-500">
            {data.repo} · synced {timeAgo(data.lastSyncedAt ? new Date(data.lastSyncedAt).toISOString() : null)}
          </p>
        </div>
        <div className="flex gap-2">
          <PageMailButton page="inhouse-devops-pm" label="Email the team" />
          <Button size="sm" variant="outline" disabled={busy === "sync"} onClick={() => run("sync", { action: "SYNC" }, "Synced from GitHub.")}>
            {busy === "sync" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
            Sync from GitHub
          </Button>
        </div>
      </div>

      {message && <Banner {...message} />}

      <div className="grid gap-4 lg:grid-cols-3">
        {/* ── 1. Development ── */}
        <StageCard step={1} title="Development" subtitle="Branches being worked on" icon={GitBranch} tone="indigo">
          {development.length === 0 ? (
            <p className="text-xs text-slate-500">No development branches. Developers push a branch to GitHub to start.</p>
          ) : (
            <ul className="space-y-2">
              {development.map((b: any) => (
                <li key={b.branch_name} className="rounded-lg border border-slate-200 p-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-xs font-semibold text-slate-800">{b.branch_name}</p>
                      <p className="truncate text-xs text-slate-600">{String(b.message).split("\n")[0]}</p>
                      <p className="text-[11px] text-slate-400">
                        {b.author_name} · {timeAgo(b.committed_at)}
                      </p>
                    </div>
                    <CiPill ci={b.ci} />
                  </div>
                  {can.request && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="mt-2 h-7 w-full text-xs"
                      disabled={busy !== null}
                      onClick={() =>
                        setConfirm({
                          title: `Send ${b.branch_name} to testing?`,
                          body: (
                            <>
                              This merges <b>{b.branch_name}</b> into <b>{data.branches.testing}</b>. Vercel then rebuilds the
                              testing site (with the test database) in about 4 minutes.
                            </>
                          ),
                          action: async () => void run(`send-${b.branch_name}`, { action: "SEND_TO_TESTING", branch: b.branch_name }, `${b.branch_name} sent to testing. The testing site rebuilds in ~4 minutes.`),
                        })
                      }
                    >
                      <FlaskConical className="mr-1 h-3.5 w-3.5" /> Send to testing
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </StageCard>

        {/* ── 2. Testing ── */}
        <StageCard step={2} title="Testing" subtitle={`Branch ${data.branches.testing} · test database`} icon={FlaskConical} tone="amber">
          <EnvSummary head={testing.head} deployment={testing.deployment} ci={testing.ci} linkLabel="Open testing site" />

          {openRelease ? (
            <div className="mt-3 space-y-2 rounded-lg border border-amber-200 bg-amber-50/50 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-900">
                  {openRelease.release_number} · {openRelease.title}
                </p>
                <StatusPill tone={RELEASE_TONE[openRelease.status]}>{RELEASE_LABEL[openRelease.status]}</StatusPill>
              </div>
              {openRelease.notes && <p className="whitespace-pre-line text-xs text-slate-600">{openRelease.notes}</p>}
              <p className="text-[11px] text-slate-500">
                Commit {shortSha(openRelease.commit_sha)} · needs {openRelease.required_signoffs} pass
                {openRelease.required_signoffs > 1 ? "es" : ""} · ticket {openRelease.change_ticket}
              </p>
              <SignoffList signoffs={openRelease.signoffs} />

              {can.test && (
                <div className="space-y-2 border-t border-amber-200 pt-2">
                  <p className="text-xs font-semibold text-slate-700">Your test result</p>
                  {DEFAULT_CHECKLIST.map((item) => (
                    <label key={item} className="flex items-center gap-2 text-xs text-slate-700">
                      <Checkbox checked={Boolean(checks[item])} onCheckedChange={(v) => setChecks((c) => ({ ...c, [item]: Boolean(v) }))} />
                      {item}
                    </label>
                  ))}
                  <Textarea
                    value={testNotes}
                    onChange={(e) => setTestNotes(e.target.value)}
                    placeholder="What you tested; for a failure, what went wrong and where"
                    className="min-h-[60px] text-xs"
                  />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      className="h-8 flex-1 bg-emerald-600 text-xs hover:bg-emerald-700"
                      disabled={busy !== null}
                      onClick={() =>
                        run("pass", {
                          action: "SIGN_OFF",
                          releaseId: openRelease.id,
                          verdict: "PASS",
                          notes: testNotes || undefined,
                          checklist: DEFAULT_CHECKLIST.map((item) => ({ item, ok: Boolean(checks[item]) })),
                        }, "Marked as passed.").then((ok) => ok && setTestNotes(""))
                      }
                    >
                      <ThumbsUp className="mr-1 h-3.5 w-3.5" /> Pass
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-8 flex-1 text-xs"
                      disabled={busy !== null}
                      onClick={() =>
                        run("fail", {
                          action: "SIGN_OFF",
                          releaseId: openRelease.id,
                          verdict: "FAIL",
                          notes: testNotes || undefined,
                          checklist: DEFAULT_CHECKLIST.map((item) => ({ item, ok: Boolean(checks[item]) })),
                        }, "Marked as failed. The developer has been shown your notes.").then((ok) => ok && setTestNotes(""))
                      }
                    >
                      <ThumbsDown className="mr-1 h-3.5 w-3.5" /> Fail
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="mt-3 text-xs text-slate-500">No testing round open.</p>
          )}

          {openRelease && (
            <Button asChild size="sm" variant="outline" className="mt-3 h-8 w-full text-xs">
              <a href="/admin/mail-settings?compose=tester_invite">
                <Mail className="mr-1 h-3.5 w-3.5" /> Email testers the Testing link
              </a>
            </Button>
          )}

          {can.request && testing.deployment?.deploy_status === "DEPLOYED" && (
            <Collapsible className="mt-3">
              <CollapsibleTrigger asChild>
                <Button size="sm" variant="outline" className="h-8 w-full text-xs">
                  <PlayCircle className="mr-1 h-3.5 w-3.5" /> {openRelease ? "Start a new testing round" : "Ask testers to test this version"}
                  <ChevronDown className="ml-auto h-3.5 w-3.5" />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2 space-y-2">
                <Input value={roundTitle} onChange={(e) => setRoundTitle(e.target.value)} placeholder="What changed (e.g. Stock roles + SQL login)" className="h-8 text-xs" />
                <Textarea value={roundNotes} onChange={(e) => setRoundNotes(e.target.value)} placeholder="What testers should check" className="min-h-[60px] text-xs" />
                <label className="flex items-center gap-2 text-xs text-slate-600">
                  Passes needed
                  <Input type="number" min={1} max={10} value={roundSignoffs} onChange={(e) => setRoundSignoffs(Number(e.target.value) || 1)} className="h-7 w-16 text-xs" />
                </label>
                <Button
                  size="sm"
                  className="h-8 w-full text-xs"
                  disabled={busy !== null || roundTitle.trim().length < 3}
                  onClick={() =>
                    run("round", { action: "START_TESTING", title: roundTitle, notes: roundNotes || undefined, requiredSignoffs: roundSignoffs }, "Testing round started. Testers can now sign off.").then((ok) => {
                      if (!ok) return
                      setRoundTitle("")
                      setRoundNotes("")
                    })
                  }
                >
                  Start testing round on {shortSha(testing.deployment?.commit_sha)}
                </Button>
              </CollapsibleContent>
            </Collapsible>
          )}
        </StageCard>

        {/* ── 3. Live ── */}
        <StageCard step={3} title="Live" subtitle={`Branch ${data.branches.production} · real users`} icon={Rocket} tone="emerald">
          <EnvSummary head={production.head} deployment={production.deployment} ci={production.ci} linkLabel="Open live site" />

          {openRelease?.status === "QA_PASSED" && can.approve && (
            <Button
              className="mt-3 h-9 w-full bg-emerald-600 hover:bg-emerald-700"
              disabled={busy !== null}
              onClick={() =>
                setConfirm({
                  title: `Put ${openRelease.release_number} live?`,
                  body: (
                    <>
                      Live moves to exactly the tested commit <b>{shortSha(openRelease.commit_sha)}</b> ({openRelease.title}). Vercel
                      deploys it to all users in about 4 minutes. You can roll back afterwards.
                    </>
                  ),
                  action: async () => void run("live", { action: "GO_LIVE", releaseId: openRelease.id }, `${openRelease.release_number} is going live. Vercel is deploying it now.`),
                })
              }
            >
              <Rocket className="mr-1.5 h-4 w-4" /> Go live with {openRelease.release_number}
            </Button>
          )}
          {openRelease && openRelease.status !== "QA_PASSED" && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5" /> {openRelease.release_number} can go live once it passes testing.
            </p>
          )}

          {liveRelease && (
            <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/50 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-900">
                  {liveRelease.release_number} · {liveRelease.title}
                </p>
                <StatusPill tone={RELEASE_TONE[liveRelease.status]}>{RELEASE_LABEL[liveRelease.status]}</StatusPill>
              </div>
              <p className="text-[11px] text-slate-500">
                Approved by {liveRelease.approved_by_name}
                {liveRelease.self_approved ? " (self-approved)" : ""} · {timeAgo(liveRelease.approved_at)}
              </p>
              {can.approve && (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2 h-7 w-full border-rose-200 text-xs text-rose-700 hover:bg-rose-50"
                  disabled={busy !== null}
                  onClick={() =>
                    setConfirm({
                      danger: true,
                      title: `Roll back ${liveRelease.release_number}?`,
                      body: (
                        <>
                          Live goes back to <b>{shortSha(liveRelease.previous_production_sha)}</b>, the version before this release.
                          Vercel redeploys it in about 4 minutes. Database changes made by this release are not undone.
                        </>
                      ),
                      action: async () => void run("rollback", { action: "ROLLBACK", releaseId: liveRelease.id }, `${liveRelease.release_number} rolled back. Vercel is redeploying the previous version.`),
                    })
                  }
                >
                  <Undo2 className="mr-1 h-3.5 w-3.5" /> Roll back
                </Button>
              )}
            </div>
          )}
        </StageCard>
      </div>

      <HowItWorks testing={data.branches.testing} production={data.branches.production} />

      {/* ── Release history ── */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <History className="h-4 w-4 text-slate-500" /> Releases
          </CardTitle>
        </CardHeader>
        <CardContent>
          {releases.length === 0 ? (
            <EmptyStatePanel compact title="No releases yet" description="Start a testing round on the Testing column to create the first release." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-left text-slate-500">
                  <tr>
                    <th className="py-1.5 pr-3 font-medium">Release</th>
                    <th className="py-1.5 pr-3 font-medium">Status</th>
                    <th className="py-1.5 pr-3 font-medium">Commit</th>
                    <th className="py-1.5 pr-3 font-medium">Tests</th>
                    <th className="py-1.5 pr-3 font-medium">Requested</th>
                    <th className="py-1.5 pr-3 font-medium">Approved</th>
                    <th className="py-1.5 font-medium">Live</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {releases.map((r) => (
                    <tr key={r.id}>
                      <td className="py-1.5 pr-3">
                        <span className="font-semibold">{r.release_number}</span> {r.title}
                      </td>
                      <td className="py-1.5 pr-3">
                        <StatusPill tone={RELEASE_TONE[r.status]}>{RELEASE_LABEL[r.status]}</StatusPill>
                      </td>
                      <td className="py-1.5 pr-3 font-mono">{shortSha(r.commit_sha)}</td>
                      <td className="py-1.5 pr-3">
                        {r.signoffs.filter((s: any) => s.verdict === "PASS").length} pass / {r.signoffs.filter((s: any) => s.verdict === "FAIL").length} fail
                      </td>
                      <td className="py-1.5 pr-3">{r.requested_by_name}</td>
                      <td className="py-1.5 pr-3">
                        {r.approved_by_name ?? "—"}
                        {r.self_approved ? " (self)" : ""}
                      </td>
                      <td className="py-1.5">{r.live_at ? timeAgo(r.live_at) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Timeline ── */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <GitCommitHorizontal className="h-4 w-4 text-slate-500" /> CI/CD timeline
          </CardTitle>
          <div className="flex gap-1">
            {(["all", "production", "staging", "development"] as const).map((f) => (
              <button
                key={f}
                onClick={() => setTimelineFilter(f)}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                  timelineFilter === f ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-50"
                )}
              >
                {f === "all" ? "All" : f === "production" ? "Live" : f === "staging" ? "Testing" : "Development"}
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {timeline.length === 0 ? (
            <EmptyStatePanel compact title="Nothing here yet" description="Pushes, CI runs, deployments, test results and releases appear here." />
          ) : (
            <ol className="relative space-y-3 border-l border-slate-200 pl-5">
              {timeline.map((t: any, i: number) => (
                <TimelineRow key={`${t.kind}-${t.sha}-${t.at}-${i}`} item={t} />
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="text-sm text-slate-600">{confirm?.body}</div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={confirm?.danger ? "bg-rose-600 hover:bg-rose-700" : undefined}
              onClick={() => {
                const c = confirm
                setConfirm(null)
                c?.action()
              }}
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

// ─── Pieces ─────────────────────────────────────────────────────────────────

function Banner({ tone, text }: { tone: "ok" | "error"; text: string }) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
        tone === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-800"
      )}
    >
      {tone === "ok" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
      {text}
    </div>
  )
}

const STAGE_TONES = {
  indigo: "bg-indigo-600",
  amber: "bg-amber-500",
  emerald: "bg-emerald-600",
} as const

function StageCard({
  step,
  title,
  subtitle,
  icon: Icon,
  tone,
  children,
}: {
  step: number
  title: string
  subtitle: string
  icon: React.ComponentType<{ className?: string }>
  tone: keyof typeof STAGE_TONES
  children: React.ReactNode
}) {
  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-2">
        <div className="flex items-center gap-2">
          <span className={cn("flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold text-white", STAGE_TONES[tone])}>{step}</span>
          <CardTitle className="flex items-center gap-1.5 text-sm">
            <Icon className="h-4 w-4 text-slate-500" /> {title}
          </CardTitle>
        </div>
        <CardDescription className="text-xs">{subtitle}</CardDescription>
      </CardHeader>
      <CardContent className="flex-1">{children}</CardContent>
    </Card>
  )
}

function EnvSummary({ head, deployment, ci, linkLabel }: { head: any; deployment: any; ci: any; linkLabel: string }) {
  if (!head && !deployment) return <p className="text-xs text-slate-500">Nothing deployed here yet.</p>
  return (
    <div className="space-y-1.5 rounded-lg border border-slate-200 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs font-semibold text-slate-800">{shortSha(deployment?.commit_sha ?? head?.commit_sha)}</span>
        <div className="flex gap-1">
          <CiPill ci={ci} />
          {deployment && <StatusPill tone={BUILD_TONE[deployment.deploy_status] ?? "neutral"}>{String(deployment.deploy_status).toLowerCase()}</StatusPill>}
        </div>
      </div>
      {head && <p className="line-clamp-2 text-xs text-slate-600">{String(head.message).split("\n")[0]}</p>}
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>{timeAgo(deployment?.deployed_at ?? head?.committed_at)}</span>
        <OpenLink href={deployment?.environment_url}>{linkLabel}</OpenLink>
      </div>
    </div>
  )
}

function SignoffList({ signoffs }: { signoffs: any[] }) {
  if (!signoffs?.length) return <p className="text-xs text-slate-500">No tester has signed off yet.</p>
  return (
    <ul className="space-y-1">
      {signoffs.map((s) => (
        <li key={s.testerId} className="flex items-start gap-1.5 text-xs">
          {s.verdict === "PASS" ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 text-emerald-600" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 text-rose-600" />}
          <span>
            <b>{s.tester}</b> {s.verdict === "PASS" ? "passed" : "failed"} it · {timeAgo(s.at)}
            {s.notes && <span className="block text-slate-500">“{s.notes}”</span>}
          </span>
        </li>
      ))}
    </ul>
  )
}

const KIND_ICON: Record<string, { icon: React.ComponentType<{ className?: string }>; color: string }> = {
  commit: { icon: GitCommitHorizontal, color: "text-slate-500" },
  ci: { icon: CircleDot, color: "text-sky-600" },
  deploy: { icon: Rocket, color: "text-indigo-600" },
  release: { icon: FlaskConical, color: "text-amber-600" },
  signoff: { icon: ThumbsUp, color: "text-emerald-600" },
  approval: { icon: ShieldCheck, color: "text-violet-600" },
  live: { icon: CheckCircle2, color: "text-emerald-600" },
  rollback: { icon: RotateCcw, color: "text-rose-600" },
}
const ENV_LABEL: Record<string, string> = { production: "Live", staging: "Testing", development: "Development" }

function TimelineRow({ item }: { item: any }) {
  const k = KIND_ICON[item.kind] ?? KIND_ICON.commit
  const Icon = item.kind === "signoff" && item.status === "FAIL" ? ThumbsDown : k.icon
  const color = item.kind === "signoff" && item.status === "FAIL" ? "text-rose-600" : item.status === "FAILED" ? "text-rose-600" : k.color
  return (
    <li className="relative">
      <span className="absolute -left-[27px] top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-white">
        <Icon className={cn("h-3.5 w-3.5", color)} />
      </span>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-xs font-medium text-slate-800">{item.title}</span>
        {item.environment && <span className="text-[10px] uppercase tracking-wide text-slate-400">{ENV_LABEL[item.environment]}</span>}
        {item.url && <OpenLink href={item.url}>open</OpenLink>}
      </div>
      <p className="text-[11px] text-slate-500">
        {timeAgo(item.at)}
        {item.actor ? ` · ${item.actor}` : ""}
        {item.sha ? ` · ${shortSha(item.sha)}` : ""}
        {item.detail ? ` · ${item.detail}` : ""}
      </p>
    </li>
  )
}

function HowItWorks({ testing, production }: { testing: string; production: string }) {
  return (
    <Collapsible>
      <Card>
        <CollapsibleTrigger asChild>
          <button className="flex w-full items-center justify-between px-4 py-3 text-left">
            <span className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <ShieldCheck className="h-4 w-4 text-indigo-600" /> How a change reaches users
            </span>
            <ChevronDown className="h-4 w-4 text-slate-400" />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent className="pt-0">
            <ol className="grid gap-3 text-xs text-slate-700 md:grid-cols-5">
              {[
                ["Build", "The developer works on a branch (e.g. feature/stock-lock) and pushes it. CI runs the tests on every push; Vercel makes a private preview."],
                ["Send to testing", `When the branch is ready, “Send to testing” merges it into ${testing}. The testing site rebuilds with the test database, so real data is never touched.`],
                ["Test", "The developer starts a testing round with notes. Testers open the testing site, check it, and press Pass or Fail (a failure needs a reason)."],
                ["Go live", `Once enough testers pass it, an approver presses “Go live”. ${production} moves to exactly the tested version and Vercel deploys it to everyone.`],
                ["Roll back", "If something is wrong after release, “Roll back” puts the previous version back within minutes. Everything is recorded in the timeline."],
              ].map(([title, body], i) => (
                <li key={title} className="rounded-lg border border-slate-200 p-2.5">
                  <p className="mb-1 font-semibold text-slate-900">
                    {i + 1}. {title}
                  </p>
                  <p className="text-slate-600">{body}</p>
                </li>
              ))}
            </ol>
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  )
}
