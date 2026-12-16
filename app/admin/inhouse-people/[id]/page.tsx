"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AdminLayout } from "@/components/admin/admin-layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowLeft, CalendarClock, Clock, IndianRupee, Lock, ShieldCheck, UserCheck } from "lucide-react";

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

function fmtInr(n: number) {
  return `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function Employee360ProfilePage() {
  const params = useParams<{ id: string }>();
  const empId = params?.id;

  const [profile, setProfile] = useState<any>(null);
  const [directory, setDirectory] = useState<any[]>([]);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  // Personal Profile Editor State
  const [department, setDepartment] = useState("");
  const [designation, setDesignation] = useState("");
  const [workMode, setWorkMode] = useState("OFFICE");
  const [shiftName, setShiftName] = useState("GENERAL_IST");
  const [reportingManagerId, setReportingManagerId] = useState("NONE");
  const [gender, setGender] = useState("NONE");
  const [dob, setDob] = useState("");
  const [bloodGroup, setBloodGroup] = useState("");
  const [probationEnd, setProbationEnd] = useState("");
  const [currentAddress, setCurrentAddress] = useState("");
  const [emergencyName, setEmergencyName] = useState("");
  const [emergencyPhone, setEmergencyPhone] = useState("");

  // Leave Quota Adjuster State
  const [quotaType, setQuotaType] = useState<"ANNUAL_LEAVE" | "SICK_LEAVE" | "CASUAL_LEAVE" | "WFH">("ANNUAL_LEAVE");
  const [quotaDays, setQuotaDays] = useState("15");

  // Salary Structure Editor State
  const [monthlyCtc, setMonthlyCtc] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(new Date().toISOString().slice(0, 10));
  const [payFrequency, setPayFrequency] = useState<"MONTHLY" | "BIWEEKLY" | "WEEKLY">("MONTHLY");
  const [taxRegime, setTaxRegime] = useState<"NEW" | "OLD">("NEW");
  const [bankAccountNo, setBankAccountNo] = useState("");
  const [ifscCode, setIfscCode] = useState("");
  const [pan, setPan] = useState("");
  const [uan, setUan] = useState("");
  const [esicNo, setEsicNo] = useState("");
  const [basicOverride, setBasicOverride] = useState("");
  const [hraOverride, setHraOverride] = useState("");
  const [empPfOverride, setEmpPfOverride] = useState("");
  const [tdsOverride, setTdsOverride] = useState("0");

  const loadProfile = useCallback(async () => {
    if (!empId) return;
    try {
      setErrorMsg("");
      const [profRes, dirRes] = await Promise.allSettled([
        apiFetch(`/api/v1/people/${empId}`),
        apiFetch("/api/v1/people"),
      ]);
      if (profRes.status === "rejected") {
        throw profRes.reason;
      }
      const res = profRes.value;
      setProfile(res);
      const e = res.employee;
      setDepartment(e.department || "");
      setDesignation(e.designation || "");
      setWorkMode(e.work_mode || "OFFICE");
      setShiftName(e.shift_name || "GENERAL_IST");
      setReportingManagerId(e.reporting_manager_id || "NONE");
      setGender(e.gender || "NONE");
      setDob(e.date_of_birth || "");
      setBloodGroup(e.blood_group || "");
      setProbationEnd(e.probation_end_date || "");
      setCurrentAddress(e.current_address || "");
      setEmergencyName(e.emergency_contact_json?.name || "");
      setEmergencyPhone(e.emergency_contact_json?.phone || "");

      if (res.compensation?.breakup) {
        const b = res.compensation.breakup;
        setMonthlyCtc(String(b.monthlyCtcInr ?? ""));
        setEffectiveFrom(res.compensation.effectiveFrom || effectiveFrom);
        setPayFrequency(res.compensation.payFrequency || "MONTHLY");
        setTaxRegime(res.compensation.taxRegime || "NEW");
        setBankAccountNo(res.compensation.bankAccountNo || "");
        setIfscCode(res.compensation.ifscCode || "");
        setPan(res.compensation.pan || "");
        setUan(res.compensation.uan || "");
        setEsicNo(res.compensation.esicNo || "");
        setBasicOverride(String(b.basicInr ?? ""));
        setHraOverride(String(b.hraInr ?? ""));
        setEmpPfOverride(String(b.employeePfInr ?? ""));
        setTdsOverride(String(b.tdsMonthlyInr ?? "0"));
      }
      if (dirRes.status === "fulfilled") {
        setDirectory((dirRes.value.employees ?? []).filter((x: any) => x.id !== empId));
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load employee profile.");
    }
  }, [empId]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const runAction = async (msg: string, fn: () => Promise<void>) => {
    setErrorMsg("");
    setStatusMsg("");
    try {
      await fn();
      setStatusMsg(msg);
      await loadProfile();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Operation failed.");
    }
  };

  // Live Indian CTC Breakup Preview
  const livePreview = useMemo(() => {
    const ctc = Number(monthlyCtc);
    if (!ctc || ctc <= 0) return null;
    const basic = basicOverride.trim() ? Number(basicOverride) : Math.round(ctc * 50) / 100;
    const hra = hraOverride.trim() ? Number(hraOverride) : Math.round(basic * 40) / 100;
    const conveyance = ctc >= 15000 ? 1600 : 0;
    const medical = ctc >= 15000 ? 1250 : 0;
    const erPf = empPfOverride.trim()
      ? Number(empPfOverride)
      : ctc >= 10000
        ? Math.min(1800, Math.round(basic * 12) / 100)
        : 0;
    const eePf = erPf;
    const erEsic = ctc <= 21000 ? Math.round(ctc * 3.25) / 100 : 0;
    const eeEsic = ctc <= 21000 ? Math.round(ctc * 0.75) / 100 : 0;
    const pt = ctc >= 15000 ? 200 : 0;
    const tds = Number(tdsOverride || "0");
    const special = Math.max(0, Math.round((ctc - basic - hra - conveyance - medical - erPf - erEsic) * 100) / 100);
    const gross = Math.round((basic + hra + conveyance + medical + special) * 100) / 100;
    const deductions = Math.round((eePf + eeEsic + pt + tds) * 100) / 100;
    const net = Math.max(0, Math.round((gross - deductions) * 100) / 100);
    return { basic, hra, conveyance, medical, special, gross, erPf, eePf, erEsic, eeEsic, pt, tds, deductions, net, annualCtc: ctc * 12 };
  }, [monthlyCtc, basicOverride, hraOverride, empPfOverride, tdsOverride]);

  const emp = profile?.employee;

  return (
    <AdminLayout>
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <Link href="/admin/inhouse-people" className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:underline">
              <ArrowLeft className="h-3.5 w-3.5" /> Back to Unified People Directory
            </Link>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-slate-900">{emp?.full_name || "Employee 360° HRMS Profile"}</h1>
              {emp && (
                <>
                  <Badge variant="outline" className="font-mono">{emp.employee_code}</Badge>
                  <Badge className="bg-indigo-600 text-white">{emp.ecosystem_type}</Badge>
                  <Badge variant={emp.lifecycle_status === "ACTIVE" ? "default" : "secondary"}>{emp.lifecycle_status}</Badge>
                </>
              )}
            </div>
            {emp && (
              <p className="text-xs text-slate-500">
                {emp.designation} · {emp.department} · Joined {emp.joining_date}
                {emp.manager_name ? ` · Reports to ${emp.manager_name} (${emp.manager_code})` : ""}
                {emp.location_name ? ` · Site: ${emp.location_name}` : ""}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(emp?.assigned_roles ?? []).map((r: string) => (
              <Badge key={r} variant="secondary" className="gap-1">
                <ShieldCheck className="h-3 w-3 text-indigo-600" /> {r}
              </Badge>
            ))}
          </div>
        </div>

        {statusMsg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{statusMsg}</div>}
        {errorMsg && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{errorMsg}</div>}

        {emp && (
          <Tabs defaultValue="salary">
            <TabsList className="grid w-full grid-cols-2 md:grid-cols-4 h-auto">
              <TabsTrigger value="salary" className="gap-1.5">
                <IndianRupee className="h-4 w-4" /> Salary &amp; Statutory
              </TabsTrigger>
              <TabsTrigger value="leaves" className="gap-1.5">
                <CalendarClock className="h-4 w-4" /> Leaves &amp; Quotas ({profile?.leaveBalances?.length ?? 0})
              </TabsTrigger>
              <TabsTrigger value="overview" className="gap-1.5">
                <UserCheck className="h-4 w-4" /> Personal &amp; Job Profile
              </TabsTrigger>
              <TabsTrigger value="attendance" className="gap-1.5">
                <Clock className="h-4 w-4" /> Attendance Log ({profile?.attendanceLogs?.length ?? 0})
              </TabsTrigger>
            </TabsList>

            <TabsContent value="salary" className="mt-4 space-y-4">
              {!profile.salaryVisible ? (
                <Card className="border-amber-200 bg-amber-50/40">
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2 text-amber-900">
                      <Lock className="h-4 w-4" /> HRSD Confidentiality Gate Active
                    </CardTitle>
                    <CardDescription className="text-amber-800">
                      Encrypted Salary Structure, Bank Account, PAN, PF UAN, and ESIC data are hidden from non-HR roles (even Super Admin &amp; Developers). Sign in as an <code>internal_hr_exec</code> (or <code>vendor_hr_manager</code> / <code>client_hr_admin</code> within your org) at <code>/inhouse-login</code> to view or configure compensation.
                    </CardDescription>
                  </CardHeader>
                </Card>
              ) : (
                <div className="grid gap-4 lg:grid-cols-2">
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">Configure CTC, Salary Breakup &amp; Statutory KYC</CardTitle>
                      <CardDescription>Stored KMS AES-256-GCM encrypted in <code>hrms_restricted.compensation_structures</code>.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">Monthly CTC (₹) *</label>
                          <Input type="number" placeholder="e.g. 120000" value={monthlyCtc} onChange={(e) => setMonthlyCtc(e.target.value)} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">Effective From</label>
                          <Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">Bank Account No *</label>
                          <Input placeholder="Minimum 6 digits" value={bankAccountNo} onChange={(e) => setBankAccountNo(e.target.value)} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">IFSC Code</label>
                          <Input placeholder="HDFC0001234" value={ifscCode} onChange={(e) => setIfscCode(e.target.value)} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">PAN (10 chars)</label>
                          <Input placeholder="ABCDE1234F" maxLength={10} value={pan} onChange={(e) => setPan(e.target.value.toUpperCase())} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">Tax Regime</label>
                          <Select value={taxRegime} onValueChange={(v) => setTaxRegime(v as any)}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="NEW">New Tax Regime</SelectItem>
                              <SelectItem value="OLD">Old Tax Regime</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">PF UAN No</label>
                          <Input placeholder="100123456789" value={uan} onChange={(e) => setUan(e.target.value)} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">ESIC No (optional)</label>
                          <Input placeholder="3100123456" value={esicNo} onChange={(e) => setEsicNo(e.target.value)} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">Basic Override (optional)</label>
                          <Input type="number" placeholder="Auto 50% CTC" value={basicOverride} onChange={(e) => setBasicOverride(e.target.value)} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">HRA Override (optional)</label>
                          <Input type="number" placeholder="Auto 40% Basic" value={hraOverride} onChange={(e) => setHraOverride(e.target.value)} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">PF Override (optional)</label>
                          <Input type="number" placeholder="Auto 12% cap ₹1800" value={empPfOverride} onChange={(e) => setEmpPfOverride(e.target.value)} />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-slate-600">Monthly TDS (₹)</label>
                          <Input type="number" placeholder="0" value={tdsOverride} onChange={(e) => setTdsOverride(e.target.value)} />
                        </div>
                      </div>

                      <Button
                        disabled={!monthlyCtc || Number(monthlyCtc) <= 0 || bankAccountNo.trim().length < 6}
                        onClick={() =>
                          runAction("Encrypted salary structure & statutory breakup saved.", async () => {
                            await apiFetch(`/api/v1/people/${empId}`, {
                              method: "POST",
                              body: JSON.stringify({
                                action: "UPSERT_SALARY_STRUCTURE",
                                payload: {
                                  monthlyCtcInr: Number(monthlyCtc),
                                  effectiveFrom,
                                  payFrequency,
                                  taxRegime,
                                  bankAccountNo: bankAccountNo.trim(),
                                  ifscCode: ifscCode.trim() || undefined,
                                  pan: pan.trim() || undefined,
                                  uan: uan.trim() || undefined,
                                  esicNo: esicNo.trim() || undefined,
                                  basicInr: basicOverride.trim() ? Number(basicOverride) : undefined,
                                  hraInr: hraOverride.trim() ? Number(hraOverride) : undefined,
                                  employerPfInr: empPfOverride.trim() ? Number(empPfOverride) : undefined,
                                  employeePfInr: empPfOverride.trim() ? Number(empPfOverride) : undefined,
                                  tdsMonthlyInr: tdsOverride.trim() ? Number(tdsOverride) : 0,
                                },
                              }),
                            });
                          })
                        }
                      >
                        Save Encrypted Salary Structure
                      </Button>
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">Monthly Compensation Sheet &amp; Net Pay</CardTitle>
                      <CardDescription>Auto-calculated Indian earnings, EPF/ESIC/PT/TDS deductions, and Annual CTC.</CardDescription>
                    </CardHeader>
                    <CardContent>
                      {!livePreview ? (
                        <p className="text-sm text-slate-500">Enter Monthly CTC on the left to preview the live salary breakup.</p>
                      ) : (
                        <div className="space-y-4 text-sm">
                          <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 border">
                            <div>
                              <div className="text-xs text-slate-500">Net Monthly Take-Home</div>
                              <div className="text-xl font-bold text-emerald-700">{fmtInr(livePreview.net)}</div>
                            </div>
                            <div>
                              <div className="text-xs text-slate-500">Annual CTC</div>
                              <div className="text-xl font-bold text-slate-900">{fmtInr(livePreview.annualCtc)}</div>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-1.5">
                              <div className="font-semibold text-xs uppercase text-slate-500">Earnings (Monthly)</div>
                              <div className="flex justify-between"><span>Basic</span><span className="font-mono">{fmtInr(livePreview.basic)}</span></div>
                              <div className="flex justify-between"><span>HRA</span><span className="font-mono">{fmtInr(livePreview.hra)}</span></div>
                              <div className="flex justify-between"><span>Conveyance</span><span className="font-mono">{fmtInr(livePreview.conveyance)}</span></div>
                              <div className="flex justify-between"><span>Medical</span><span className="font-mono">{fmtInr(livePreview.medical)}</span></div>
                              <div className="flex justify-between"><span>Special Allowance</span><span className="font-mono">{fmtInr(livePreview.special)}</span></div>
                              <div className="flex justify-between border-t pt-1 font-semibold">
                                <span>Gross Earnings</span><span className="font-mono">{fmtInr(livePreview.gross)}</span>
                              </div>
                            </div>
                            <div className="space-y-1.5">
                              <div className="font-semibold text-xs uppercase text-slate-500">Deductions &amp; Employer PF</div>
                              <div className="flex justify-between"><span>Employee PF</span><span className="font-mono">{fmtInr(livePreview.eePf)}</span></div>
                              <div className="flex justify-between"><span>Employee ESIC</span><span className="font-mono">{fmtInr(livePreview.eeEsic)}</span></div>
                              <div className="flex justify-between"><span>Professional Tax</span><span className="font-mono">{fmtInr(livePreview.pt)}</span></div>
                              <div className="flex justify-between"><span>TDS (Tax)</span><span className="font-mono">{fmtInr(livePreview.tds)}</span></div>
                              <div className="flex justify-between text-slate-500"><span>Employer PF + ESIC</span><span className="font-mono">{fmtInr(livePreview.erPf + livePreview.erEsic)}</span></div>
                              <div className="flex justify-between border-t pt-1 font-semibold text-rose-700">
                                <span>Total Deductions</span><span className="font-mono">{fmtInr(livePreview.deductions)}</span>
                              </div>
                            </div>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </div>
              )}
            </TabsContent>

            <TabsContent value="leaves" className="mt-4 space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {(profile.leaveBalances ?? []).map((b: any) => (
                  <Card key={b.leaveType}>
                    <CardHeader className="pb-2">
                      <CardDescription className="text-xs font-semibold">{b.leaveType}</CardDescription>
                      <CardTitle className="text-2xl text-indigo-700">{b.availableDays} <span className="text-xs font-normal text-slate-500">days left</span></CardTitle>
                    </CardHeader>
                    <CardContent className="text-xs text-slate-600 flex justify-between">
                      <span>Quota: {b.allocatedDays}</span>
                      <span>Used: {b.usedDays}</span>
                      <span>Pending: {b.pendingDays}</span>
                    </CardContent>
                  </Card>
                ))}
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Update Annual Leave Quota</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  <Select value={quotaType} onValueChange={(v) => setQuotaType(v as any)}>
                    <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ANNUAL_LEAVE">ANNUAL_LEAVE</SelectItem>
                      <SelectItem value="SICK_LEAVE">SICK_LEAVE</SelectItem>
                      <SelectItem value="CASUAL_LEAVE">CASUAL_LEAVE</SelectItem>
                      <SelectItem value="WFH">WFH</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input className="w-32" type="number" value={quotaDays} onChange={(e) => setQuotaDays(e.target.value)} />
                  <Button
                    onClick={() =>
                      runAction("Updated annual leave allocation.", async () => {
                        await apiFetch(`/api/v1/people/${empId}`, {
                          method: "POST",
                          body: JSON.stringify({
                            action: "ALLOCATE_LEAVE_QUOTA",
                            payload: { leaveType: quotaType, allocatedDays: Number(quotaDays) },
                          }),
                        });
                      })
                    }
                  >
                    Save Quota
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader><CardTitle className="text-base">Employee Leave &amp; WFH History</CardTitle></CardHeader>
                <CardContent className="divide-y">
                  {(profile.leaveRequests ?? []).length === 0 ? (
                    <p className="py-3 text-sm text-slate-500">No leave or WFH requests recorded yet.</p>
                  ) : (
                    (profile.leaveRequests ?? []).map((l: any) => (
                      <div key={l.id} className="py-2.5 flex items-center justify-between text-sm">
                        <div>
                          <span className="font-semibold">{l.request_kind}</span> · {l.start_date} to {l.end_date} ({l.days_count}d)
                          <p className="text-xs text-slate-500">{l.reason}</p>
                        </div>
                        <Badge variant="outline">{l.approval_status}</Badge>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="overview" className="mt-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Personal, Reporting Hierarchy &amp; Job Details</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Department</label>
                      <Input value={department} onChange={(e) => setDepartment(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Designation</label>
                      <Input value={designation} onChange={(e) => setDesignation(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Reporting Manager</label>
                      <Select value={reportingManagerId} onValueChange={setReportingManagerId}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="NONE">No Reporting Manager</SelectItem>
                          {directory.map((d: any) => (
                            <SelectItem key={d.id} value={d.id}>{d.full_name} ({d.employee_code})</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Work Mode</label>
                      <Select value={workMode} onValueChange={setWorkMode}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="OFFICE">OFFICE</SelectItem>
                          <SelectItem value="ONSITE_KITCHEN">ONSITE_KITCHEN</SelectItem>
                          <SelectItem value="FIELD">FIELD</SelectItem>
                          <SelectItem value="REMOTE">REMOTE</SelectItem>
                          <SelectItem value="HYBRID">HYBRID</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Shift Name</label>
                      <Input value={shiftName} onChange={(e) => setShiftName(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Gender</label>
                      <Select value={gender} onValueChange={setGender}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="NONE">Not Specified</SelectItem>
                          <SelectItem value="MALE">MALE</SelectItem>
                          <SelectItem value="FEMALE">FEMALE</SelectItem>
                          <SelectItem value="OTHER">OTHER</SelectItem>
                          <SelectItem value="PREFER_NOT_TO_SAY">PREFER_NOT_TO_SAY</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Date of Birth</label>
                      <Input type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Blood Group</label>
                      <Input placeholder="O+, A+, B+" value={bloodGroup} onChange={(e) => setBloodGroup(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Probation End Date</label>
                      <Input type="date" value={probationEnd} onChange={(e) => setProbationEnd(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Emergency Contact Name</label>
                      <Input value={emergencyName} onChange={(e) => setEmergencyName(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Emergency Contact Phone</label>
                      <Input value={emergencyPhone} onChange={(e) => setEmergencyPhone(e.target.value)} />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-600">Current Address</label>
                      <Input value={currentAddress} onChange={(e) => setCurrentAddress(e.target.value)} />
                    </div>
                  </div>
                  <Button
                    onClick={() =>
                      runAction("Updated full employee personal & reporting profile.", async () => {
                        await apiFetch(`/api/v1/people/${empId}`, {
                          method: "PATCH",
                          body: JSON.stringify({
                            department: department.trim() || undefined,
                            designation: designation.trim() || undefined,
                            workMode,
                            shiftName: shiftName.trim() || undefined,
                            reportingManagerId: reportingManagerId === "NONE" ? null : reportingManagerId,
                            gender: gender === "NONE" ? null : gender,
                            dateOfBirth: dob || null,
                            bloodGroup: bloodGroup.trim() || null,
                            probationEndDate: probationEnd || null,
                            currentAddress: currentAddress.trim() || null,
                            emergencyContactName: emergencyName.trim(),
                            emergencyContactPhone: emergencyPhone.trim(),
                          }),
                        });
                      })
                    }
                  >
                    Save Personal &amp; Job Profile
                  </Button>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="attendance" className="mt-4">
              <Card>
                <CardHeader><CardTitle className="text-base">Recent Attendance &amp; Clock Logs</CardTitle></CardHeader>
                <CardContent className="divide-y">
                  {(profile.attendanceLogs ?? []).length === 0 ? (
                    <p className="py-3 text-sm text-slate-500">No attendance clock-ins recorded yet.</p>
                  ) : (
                    (profile.attendanceLogs ?? []).map((a: any) => (
                      <div key={a.id} className="py-2.5 flex justify-between text-sm">
                        <span><strong>{a.work_date}</strong> · {a.work_mode}</span>
                        <Badge variant="outline">{a.status}</Badge>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        )}
      </div>
    </AdminLayout>
  );
}
