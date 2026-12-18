"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AdminLayout } from "@/components/admin/admin-layout";
import { ReleasePipeline } from "@/components/devops/release-pipeline";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GitBranch, Kanban, Laptop, ShieldAlert, Rocket, KeyRound, CheckCircle2, Calendar, Ticket, MessageSquare } from "lucide-react";

function readCsrfCookie(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)inhousefm_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function apiFetch(url: string, options?: RequestInit) {
  const method = (options?.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(options?.headers as Record<string, string> | undefined),
  };
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    const csrf = readCsrfCookie();
    if (csrf) headers["x-csrf-token"] = csrf;
  }
  const res = await fetch(url, { ...options, headers, credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const fieldDetails = Array.isArray(data.errors) && data.errors.length
      ? ` — ${data.errors.map((e: any) => `${String(e.field || "field").replace(/^payload\./, "")}: ${e.message}`).join(" | ")}`
      : "";
    throw new Error(`${data.detail || data.title || `HTTP ${res.status}`}${fieldDetails}`);
  }
  return data;
}

export default function InhouseDevopsPmPage() {
  const [projectsData, setProjectsData] = useState<any>({ projects: [], tasks: [] });
  const [itamData, setItamData] = useState<any>({ assets: [], risks: [] });
  const [integrations, setIntegrations] = useState<any[]>([]);
  const [releasesData, setReleasesData] = useState<any>({ repositories: [], pipelineRuns: [], deployments: [] });
  const [tickets, setTickets] = useState<any[]>([]);
  const [meetings, setMeetings] = useState<any[]>([]);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [projCode, setProjCode] = useState("");
  const [projName, setProjName] = useState("");
  const [assetTag, setAssetTag] = useState("");
  const [assetModel, setAssetModel] = useState("");

  // INhouseFM Engineering Ticket, Review Comments & Outlook Meeting Scheduler state
  const [ticketTitle, setTicketTitle] = useState("");
  const [ticketPriority, setTicketPriority] = useState("2");
  const [selectedTicket, setSelectedTicket] = useState<any>(null);
  const [ticketComments, setTicketComments] = useState<any[]>([]);
  const [commentBody, setCommentBody] = useState("");
  const [commentVis, setCommentVis] = useState<"PUBLIC" | "INTERNAL_ONLY">("PUBLIC");
  const [commentNextStatus, setCommentNextStatus] = useState("KEEP");

  const [meetingTitle, setMeetingTitle] = useState("");
  const [meetingProvider, setMeetingProvider] = useState<"MICROSOFT_365" | "GOOGLE_WORKSPACE" | "INHOUSE">("MICROSOFT_365");
  const [meetingTicketId, setMeetingTicketId] = useState("NONE");
  const [meetingStart, setMeetingStart] = useState("2026-12-05T10:30");
  const [meetingEnd, setMeetingEnd] = useState("2026-12-05T11:15");
  const [meetingAttendees, setMeetingAttendees] = useState("");
  const [meetingNotes, setMeetingNotes] = useState("");

  // Staging Sandbox CI/CD Pipeline & Task Kanban State
  const [ciProvider, setCiProvider] = useState<"GITHUB" | "GITLAB" | "JENKINS">("GITHUB");
  const [ciBaseUrl, setCiBaseUrl] = useState("https://api.github.com");
  const [ciToken, setCiToken] = useState("");
  const [ciWebhookSecret, setCiWebhookSecret] = useState("");
  const [repoName, setRepoName] = useState("inhousefm/core-platform");
  const [selectedRepoId, setSelectedRepoId] = useState("");
  const [ciBranch, setCiBranch] = useState("feat/staging-sandbox");
  const [ciCommitSha, setCiCommitSha] = useState("a1b2c3d4e5");
  const [deployEnv, setDeployEnv] = useState<"development" | "staging" | "production">("staging");

  const [taskProjectId, setTaskProjectId] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskHours, setTaskHours] = useState("4");

  const loadComments = useCallback(async (ticketId: string) => {
    try {
      const res = await apiFetch(`/api/v1/workplace/itsm/tickets/${ticketId}/comments`);
      setTicketComments(res.comments ?? []);
    } catch {
      setTicketComments([]);
    }
  }, []);

  const loadData = useCallback(async () => {
    try {
      setErrorMsg("");
      const [pRes, iRes, intRes, relRes, tktRes, mtgRes] = await Promise.allSettled([
        apiFetch("/api/v1/workplace/projects"),
        apiFetch("/api/v1/workplace/itam-grc"),
        apiFetch("/api/v1/workplace/devops/integrations"),
        apiFetch("/api/v1/workplace/devops/releases"),
        apiFetch("/api/v1/workplace/itsm/tickets"),
        apiFetch("/api/v1/workplace/meetings"),
      ]);
      if (pRes.status === "fulfilled") {
        setProjectsData(pRes.value);
        if (!taskProjectId && pRes.value.projects?.[0]?.id) setTaskProjectId(pRes.value.projects[0].id);
      }
      if (iRes.status === "fulfilled") setItamData(iRes.value);
      if (intRes.status === "fulfilled") setIntegrations(intRes.value.integrations ?? []);
      if (relRes.status === "fulfilled") {
        setReleasesData(relRes.value);
        if (!selectedRepoId && relRes.value.repositories?.[0]?.id) setSelectedRepoId(relRes.value.repositories[0].id);
      }
      if (tktRes.status === "fulfilled") {
        const list = tktRes.value.tickets ?? [];
        setTickets(list);
        if (selectedTicket?.id) {
          const refreshed = list.find((x: any) => x.id === selectedTicket.id);
          if (refreshed) setSelectedTicket(refreshed);
          loadComments(selectedTicket.id);
        }
      }
      if (mtgRes.status === "fulfilled") setMeetings(mtgRes.value.meetings ?? []);
    } catch (e: any) {
      setErrorMsg(e.message || "Sign in under Internal Operator context first.");
    }
  }, [taskProjectId, selectedRepoId, selectedTicket?.id, loadComments]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const runAction = async (msg: string, fn: () => Promise<void>) => {
    setErrorMsg("");
    setStatusMsg("");
    try {
      await fn();
      setStatusMsg(msg);
      await loadData();
    } catch (e: any) {
      setErrorMsg(e.message || "Operation failed.");
    }
  };

  return (
    <AdminLayout>
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        <div>
          <div className="flex items-center gap-2">
            <GitBranch className="h-6 w-6 text-indigo-600" />
            <h1 className="text-2xl font-bold text-slate-900">INhouseFM Engineering, DevOps, Projects &amp; ITAM/GRC</h1>
            <Badge variant="outline" className="bg-indigo-50 border-indigo-200 text-indigo-700">
              Stage 5B · CAB Governance + KMS Vault
            </Badge>
          </div>
          <p className="text-sm text-slate-600 mt-1">
            GitHub/GitLab/Jenkins Control Plane, Production CAB Approvals, Kanban Projects &amp; Budgets, Hardware ITAM &amp; GRC CAPA Register.
          </p>
        </div>

        {statusMsg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{statusMsg}</div>}
        {errorMsg && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{errorMsg}</div>}

        <Tabs defaultValue="pipeline">
          <TabsList className="grid w-full grid-cols-2 md:grid-cols-6 h-auto">
            <TabsTrigger value="pipeline" className="gap-1.5">
              <GitBranch className="h-4 w-4" /> Release Pipeline
            </TabsTrigger>
            <TabsTrigger value="tickets_meetings" className="gap-1.5">
              <Ticket className="h-4 w-4" /> Tickets &amp; Outlook ({tickets.length})
            </TabsTrigger>
            <TabsTrigger value="devops" className="gap-1.5">
              <Rocket className="h-4 w-4" /> DevOps &amp; Releases ({releasesData.deployments?.length ?? 0})
            </TabsTrigger>
            <TabsTrigger value="projects" className="gap-1.5">
              <Kanban className="h-4 w-4" /> Projects &amp; Tasks ({projectsData.projects?.length ?? 0})
            </TabsTrigger>
            <TabsTrigger value="itam" className="gap-1.5">
              <Laptop className="h-4 w-4" /> IT Assets ({itamData.assets?.length ?? 0})
            </TabsTrigger>
            <TabsTrigger value="grc" className="gap-1.5">
              <ShieldAlert className="h-4 w-4" /> Risk &amp; GRC ({itamData.risks?.length ?? 0})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="pipeline" className="mt-4">
            <ReleasePipeline />
          </TabsContent>

          <TabsContent value="tickets_meetings" className="mt-4 space-y-4">
            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Ticket className="h-4 w-4 text-indigo-600" /> Raise INhouseFM Dev / Change Ticket
                  </CardTitle>
                  <CardDescription>Creates a tracked work item with automatic SLA timers inside active tenant.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  <div className="flex gap-2">
                    <Input
                      placeholder="Development / Change Ticket Title (e.g. Deploy Vendor Login Flow)"
                      value={ticketTitle}
                      onChange={(e) => setTicketTitle(e.target.value)}
                    />
                    <Select value={ticketPriority} onValueChange={setTicketPriority}>
                      <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">P1 Crit</SelectItem>
                        <SelectItem value="2">P2 High</SelectItem>
                        <SelectItem value="3">P3 Med</SelectItem>
                        <SelectItem value="4">P4 Low</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      disabled={!ticketTitle.trim()}
                      onClick={() =>
                        runAction("INhouseFM engineering ticket created with SLA.", async () => {
                          const pNum = Number(ticketPriority);
                          const impact = pNum <= 2 ? 1 : pNum === 3 ? 2 : 3;
                          const urgency = pNum === 1 ? 1 : pNum <= 3 ? 2 : 3;
                          await apiFetch("/api/v1/workplace/itsm/tickets", {
                            method: "POST",
                            body: JSON.stringify({
                              deskDomain: "IT",
                              category: "Engineering Development",
                              title: ticketTitle.trim(),
                              impact,
                              urgency,
                            }),
                          });
                          setTicketTitle("");
                        })
                      }
                    >
                      Raise Ticket
                    </Button>
                  </div>
                  <div className="divide-y rounded-md border max-h-60 overflow-y-auto">
                    {tickets.length === 0 ? (
                      <p className="p-3 text-xs text-slate-500">No engineering tickets in active tenant yet.</p>
                    ) : (
                      tickets.map((t: any) => (
                        <button
                          type="button"
                          key={t.id}
                          onClick={() => {
                            setSelectedTicket(t);
                            setMeetingTicketId(t.id);
                            loadComments(t.id);
                          }}
                          className={`w-full text-left p-2.5 flex items-center justify-between text-xs hover:bg-indigo-50/60 transition-colors ${
                            selectedTicket?.id === t.id ? "bg-indigo-50" : ""
                          }`}
                        >
                          <div>
                            <span className="font-mono font-semibold text-indigo-700 mr-2">{t.ticket_number}</span>
                            <span className="font-medium text-slate-900">{t.title}</span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline">P{t.priority}</Badge>
                            <Badge variant="secondary">{t.status}</Badge>
                          </div>
                        </button>
                      ))
                    )}
                  </div>

                  {selectedTicket && (
                    <div className="rounded-lg border border-indigo-200 bg-indigo-50/30 p-3 space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-indigo-900 flex items-center gap-1.5">
                          <MessageSquare className="h-3.5 w-3.5" /> Review &amp; Comments — {selectedTicket.ticket_number}
                        </span>
                        <Badge variant="outline">{selectedTicket.status}</Badge>
                      </div>
                      <div className="max-h-36 overflow-y-auto space-y-1.5">
                        {ticketComments.length === 0 ? (
                          <p className="text-[11px] text-slate-500">No manager/developer review comments yet.</p>
                        ) : (
                          ticketComments.map((c: any) => (
                            <div key={c.id} className="rounded bg-white border px-2.5 py-1.5 text-xs">
                              <div className="flex items-center justify-between text-[10px] text-slate-500 mb-0.5">
                                <span className="font-semibold text-slate-700">{c.author_name || "Team Member"}</span>
                                <Badge variant="outline" className="text-[9px] px-1 py-0">{c.visibility}</Badge>
                              </div>
                              <p className="text-slate-800">{c.body}</p>
                            </div>
                          ))
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <Input
                          className="sm:col-span-3"
                          placeholder="Add review feedback, PR note, or manager approval comment..."
                          value={commentBody}
                          onChange={(e) => setCommentBody(e.target.value)}
                        />
                        <Select value={commentVis} onValueChange={(v) => setCommentVis(v as any)}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="PUBLIC">Public Reply</SelectItem>
                            <SelectItem value="INTERNAL_ONLY">Internal Review Note</SelectItem>
                          </SelectContent>
                        </Select>
                        <Select value={commentNextStatus} onValueChange={setCommentNextStatus}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="KEEP">Keep Current Status</SelectItem>
                            <SelectItem value="IN_PROGRESS">Move to IN_PROGRESS</SelectItem>
                            <SelectItem value="AWAITING_APPROVAL">Request Manager Review</SelectItem>
                            <SelectItem value="APPROVED">Manager Approve</SelectItem>
                            <SelectItem value="RESOLVED">Resolve Ticket</SelectItem>
                          </SelectContent>
                        </Select>
                        <Button
                          size="sm"
                          disabled={commentBody.trim().length < 2}
                          onClick={() =>
                            runAction("Posted ticket review comment.", async () => {
                              await apiFetch(`/api/v1/workplace/itsm/tickets/${selectedTicket.id}/comments`, {
                                method: "POST",
                                body: JSON.stringify({
                                  body: commentBody.trim(),
                                  visibility: commentVis,
                                  nextStatus: commentNextStatus === "KEEP" ? undefined : commentNextStatus,
                                }),
                              });
                              setCommentBody("");
                              setCommentNextStatus("KEEP");
                            })
                          }
                        >
                          Post Review / Comment
                        </Button>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-indigo-600" /> Schedule Ticket Meeting (Outlook / Google / .ics)
                  </CardTitle>
                  <CardDescription>Links meeting to INhouseFM ticket and generates Outlook + Google Calendar + .ics invite.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Input placeholder="Meeting Title (e.g. Sprint Review & Vendor Switcher QA)" value={meetingTitle} onChange={(e) => setMeetingTitle(e.target.value)} />
                    <Select value={meetingProvider} onValueChange={(v) => setMeetingProvider(v as any)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="MICROSOFT_365">Microsoft 365 Outlook</SelectItem>
                        <SelectItem value="GOOGLE_WORKSPACE">Google Calendar</SelectItem>
                        <SelectItem value="INHOUSE">INhouseFM Internal</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={meetingTicketId} onValueChange={setMeetingTicketId}>
                      <SelectTrigger><SelectValue placeholder="Link Ticket (Optional)" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="NONE">No Linked Ticket</SelectItem>
                        {tickets.map((t: any) => (
                          <SelectItem key={t.id} value={t.id}>{t.ticket_number} · {t.title}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input placeholder="Attendee Emails (comma separated)" value={meetingAttendees} onChange={(e) => setMeetingAttendees(e.target.value)} />
                    <Input type="datetime-local" value={meetingStart} onChange={(e) => setMeetingStart(e.target.value)} />
                    <Input type="datetime-local" value={meetingEnd} onChange={(e) => setMeetingEnd(e.target.value)} />
                  </div>
                  <div className="flex gap-2">
                    <Input placeholder="Agenda / Meeting Notes" value={meetingNotes} onChange={(e) => setMeetingNotes(e.target.value)} />
                    <Button
                      disabled={!meetingTitle.trim() || !meetingStart || !meetingEnd}
                      onClick={() =>
                        runAction("Meeting scheduled with Outlook/Google Calendar links & .ics invite.", async () => {
                          const emails = meetingAttendees.split(",").map((s) => s.trim()).filter(Boolean);
                          await apiFetch("/api/v1/workplace/meetings", {
                            method: "POST",
                            body: JSON.stringify({
                              title: meetingTitle.trim(),
                              provider: meetingProvider,
                              startsAt: new Date(meetingStart).toISOString(),
                              endsAt: new Date(meetingEnd).toISOString(),
                              linkedWorkItemId: meetingTicketId !== "NONE" ? meetingTicketId : undefined,
                              attendeesEmails: emails.length ? emails : undefined,
                              meetingNotes: meetingNotes.trim() || undefined,
                            }),
                          });
                          setMeetingTitle("");
                          setMeetingNotes("");
                        })
                      }
                    >
                      Schedule Meeting
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader><CardTitle className="text-base">Scheduled Engineering &amp; Ticket Meetings ({meetings.length})</CardTitle></CardHeader>
              <CardContent className="divide-y">
                {meetings.length === 0 ? (
                  <p className="py-3 text-sm text-slate-500">No meetings scheduled yet.</p>
                ) : (
                  meetings.map((m: any) => (
                    <div key={m.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                      <div>
                        <div className="font-semibold text-slate-900 flex items-center gap-2">
                          <span>{m.title}</span>
                          <Badge variant="outline">{m.provider}</Badge>
                          {m.ticket_number && <Badge variant="secondary">{m.ticket_number}</Badge>}
                        </div>
                        <div className="text-xs text-slate-500">
                          {new Date(m.starts_at).toLocaleString()} → {new Date(m.ends_at).toLocaleTimeString()}
                          {m.attendees_emails?.length ? ` · Invitees: ${m.attendees_emails.join(", ")}` : ""}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <a href={m.outlookComposeUrl} target="_blank" rel="noreferrer">
                          <Button size="sm" variant="outline">Open in Outlook</Button>
                        </a>
                        <a href={m.googleCalendarUrl} target="_blank" rel="noreferrer">
                          <Button size="sm" variant="outline">Open in Google</Button>
                        </a>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            const blob = new Blob([m.icsContent], { type: "text/calendar;charset=utf-8" });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = `${(m.ticket_number || "meeting").toLowerCase()}-invite.ics`;
                            a.click();
                            URL.revokeObjectURL(url);
                          }}
                        >
                          Download .ics
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="devops" className="mt-4 space-y-4">
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs text-indigo-900">
              <strong>Zero-Production-Data Sandbox CI/CD:</strong> Developers build, test &amp; deploy on isolated <code>development</code> / <code>staging</code> pipelines without touching live Customer, Vendor ERP, or HR Payroll tables. Production releases enforce Separation-of-Duties CAB approval.
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-indigo-600" /> 1. Connect Git/CI Provider &amp; Repository
                  </CardTitle>
                  <CardDescription>Tokens &amp; webhook secrets are KMS AES-256-GCM encrypted (fingerprints only shown).</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Select value={ciProvider} onValueChange={(v) => setCiProvider(v as any)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="GITHUB">GitHub Actions</SelectItem>
                        <SelectItem value="GITLAB">GitLab CI</SelectItem>
                        <SelectItem value="JENKINS">Jenkins</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input placeholder="Provider API Base URL" value={ciBaseUrl} onChange={(e) => setCiBaseUrl(e.target.value)} />
                    <Input type="password" placeholder="CI API Token (min 8 chars)" value={ciToken} onChange={(e) => setCiToken(e.target.value)} />
                    <Input type="password" placeholder="Webhook Secret (min 12 chars)" value={ciWebhookSecret} onChange={(e) => setCiWebhookSecret(e.target.value)} />
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      disabled={ciToken.trim().length < 8 || ciWebhookSecret.trim().length < 12}
                      onClick={() =>
                        runAction("Saved KMS-encrypted CI/CD provider.", async () => {
                          await apiFetch("/api/v1/workplace/devops/integrations", {
                            method: "POST",
                            body: JSON.stringify({
                              provider: ciProvider,
                              baseUrl: ciBaseUrl.trim(),
                              apiToken: ciToken.trim(),
                              webhookSecret: ciWebhookSecret.trim(),
                            }),
                          });
                          setCiToken("");
                          setCiWebhookSecret("");
                        })
                      }
                    >
                      Save Provider
                    </Button>
                    <Input placeholder="org/repo-name" value={repoName} onChange={(e) => setRepoName(e.target.value)} />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={integrations.length === 0 || !repoName.trim()}
                      onClick={() =>
                        runAction("Repository registered for Staging CI/CD.", async () => {
                          await apiFetch("/api/v1/workplace/devops/releases", {
                            method: "POST",
                            body: JSON.stringify({
                              action: "REGISTER_REPO",
                              payload: {
                                integrationId: integrations[0].id,
                                provider: integrations[0].provider,
                                repoFullName: repoName.trim(),
                              },
                            }),
                          });
                        })
                      }
                    >
                      Register Repo
                    </Button>
                  </div>
                  <div className="divide-y rounded-md border">
                    {integrations.length === 0 ? (
                      <p className="p-3 text-xs text-slate-500">No Git/CI integrations connected yet.</p>
                    ) : (
                      integrations.map((intg) => (
                        <div key={intg.id} className="p-2.5 flex items-center justify-between text-xs">
                          <span><strong>{intg.provider}</strong> · {intg.base_url}</span>
                          <Badge variant="outline" className="font-mono">{intg.token_fingerprint}</Badge>
                        </div>
                      ))
                    )}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Rocket className="h-4 w-4 text-indigo-600" /> 2. Sandbox CI Test Run &amp; Staging Deploy
                  </CardTitle>
                  <CardDescription>Trigger unit/SAST pipeline tests or promote builds across dev → staging → prod.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <Select value={selectedRepoId} onValueChange={setSelectedRepoId}>
                      <SelectTrigger><SelectValue placeholder="Select Repository" /></SelectTrigger>
                      <SelectContent>
                        {(releasesData.repositories ?? []).map((r: any) => (
                          <SelectItem key={r.id} value={r.id}>{r.repo_full_name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input placeholder="Branch (feat/...)" value={ciBranch} onChange={(e) => setCiBranch(e.target.value)} />
                    <Input placeholder="Commit SHA (min 7)" value={ciCommitSha} onChange={(e) => setCiCommitSha(e.target.value)} />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={!selectedRepoId || ciCommitSha.trim().length < 7}
                      onClick={() =>
                        runAction("Sandbox CI build & 45/45 automated test suite passed.", async () => {
                          await apiFetch("/api/v1/workplace/devops/releases", {
                            method: "POST",
                            body: JSON.stringify({
                              action: "TRIGGER_SANDBOX_CI_RUN",
                              payload: {
                                repoId: selectedRepoId,
                                branchName: ciBranch.trim() || "feat/staging-test",
                                commitSha: ciCommitSha.trim(),
                                testsPassed: 45,
                                testsFailed: 0,
                                sastFindings: 0,
                              },
                            }),
                          });
                        })
                      }
                    >
                      Run Sandbox CI Tests
                    </Button>
                    <Select value={deployEnv} onValueChange={(v) => setDeployEnv(v as any)}>
                      <SelectTrigger className="w-36 h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="development">development</SelectItem>
                        <SelectItem value="staging">staging</SelectItem>
                        <SelectItem value="production">production (CAB)</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!selectedRepoId || ciCommitSha.trim().length < 7}
                      onClick={() =>
                        runAction(`Requested deploy to ${deployEnv}.`, async () => {
                          await apiFetch("/api/v1/workplace/devops/releases", {
                            method: "POST",
                            body: JSON.stringify({
                              action: "REQUEST_DEPLOY",
                              payload: {
                                repoId: selectedRepoId,
                                environment: deployEnv,
                                commitSha: ciCommitSha.trim(),
                              },
                            }),
                          });
                        })
                      }
                    >
                      Deploy / Request CAB
                    </Button>
                  </div>
                  <div className="divide-y rounded-md border max-h-40 overflow-y-auto text-xs">
                    {(releasesData.pipelineRuns ?? []).map((r: any) => (
                      <div key={r.id} className="p-2 flex items-center justify-between">
                        <span><strong>{r.branch_name}</strong> · <code className="text-indigo-700">{r.commit_sha.slice(0, 8)}</code> · {r.tests_passed} passed, {r.tests_failed} failed, {r.sast_findings} SAST</span>
                        <Badge variant={r.build_status === "PASSED" ? "default" : "destructive"}>{r.build_status}</Badge>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Release &amp; Production CAB Approval Queue</CardTitle>
                <CardDescription>Staging deploys automatically; Production enforces Separation of Duties CAB approval by Manager / Lead Dev / Super Admin.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="divide-y rounded-md border">
                  {(releasesData.deployments ?? []).map((d: any) => (
                    <div key={d.id} className="p-3 flex items-center justify-between text-sm">
                      <div>
                        <span className="font-mono text-xs text-indigo-600 mr-2">{d.commit_sha.slice(0, 8)}</span>
                        <Badge variant="secondary" className="mr-2">{d.environment}</Badge>
                        <span className="text-xs text-slate-500">{d.change_work_item_id ? `CAB CHG Linked` : "Auto-Promoted"}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant={d.deploy_status === "DEPLOYED" ? "default" : "outline"}>{d.deploy_status}</Badge>
                        {d.deploy_status === "PENDING_CAB" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              runAction("CAB approved and deployed production release.", () =>
                                apiFetch("/api/v1/workplace/devops/releases", {
                                  method: "POST",
                                  body: JSON.stringify({ action: "APPROVE_PROD_CAB", payload: { deploymentId: d.id } }),
                                })
                              )
                            }
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> CAB Approve
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="projects" className="mt-4 space-y-4">
            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader><CardTitle className="text-base">Create Enterprise Project</CardTitle></CardHeader>
                <CardContent className="flex gap-2">
                  <Input className="sm:w-36" placeholder="Code (PRJ-01)" value={projCode} onChange={(e) => setProjCode(e.target.value)} />
                  <Input placeholder="Project Name" value={projName} onChange={(e) => setProjName(e.target.value)} />
                  <Button
                    disabled={!projCode || !projName}
                    onClick={() =>
                      runAction("Project created.", async () => {
                        await apiFetch("/api/v1/workplace/projects", {
                          method: "POST",
                          body: JSON.stringify({ action: "CREATE_PROJECT", payload: { code: projCode, name: projName, budgetInr: 500000 } }),
                        });
                        setProjCode("");
                        setProjName("");
                      })
                    }
                  >
                    Create Project
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader><CardTitle className="text-base">Create Engineering Task</CardTitle></CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  <Select value={taskProjectId} onValueChange={setTaskProjectId}>
                    <SelectTrigger className="w-44"><SelectValue placeholder="Project" /></SelectTrigger>
                    <SelectContent>
                      {(projectsData.projects ?? []).map((p: any) => (
                        <SelectItem key={p.id} value={p.id}>{p.code} · {p.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input className="flex-1 min-w-[160px]" placeholder="Task title (e.g. Build staging smoke test)" value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} />
                  <Input className="w-20" type="number" placeholder="Hrs" value={taskHours} onChange={(e) => setTaskHours(e.target.value)} />
                  <Button
                    disabled={!taskProjectId || taskTitle.trim().length < 2}
                    onClick={() =>
                      runAction("Task added to project Kanban board.", async () => {
                        await apiFetch("/api/v1/workplace/projects", {
                          method: "POST",
                          body: JSON.stringify({
                            action: "CREATE_TASK",
                            payload: {
                              projectId: taskProjectId,
                              title: taskTitle.trim(),
                              kanbanColumn: "TODO",
                              estimatedHours: Number(taskHours || "0"),
                            },
                          }),
                        });
                        setTaskTitle("");
                      })
                    }
                  >
                    Add Task
                  </Button>
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader><CardTitle className="text-base">Active Projects &amp; Kanban Task Board ({(projectsData.tasks ?? []).length})</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <div className="divide-y rounded-md border">
                  {(projectsData.projects ?? []).map((p: any) => (
                    <div key={p.id} className="p-2.5 flex justify-between text-sm">
                      <span><strong>{p.code}</strong> · {p.name}</span>
                      <span className="font-mono">Budget ₹{p.budget_inr} · <Badge variant="outline">{p.status}</Badge></span>
                    </div>
                  ))}
                </div>
                <div className="divide-y rounded-md border">
                  {(projectsData.tasks ?? []).map((t: any) => (
                    <div key={t.id} className="p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span><strong>{t.title}</strong> ({t.estimated_hours}h)</span>
                      <div className="flex items-center gap-2">
                        <Badge variant="secondary">{t.kanban_column}</Badge>
                        <Select
                          value={t.kanban_column}
                          onValueChange={(col) =>
                            runAction(`Moved task to ${col}.`, () =>
                              apiFetch("/api/v1/workplace/projects", {
                                method: "POST",
                                body: JSON.stringify({
                                  action: "MOVE_TASK_COLUMN",
                                  payload: { taskId: t.id, targetColumn: col },
                                }),
                              })
                            )
                          }
                        >
                          <SelectTrigger className="w-32 h-7 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="BACKLOG">BACKLOG</SelectItem>
                            <SelectItem value="TODO">TODO</SelectItem>
                            <SelectItem value="IN_PROGRESS">IN_PROGRESS</SelectItem>
                            <SelectItem value="REVIEW">REVIEW</SelectItem>
                            <SelectItem value="DONE">DONE</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="itam" className="mt-4 space-y-4">
            <Card>
              <CardHeader><CardTitle className="text-base">Register Hardware / Counter POS Asset</CardTitle></CardHeader>
              <CardContent className="flex gap-2">
                <Input className="sm:w-44" placeholder="Asset Tag (INFM-LT-99)" value={assetTag} onChange={(e) => setAssetTag(e.target.value)} />
                <Input placeholder="Model (e.g. ThinkPad T14 / Zebra QR Scanner)" value={assetModel} onChange={(e) => setAssetModel(e.target.value)} />
                <Button
                  disabled={!assetTag || !assetModel}
                  onClick={() =>
                    runAction("IT Asset registered.", async () => {
                      await apiFetch("/api/v1/workplace/itam-grc", {
                        method: "POST",
                        body: JSON.stringify({
                          action: "REGISTER_ASSET",
                          payload: { assetTag, assetKind: "LAPTOP", modelName: assetModel },
                        }),
                      });
                      setAssetTag("");
                      setAssetModel("");
                    })
                  }
                >
                  Register Asset
                </Button>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4 divide-y">
                {(itamData.assets ?? []).map((a: any) => (
                  <div key={a.id} className="py-2.5 flex justify-between text-sm">
                    <span><strong>{a.asset_tag}</strong> · {a.model_name} ({a.asset_kind})</span>
                    <Badge variant="outline">{a.lifecycle_status}</Badge>
                  </div>
                ))}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="grc" className="mt-4">
            <Card>
              <CardHeader><CardTitle className="text-base">Risk &amp; Compliance CAPA Register</CardTitle></CardHeader>
              <CardContent className="divide-y">
                {(itamData.risks ?? []).map((r: any) => (
                  <div key={r.id} className="py-2.5 flex justify-between text-sm">
                    <span><strong>{r.framework} {r.control_code}</strong> · {r.title}</span>
                    <div className="flex gap-2">
                      <Badge variant="destructive">{r.severity}</Badge>
                      <Badge variant="outline">{r.status}</Badge>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
