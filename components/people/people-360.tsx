"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import {
  Activity,
  Building2,
  ChevronRight,
  Contact,
  ExternalLink,
  IndianRupee,
  KeyRound,
  Lock,
  Mail,
  MapPin,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
} from "lucide-react"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  EmptyStatePanel,
  KpiMetricStrip,
  ShimmerBlock,
  StatusPill,
  TONE_CLASSES,
  WorkspaceHeader,
  WorkspacePageShell,
  WorkspaceSkeleton,
  type WorkspaceTone,
} from "@/components/admin/workspace"
import { ENVIRONMENTS, roleLabel, type OrgType } from "@/components/admin/environments"
import { platformFetch } from "@/lib/platform-fetch"
import { cn } from "@/lib/utils"
import type { PeopleList, Person360 } from "@/src/core/iam/people-360.service"

const API = "/api/v1/platform/people-360"
const ENV_TONE: Record<OrgType, WorkspaceTone> = { PLATFORM_OPERATOR: "violet", VENDOR: "indigo", CLIENT: "sky" }
const SENSITIVITY_TONE: Record<string, WorkspaceTone> = { CONFIDENTIAL: "amber", HR_RESTRICTED: "rose", SYSTEM: "violet" }
const SENSITIVITY_LABEL: Record<string, string> = { CONFIDENTIAL: "Confidential", HR_RESTRICTED: "HR only", SYSTEM: "System" }

function formatWhen(value: string | null | undefined, withTime = true): string {
  if (!value) return "Never"
  return new Date(value).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
    timeZone: "Asia/Kolkata",
  })
}

function inr(n: number | null | undefined): string {
  return typeof n === "number" ? `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}` : "—"
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?"
}

function EnvBadge({ orgType, label }: { orgType: OrgType; label?: string }) {
  const tone = TONE_CLASSES[ENV_TONE[orgType] ?? "neutral"]
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", tone.pill)}>
      <span className={cn("h-1.5 w-1.5 rounded-full", tone.dot)} />
      {label ?? ENVIRONMENTS[orgType]?.label ?? orgType}
    </span>
  )
}

function Section({ title, icon: Icon, children, aside }: { title: string; icon?: typeof Users; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          {Icon && <Icon aria-hidden="true" className="h-4 w-4 text-indigo-600" />}
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-slate-500">{label}</dt>
      <dd className="truncate text-sm text-slate-800">{children}</dd>
    </div>
  )
}

function Muted({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-slate-500">{children}</p>
}

export function People360() {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const selectedId = searchParams.get("id")

  const [list, setList] = useState<PeopleList | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [loadingList, setLoadingList] = useState(false)
  const [q, setQ] = useState("")
  const [orgId, setOrgId] = useState("all")
  const [envFilter, setEnvFilter] = useState<"all" | OrgType>("all")

  const [person, setPerson] = useState<Person360 | null>(null)
  const [personError, setPersonError] = useState<string | null>(null)
  const [loadingPerson, setLoadingPerson] = useState(false)

  const loadList = useCallback(async () => {
    setLoadingList(true)
    setListError(null)
    try {
      const params = new URLSearchParams()
      if (q.trim()) params.set("q", q.trim())
      if (orgId !== "all") params.set("orgId", orgId)
      setList(await platformFetch<PeopleList>(`${API}?${params}`))
    } catch (e) {
      setListError(e instanceof Error ? e.message : "Could not load people.")
    } finally {
      setLoadingList(false)
    }
  }, [q, orgId])

  useEffect(() => {
    const t = setTimeout(loadList, q ? 250 : 0)
    return () => clearTimeout(t)
  }, [loadList, q])

  useEffect(() => {
    if (!selectedId) {
      setPerson(null)
      return
    }
    let active = true
    setLoadingPerson(true)
    setPersonError(null)
    platformFetch<Person360>(`${API}?id=${encodeURIComponent(selectedId)}`)
      .then((p) => active && setPerson(p))
      .catch((e) => active && setPersonError(e instanceof Error ? e.message : "Could not load this person."))
      .finally(() => active && setLoadingPerson(false))
    return () => {
      active = false
    }
  }, [selectedId])

  const select = (id: string) => router.replace(`${pathname}?id=${id}`, { scroll: false })

  const people = useMemo(() => {
    const rows = list?.people ?? []
    return envFilter === "all" ? rows : rows.filter((p) => p.memberships.some((m) => m.orgType === envFilter))
  }, [list, envFilter])

  const metrics = useMemo(() => {
    const rows = list?.people ?? []
    const since = Date.now() - 30 * 86400000
    return [
      { key: "people", label: "People", value: rows.length.toLocaleString("en-IN"), icon: Users, tone: "indigo" as const },
      { key: "signin", label: "Can sign in", value: rows.filter((p) => p.canSignIn).length.toLocaleString("en-IN"), icon: KeyRound, tone: "emerald" as const, hint: "Have a password" },
      { key: "active", label: "Signed in, last 30 days", value: rows.filter((p) => p.lastLoginAt && Date.parse(p.lastLoginAt) > since).length.toLocaleString("en-IN"), icon: UserCheck, tone: "sky" as const },
      {
        key: "orgs",
        label: list?.scope === "platform" ? "Organisations" : "Without sign-in",
        value: (list?.scope === "platform" ? list.orgs.length : rows.filter((p) => !p.canSignIn).length).toLocaleString("en-IN"),
        icon: list?.scope === "platform" ? Building2 : Lock,
        tone: (list?.scope === "platform" ? "violet" : "amber") as WorkspaceTone,
      },
    ]
  }, [list])

  if (!list && loadingList && !listError) return <WorkspaceSkeleton />

  const scopeText =
    list?.scope === "platform"
      ? "Everyone in every organisation. Pick a person to see their access, mail and pay in one place."
      : "Everyone in your organisation. Pick a person to see their access, mail and pay in one place."

  return (
    <WorkspacePageShell>
      <WorkspaceHeader
        title="People 360"
        icon={Contact}
        description={scopeText}
        recordCount={list ? people.length : null}
        recordLabel="people"
        onRefresh={loadList}
        refreshing={loadingList}
      />
      <KpiMetricStrip metrics={metrics} loading={!list} />

      {listError && (
        <Alert variant="destructive">
          <AlertDescription>{listError}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
        {/* Directory */}
        <aside className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-sm lg:sticky lg:top-[calc(var(--workspace-sticky-top,0px)+6rem)] lg:max-h-[calc(100vh-11rem)]">
          <div className="space-y-2 border-b border-slate-100 p-3">
            <div className="relative">
              <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or email" className="pl-8" aria-label="Search people" />
            </div>
            <div className="flex gap-2">
              {list?.scope === "platform" && (
                <Select value={orgId} onValueChange={setOrgId}>
                  <SelectTrigger className="h-8 flex-1 text-xs" aria-label="Organisation">
                    <SelectValue placeholder="All organisations" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All organisations</SelectItem>
                    {list.orgs.map((o) => (
                      <SelectItem key={o.id} value={o.id}>
                        {o.name} ({o.members})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {list?.scope === "platform" && (
                <Select value={envFilter} onValueChange={(v) => setEnvFilter(v as typeof envFilter)}>
                  <SelectTrigger className="h-8 w-32 text-xs" aria-label="Environment">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="PLATFORM_OPERATOR">Platform</SelectItem>
                    <SelectItem value="VENDOR">Vendor</SelectItem>
                    <SelectItem value="CLIENT">Company</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>
          <ul className="max-h-[60vh] flex-1 overflow-y-auto p-1.5 lg:max-h-none" aria-label="People">
            {people.length === 0 && !loadingList && (
              <li className="p-4 text-center text-sm text-slate-500">No one matches. Clear the search or pick another organisation.</li>
            )}
            {people.map((p) => {
              const active = p.id === selectedId
              const firstRole = p.memberships.flatMap((m) => m.roles)[0]
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => select(p.id)}
                    aria-current={active ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500",
                      active ? "border-indigo-200 bg-indigo-50" : "border-transparent hover:bg-slate-50"
                    )}
                  >
                    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold", active ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-600")}>
                      {initials(p.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-slate-900">{p.name}</span>
                        {!p.canSignIn && <Lock aria-label="No sign-in" className="h-3 w-3 shrink-0 text-slate-400" />}
                      </span>
                      <span className="block truncate text-[11px] text-slate-500">
                        {[firstRole && roleLabel(firstRole), p.memberships.map((m) => m.orgName).join(", ")].filter(Boolean).join(" in ")}
                      </span>
                    </span>
                    <span className="flex shrink-0 gap-0.5">
                      {[...new Set(p.memberships.map((m) => m.orgType))].map((t) => (
                        <span key={t} title={ENVIRONMENTS[t]?.label} className={cn("h-2 w-2 rounded-full", TONE_CLASSES[ENV_TONE[t]].dot)} />
                      ))}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </aside>

        {/* Person */}
        <div className="min-w-0">
          {!selectedId && (
            <EmptyStatePanel icon={Contact} title="Pick a person" description="Their organisations, roles, permissions, mail settings, pay and recent activity open here." />
          )}
          {selectedId && personError && (
            <Alert variant="destructive">
              <AlertDescription>{personError}</AlertDescription>
            </Alert>
          )}
          {selectedId && loadingPerson && !person && (
            <div className="space-y-3">
              <ShimmerBlock className="h-28 w-full rounded-xl" />
              <ShimmerBlock className="h-64 w-full rounded-xl" />
            </div>
          )}
          {person && !personError && <PersonDetail person={person} />}
        </div>
      </div>
    </WorkspacePageShell>
  )
}

function PersonDetail({ person: data }: { person: Person360 }) {
  const { person, access, mail, pay, activity, employee, legacy } = data
  const permissionCount = new Set(access.flatMap((a) => a.permissions.map((p) => p.key))).size

  return (
    <div className="space-y-4">
      {/* Identity */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-lg font-semibold text-white">
            {initials(person.name)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-lg font-bold text-slate-900">{person.name}</h2>
              <StatusPill status={person.status} />
              {access.map((a) => (
                <EnvBadge key={a.membershipId} orgType={a.orgType} label={a.orgName} />
              ))}
            </div>
            <p className="mt-0.5 truncate text-sm text-slate-600">
              {[person.email, person.phone].filter(Boolean).join(", ") || "No email or phone"}
            </p>
            <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Fact label="Last sign-in">{formatWhen(person.lastLoginAt)}</Fact>
              <Fact label="Sign-in">{person.canSignIn ? (person.mustChangePassword ? "Must set password" : "Password set") : "No password"}</Fact>
              <Fact label="Two-step sign-in">{person.mfaEnabled ? "On" : "Off"}</Fact>
              <Fact label="Account created">{formatWhen(person.createdAt, false)}</Fact>
            </dl>
          </div>
        </div>
      </div>

      <Tabs defaultValue="overview">
        <TabsList className="flex w-full flex-wrap justify-start">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="access">Access ({permissionCount})</TabsTrigger>
          <TabsTrigger value="mail">Mail</TabsTrigger>
          <TabsTrigger value="pay">Pay</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4 space-y-4">
          {access.map((a) => (
            <Section key={a.membershipId} title={a.orgName} icon={Building2} aside={<EnvBadge orgType={a.orgType} />}>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Fact label="Designation">{a.designation || "—"}</Fact>
                <Fact label="Department">{a.department || "—"}</Fact>
                <Fact label="Employee code">{a.employeeCode || "—"}</Fact>
                <Fact label="Membership">{a.status === "ACTIVE" ? `Active since ${formatWhen(a.effectiveFrom, false)}` : a.status}</Fact>
              </dl>
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {a.roles.length ? (
                  a.roles.map((r) => (
                    <span key={r.slug} className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", TONE_CLASSES.indigo.pill)}>
                      {r.name}
                      {r.expiresAt && <span className="font-normal"> until {formatWhen(r.expiresAt, false)}</span>}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-slate-500">No role</span>
                )}
              </div>
              <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-600">
                <MapPin aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" />
                {a.locations.length ? a.locations.join(", ") : "All locations of this organisation"}
              </p>
            </Section>
          ))}

          <div className="grid gap-4 md:grid-cols-2">
            <Section title="Employee record" icon={Contact}>
              {employee ? (
                <>
                  <dl className="grid grid-cols-2 gap-3">
                    <Fact label="Code">{employee.code}</Fact>
                    <Fact label="Status">{employee.status}</Fact>
                    <Fact label="Designation">{employee.designation}</Fact>
                    <Fact label="Joined">{formatWhen(employee.joiningDate, false)}</Fact>
                  </dl>
                  <Link href={`/admin/inhouse-people/${employee.id}`} className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline">
                    Open HR profile <ExternalLink aria-hidden="true" className="h-3 w-3" />
                  </Link>
                </>
              ) : (
                <Muted>No HR employee record. Add one in People and Roles to track leave, attendance and pay.</Muted>
              )}
            </Section>
            <Section title="Older app profile" icon={ShieldCheck}>
              {legacy ? (
                <dl className="grid grid-cols-2 gap-3">
                  <Fact label="Type">{legacy.userType.replace(/_/g, " ")}</Fact>
                  <Fact label="Role">{legacy.roleKey ? legacy.roleKey.replace(/_/g, " ").toLowerCase() : "—"}</Fact>
                  <Fact label="Vendor">{legacy.vendorName || "—"}</Fact>
                  <Fact label="Companies">{legacy.companyNames.length ? legacy.companyNames.join(", ") : "—"}</Fact>
                </dl>
              ) : (
                <Muted>No profile in the older pages. Only the new workspaces apply.</Muted>
              )}
            </Section>
          </div>
        </TabsContent>

        <TabsContent value="access" className="mt-4 space-y-4">
          {access.map((a) => (
            <Section key={a.membershipId} title={`Permissions in ${a.orgName}`} icon={KeyRound} aside={<span className="text-xs text-slate-500">{a.permissions.length} permissions</span>}>
              {a.grants.length > 0 && (
                <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50/50 p-3">
                  <p className="text-xs font-semibold text-amber-900">Given directly, outside a role</p>
                  <ul className="mt-1 space-y-0.5">
                    {a.grants.map((g, i) => (
                      <li key={i} className="text-xs text-amber-900">
                        <span className="font-medium">{g.label}</span>: {g.reason}
                        {g.expiresAt && ` (until ${formatWhen(g.expiresAt, false)})`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {a.permissions.length === 0 ? (
                <Muted>No permissions in this organisation.</Muted>
              ) : (
                <div className="space-y-2">
                  {Object.entries(
                    a.permissions.reduce<Record<string, typeof a.permissions>>((acc, p) => {
                      ;(acc[p.domain] ??= []).push(p)
                      return acc
                    }, {})
                  ).map(([domain, perms]) => (
                    <details key={domain} className="group rounded-lg border border-slate-200 bg-slate-50/60">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-medium text-slate-800">
                        <span className="flex items-center gap-1.5">
                          <ChevronRight aria-hidden="true" className="h-4 w-4 text-slate-400 transition-transform group-open:rotate-90" />
                          <span className="capitalize">{domain.replace(/_/g, " ")}</span>
                        </span>
                        <span className="text-xs font-normal text-slate-500">{perms.length}</span>
                      </summary>
                      <ul className="divide-y divide-slate-100 border-t border-slate-200 bg-white">
                        {perms.map((p) => (
                          <li key={p.key} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0">
                              <p className="text-sm text-slate-800">{p.description}</p>
                              <p className="font-mono text-[11px] text-slate-400">{p.key}</p>
                            </div>
                            <div className="flex flex-wrap gap-1 sm:justify-end">
                              {SENSITIVITY_TONE[p.sensitivity] && (
                                <span className={cn("rounded-full border px-1.5 py-0.5 text-[10px] font-medium", TONE_CLASSES[SENSITIVITY_TONE[p.sensitivity]].pill)}>
                                  {SENSITIVITY_LABEL[p.sensitivity]}
                                </span>
                              )}
                              {p.sources.map((s) => (
                                <span key={s} className={cn("rounded-full border px-1.5 py-0.5 text-[10px]", s.startsWith("Direct") ? TONE_CLASSES.amber.pill : TONE_CLASSES.neutral.pill)}>
                                  {s}
                                </span>
                              ))}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))}
                </div>
              )}
            </Section>
          ))}
        </TabsContent>

        <TabsContent value="mail" className="mt-4 space-y-4">
          <Section title="What they can do" icon={Mail}>
            <div className="flex flex-wrap gap-1.5">
              {[
                { on: mail.canSend, label: "Send emails" },
                { on: mail.canApprove, label: "Approve automations" },
                { on: mail.canManage, label: "Manage Mail Center" },
                { on: mail.isTester, label: "Gets tester invites" },
              ].map((x) => (
                <span key={x.label} className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", x.on ? TONE_CLASSES.emerald.pill : TONE_CLASSES.neutral.pill)}>
                  {x.on ? "Yes" : "No"}: {x.label}
                </span>
              ))}
            </div>
          </Section>
          <div className="grid gap-4 md:grid-cols-2">
            <Section title="Automations they receive" icon={Activity}>
              {mail.automations.length ? (
                <ul className="space-y-2">
                  {mail.automations.map((a) => (
                    <li key={a.id} className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm text-slate-800">{a.name}</p>
                        <p className="text-[11px] text-slate-500">{a.why}</p>
                      </div>
                      <StatusPill status={a.status === "PENDING_APPROVAL" ? "pending" : a.status.toLowerCase()} />
                    </li>
                  ))}
                </ul>
              ) : (
                <Muted>Not in any automation.</Muted>
              )}
            </Section>
            <Section title="Report defaults" icon={Mail}>
              {mail.reportDefaults.length ? (
                <ul className="space-y-1.5">
                  {mail.reportDefaults.map((r) => (
                    <li key={r.reportKey} className="flex items-center justify-between text-sm text-slate-800">
                      {r.label}
                      <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", TONE_CLASSES.sky.pill)}>{r.field}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Muted>Not a default recipient of any report. Set defaults in Mail Center, Page buttons.</Muted>
              )}
            </Section>
          </div>
          <Section title="Recent emails to them" icon={Mail}>
            {mail.recentEmails.length ? (
              <ul className="divide-y divide-slate-100">
                {mail.recentEmails.map((e, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm text-slate-800">{e.subject}</p>
                      <p className="text-[11px] text-slate-500">{formatWhen(e.at)}</p>
                    </div>
                    <StatusPill status={e.status === "SENT" ? "completed" : e.status === "FAILED" ? "failed" : "pending"} />
                  </li>
                ))}
              </ul>
            ) : (
              <Muted>No emails sent to them yet.</Muted>
            )}
          </Section>
        </TabsContent>

        <TabsContent value="pay" className="mt-4">
          <Section title="Pay" icon={IndianRupee}>
            {!pay.visible ? (
              <div className="flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-4">
                <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 text-slate-400" />
                <p className="text-sm text-slate-600">Pay is shown only to HR of this person&apos;s organisation and to the platform super admin.</p>
              </div>
            ) : !pay.hasEmployeeRecord ? (
              <Muted>No HR employee record, so there is no pay structure. Add the person in People and Roles first.</Muted>
            ) : !pay.structure ? (
              <Muted>No salary structure yet. Add it from the HR profile.</Muted>
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Fact label="Monthly CTC">
                    <span className="tabular-nums">{inr(pay.structure.monthlyCtcInr)}</span>
                  </Fact>
                  <Fact label="Annual CTC">
                    <span className="tabular-nums">{inr(pay.structure.annualCtcInr)}</span>
                  </Fact>
                  <Fact label="Gross earnings">
                    <span className="tabular-nums">{inr(pay.structure.grossEarningsInr)}</span>
                  </Fact>
                  <Fact label="Net pay">
                    <span className="tabular-nums">{inr(pay.structure.netPayInr)}</span>
                  </Fact>
                  <Fact label="Pay frequency">{pay.structure.payFrequency.toLowerCase()}</Fact>
                  <Fact label="Tax regime">{pay.structure.taxRegime === "NEW" ? "New" : "Old"}</Fact>
                  <Fact label="Bank account">{pay.structure.bankAccountMasked}</Fact>
                  <Fact label="Effective from">{formatWhen(pay.structure.effectiveFrom, false)}</Fact>
                </dl>
                <p className="mt-3 text-[11px] text-slate-500">Each time pay is opened, it is recorded in the audit log.</p>
              </>
            )}
          </Section>
        </TabsContent>

        <TabsContent value="activity" className="mt-4">
          <Section title="Recent activity" icon={Activity}>
            {activity.length ? (
              <ol className="relative space-y-3 border-l border-slate-200 pl-4">
                {activity.map((a, i) => (
                  <li key={i} className="relative">
                    <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-indigo-400" />
                    <p className="text-sm text-slate-800">{a.action.replace(/[._]/g, " ")}</p>
                    <p className="text-[11px] text-slate-500">
                      {formatWhen(a.at)}
                      {a.actor && ` by ${a.actor}`}
                    </p>
                  </li>
                ))}
              </ol>
            ) : (
              <Muted>No recorded activity yet.</Muted>
            )}
          </Section>
        </TabsContent>
      </Tabs>
    </div>
  )
}
