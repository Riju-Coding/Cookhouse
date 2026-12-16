"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AdminLayout } from "@/components/admin/admin-layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Briefcase, Headset, Lock, BookOpen, CalendarClock, PauseCircle, CheckCircle2 } from "lucide-react";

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
      ? ` — ${data.errors.map((e: any) => `${String(e.field || "field")}: ${e.message}`).join(" | ")}`
      : "";
    throw new Error(`${data.detail || data.title || `HTTP ${res.status}`}${fieldDetails}`);
  }
  return data;
}

export default function InhouseWorkplacePage() {
  const [me, setMe] = useState<any>(null);
  const [employees, setEmployees] = useState<any[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<any[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<any[]>([]);
  const [tickets, setTickets] = useState<any[]>([]);
  const [kbArticles, setKbArticles] = useState<any[]>([]);
  const [payroll, setPayroll] = useState<any[] | null>(null);
  const [salaryStructures, setSalaryStructures] = useState<any[] | null>(null);
  const [payrollDeniedMsg, setPayrollDeniedMsg] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  // Ticket & Leave/Attendance submission inputs
  const [deskDomain, setDeskDomain] = useState<"IT" | "HR" | "OPS" | "FACILITIES" | "FINANCE">("IT");
  const [ticketTitle, setTicketTitle] = useState("");
  const [requestKind, setRequestKind] = useState<"ANNUAL_LEAVE" | "SICK_LEAVE" | "CASUAL_LEAVE" | "WFH">("WFH");
  const [leaveStart, setLeaveStart] = useState(new Date().toISOString().slice(0, 10));
  const [leaveEnd, setLeaveEnd] = useState(new Date().toISOString().slice(0, 10));
  const [wfhReason, setWfhReason] = useState("");
  const [clockMode, setClockMode] = useState<"OFFICE" | "REMOTE" | "FIELD">("OFFICE");

  const loadData = useCallback(async () => {
    try {
      setErrorMsg("");
      const session = await apiFetch("/api/v1/auth/me");
      setMe(session);

      const [empRes, lvRes, attRes, tktRes, kbRes, payRes] = await Promise.allSettled([
        apiFetch("/api/v1/workplace/hrms/employees"),
        apiFetch("/api/v1/workplace/hrms/leave-wfh"),
        apiFetch("/api/v1/workplace/hrms/attendance"),
        apiFetch("/api/v1/workplace/itsm/tickets"),
        apiFetch("/api/v1/workplace/itsm/kb"),
        apiFetch("/api/v1/workplace/hrms/payroll"),
      ]);
      if (empRes.status === "fulfilled") setEmployees(empRes.value.employees ?? []);
      if (lvRes.status === "fulfilled") setLeaveRequests(lvRes.value.requests ?? []);
      if (attRes.status === "fulfilled") setAttendanceLogs(attRes.value.logs ?? []);
      if (tktRes.status === "fulfilled") setTickets(tktRes.value.tickets ?? []);
      if (kbRes.status === "fulfilled") setKbArticles(kbRes.value.articles ?? []);

      if (payRes.status === "fulfilled") {
        setPayroll(payRes.value.payroll ?? []);
        setSalaryStructures(payRes.value.structures ?? []);
        setPayrollDeniedMsg("");
      } else {
        setPayroll(null);
        setSalaryStructures(null);
        setPayrollDeniedMsg("HRSD Confidential Boundary Active: Restricted Payroll Vault requires `internal_hr_exec` (or org HR Admin) scope.");
      }
    } catch (e: any) {
      setMe(null);
      setErrorMsg(e.message || "Sign in under PLATFORM_OPERATOR context via /admin/inhouse-core.");
    }
  }, []);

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
      setErrorMsg(e.message || "Action failed.");
    }
  };

  return (
    <AdminLayout>
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Briefcase className="h-6 w-6 text-indigo-600" />
              <h1 className="text-2xl font-bold text-slate-900">INhouseFM Internal Workplace (HRMS &amp; ITSM)</h1>
              <Badge variant="outline" className="bg-indigo-50 border-indigo-200 text-indigo-700">
                Stage 5A · INhouseFM ITSM + HRSD Isolation
              </Badge>
            </div>
            <p className="text-sm text-slate-600 mt-1">
              Employee Directory &amp; WFH Approvals, Enterprise Helpdesk with SLA Pause/Resume, Knowledge Base &amp; Isolated Payroll Vault.
            </p>
          </div>
          {me && <Badge variant="secondary">Role: {me.roles?.join(", ")}</Badge>}
        </div>

        {statusMsg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{statusMsg}</div>}
        {errorMsg && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{errorMsg}</div>}

        <Tabs defaultValue="itsm">
          <TabsList className="grid w-full grid-cols-2 md:grid-cols-4 h-auto">
            <TabsTrigger value="itsm" className="gap-1.5">
              <Headset className="h-4 w-4" /> Helpdesk &amp; SLAs ({tickets.length})
            </TabsTrigger>
            <TabsTrigger value="hrms" className="gap-1.5">
              <CalendarClock className="h-4 w-4" /> People &amp; WFH ({leaveRequests.length})
            </TabsTrigger>
            <TabsTrigger value="payroll" className="gap-1.5">
              <Lock className="h-4 w-4" /> Restricted Payroll
            </TabsTrigger>
            <TabsTrigger value="kb" className="gap-1.5">
              <BookOpen className="h-4 w-4" /> Knowledge Base ({kbArticles.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="itsm" className="mt-4 space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Raise Enterprise Incident / Support Request</CardTitle>
                <CardDescription>Auto-computes Priority (Impact x Urgency) &amp; attaches SLA clock.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col sm:flex-row gap-2">
                <Select value={deskDomain} onValueChange={(v) => setDeskDomain(v as any)}>
                  <SelectTrigger className="sm:w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="IT">IT Desk</SelectItem>
                    <SelectItem value="HR">HR Desk</SelectItem>
                    <SelectItem value="OPS">Ops Desk</SelectItem>
                    <SelectItem value="FACILITIES">Facilities</SelectItem>
                    <SelectItem value="FINANCE">Finance Desk</SelectItem>
                  </SelectContent>
                </Select>
                <Input placeholder="Describe issue (e.g. VPN tunnel timeout)" value={ticketTitle} onChange={(e) => setTicketTitle(e.target.value)} />
                <Button
                  disabled={ticketTitle.trim().length < 3}
                  onClick={() =>
                    runAction("Ticket logged with SLA clock.", async () => {
                      await apiFetch("/api/v1/workplace/itsm/tickets", {
                        method: "POST",
                        body: JSON.stringify({
                          workType: "INCIDENT",
                          deskDomain,
                          category: "General Support",
                          title: ticketTitle,
                          impact: 2,
                          urgency: 2,
                        }),
                      });
                      setTicketTitle("");
                    })
                  }
                >
                  Submit Ticket
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <div className="divide-y rounded-md border">
                  {tickets.map((t) => (
                    <div key={t.id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm">
                      <div>
                        <span className="font-mono text-xs text-indigo-600 mr-2">{t.ticket_number}</span>
                        <span className="font-medium">{t.title}</span>
                        <p className="text-xs text-slate-500">
                          {t.desk_domain} · P{t.priority} · SLA: {t.sla_stage} (Due {new Date(t.due_at).toLocaleString()})
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline">{t.status}</Badge>
                        {t.sla_stage === "IN_PROGRESS" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              runAction("SLA paused cleanly.", () =>
                                apiFetch(`/api/v1/workplace/itsm/tickets/${t.id}/sla`, {
                                  method: "POST",
                                  body: JSON.stringify({ action: "PAUSE" }),
                                })
                              )
                            }
                          >
                            <PauseCircle className="h-3.5 w-3.5 mr-1" /> Pause SLA
                          </Button>
                        )}
                        {t.sla_stage !== "COMPLETED" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              runAction("Ticket resolved.", () =>
                                apiFetch(`/api/v1/workplace/itsm/tickets/${t.id}/sla`, {
                                  method: "POST",
                                  body: JSON.stringify({ action: "COMPLETE", resolutionNotes: "Resolved via Desk" }),
                                })
                              )
                            }
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Resolve
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="hrms" className="mt-4 space-y-4">
            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Submit Leave or WFH Request (Deducts Balance + Routes to Manager)</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <Select value={requestKind} onValueChange={(v) => setRequestKind(v as any)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ANNUAL_LEAVE">Annual Leave</SelectItem>
                        <SelectItem value="SICK_LEAVE">Sick Leave</SelectItem>
                        <SelectItem value="CASUAL_LEAVE">Casual Leave</SelectItem>
                        <SelectItem value="WFH">Work From Home</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input type="date" value={leaveStart} onChange={(e) => setLeaveStart(e.target.value)} />
                    <Input type="date" value={leaveEnd} onChange={(e) => setLeaveEnd(e.target.value)} />
                  </div>
                  <div className="flex gap-2">
                    <Input placeholder="Leave / WFH reason..." value={wfhReason} onChange={(e) => setWfhReason(e.target.value)} />
                    <Button
                      disabled={wfhReason.trim().length < 3 || !leaveStart || !leaveEnd}
                      onClick={() =>
                        runAction(`${requestKind} request submitted & balance updated.`, async () => {
                          await apiFetch("/api/v1/workplace/hrms/leave-wfh", {
                            method: "POST",
                            body: JSON.stringify({
                              requestKind,
                              startDate: leaveStart,
                              endDate: leaveEnd,
                              reason: wfhReason.trim(),
                            }),
                          });
                          setWfhReason("");
                        })
                      }
                    >
                      Submit Request
                    </Button>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Daily Attendance Clock-In / Clock-Out</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex gap-2">
                    <Select value={clockMode} onValueChange={(v) => setClockMode(v as any)}>
                      <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="OFFICE">OFFICE</SelectItem>
                        <SelectItem value="REMOTE">REMOTE (WFH)</SelectItem>
                        <SelectItem value="FIELD">FIELD</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      onClick={() =>
                        runAction("Attendance clocked for today.", async () => {
                          await apiFetch("/api/v1/workplace/hrms/attendance", {
                            method: "POST",
                            body: JSON.stringify({
                              workDate: new Date().toISOString().slice(0, 10),
                              workMode: clockMode,
                            }),
                          });
                        })
                      }
                    >
                      Clock Today
                    </Button>
                    <Link href="/admin/inhouse-people" className="ml-auto">
                      <Button variant="outline">Open Full People 360°</Button>
                    </Link>
                  </div>
                  <div className="divide-y rounded-md border max-h-32 overflow-y-auto text-xs">
                    {attendanceLogs.slice(0, 6).map((a: any) => (
                      <div key={a.id} className="p-2 flex justify-between">
                        <span><strong>{a.work_date}</strong> · {a.full_name || "Employee"} ({a.work_mode})</span>
                        <Badge variant="outline">{a.status}</Badge>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader><CardTitle className="text-base">Team Leave &amp; WFH Approval Queue ({leaveRequests.length})</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <div className="divide-y rounded-md border">
                  {leaveRequests.map((l) => (
                    <div key={l.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                      <div>
                        <p className="font-medium">
                          {l.full_name} — {l.request_kind} ({l.start_date} to {l.end_date}{l.days_count ? `, ${l.days_count}d` : ""})
                        </p>
                        <p className="text-xs text-slate-500">{l.reason}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline">{l.approval_status}</Badge>
                        {l.approval_status === "PENDING" && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-emerald-700 border-emerald-200"
                              onClick={() =>
                                runAction("Approved leave/WFH request.", () =>
                                  apiFetch(`/api/v1/workplace/hrms/leave-wfh/${l.id}/decide`, {
                                    method: "POST",
                                    body: JSON.stringify({ decision: "APPROVED" }),
                                  })
                                )
                              }
                            >
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-rose-700 border-rose-200"
                              onClick={() =>
                                runAction("Rejected leave/WFH request.", () =>
                                  apiFetch(`/api/v1/workplace/hrms/leave-wfh/${l.id}/decide`, {
                                    method: "POST",
                                    body: JSON.stringify({ decision: "REJECTED" }),
                                  })
                                )
                              }
                            >
                              Reject
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="payroll" className="mt-4 space-y-4">
            <Card className="border-amber-200">
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <Lock className="h-4 w-4 text-amber-600" /> Strictly Isolated HRSD Compensation &amp; Payroll Schema
                </CardTitle>
                <Link href="/admin/inhouse-people">
                  <Button size="sm" variant="outline">Configure Employee Salary Breakup →</Button>
                </Link>
              </CardHeader>
              <CardContent className="space-y-4">
                {payrollDeniedMsg ? (
                  <p className="text-sm text-amber-800 bg-amber-50 p-3 rounded-md border border-amber-200">{payrollDeniedMsg}</p>
                ) : (
                  <>
                    {(salaryStructures ?? []).length > 0 && (
                      <div className="divide-y rounded-md border">
                        {(salaryStructures ?? []).map((s) => (
                          <div key={s.unifiedEmployeeId} className="p-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                            <div>
                              <Link href={`/admin/inhouse-people/${s.unifiedEmployeeId}`} className="font-semibold text-indigo-700 hover:underline">
                                {s.employeeCode} · {s.fullName}
                              </Link>
                              <p className="text-xs text-slate-500">
                                {s.department} · {s.designation} · Bank {s.bankAccountMasked} · {s.taxRegime} Regime
                              </p>
                            </div>
                            <div className="text-right font-mono text-xs">
                              <div className="font-semibold text-slate-900">CTC ₹{Number(s.breakup?.monthlyCtcInr || 0).toFixed(2)} / mo</div>
                              <div className="text-emerald-700">Net Take-Home ₹{Number(s.breakup?.netTakeHomeInr || 0).toFixed(2)}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    {(payroll ?? []).length > 0 && (
                      <div className="divide-y rounded-md border">
                        {(payroll ?? []).map((p) => (
                          <div key={p.employeeId} className="p-3 flex justify-between text-sm">
                            <span>{p.employeeCode} · {p.fullName} ({p.bankAccountMasked})</span>
                            <span className="font-mono font-semibold">₹{p.monthlyCtcInr.toFixed(2)} / mo</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {(salaryStructures ?? []).length === 0 && (payroll ?? []).length === 0 && (
                      <p className="text-sm text-slate-500">
                        No compensation structures configured yet. Open any employee in <code>/admin/inhouse-people</code> → Salary &amp; Statutory tab to configure CTC &amp; statutory breakup.
                      </p>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="kb" className="mt-4">
            <Card>
              <CardHeader><CardTitle className="text-base">Published Enterprise Knowledge Base</CardTitle></CardHeader>
              <CardContent>
                <div className="divide-y rounded-md border">
                  {kbArticles.map((k) => (
                    <div key={k.id} className="p-3 text-sm">
                      <p className="font-semibold">{k.title} <Badge variant="outline" className="ml-2">{k.desk_domain}</Badge></p>
                      <p className="text-xs text-slate-600 mt-1">{k.body_markdown}</p>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
