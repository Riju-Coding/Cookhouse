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
import { Textarea } from "@/components/ui/textarea";
import { Users, ShieldCheck, FileSpreadsheet, Settings, UserPlus, Ban } from "lucide-react";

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

export default function InhousePeoplePage() {
  const [data, setData] = useState<any>(null);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  // Form states
  const [empCode, setEmpCode] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [department, setDepartment] = useState("Operations");
  const [designation, setDesignation] = useState("Executive");
  const [roleSlug, setRoleSlug] = useState("");
  const [initialPassword, setInitialPassword] = useState("");
  const [workMode, setWorkMode] = useState("OFFICE");
  const [csvText, setCsvText] = useState("");

  const [prefix, setPrefix] = useState("EMP");
  const [attendanceMode, setAttendanceMode] = useState("GEOFENCED");

  const loadDirectory = useCallback(async () => {
    try {
      setErrorMsg("");
      const res = await apiFetch("/api/v1/people");
      setData(res);
      if (res.availableRoles?.length && !roleSlug) {
        setRoleSlug(res.availableRoles[0].slug);
      }
      if (res.hrmsSettings) {
        setPrefix(res.hrmsSettings.employee_code_prefix || "EMP");
        setAttendanceMode(res.hrmsSettings.attendance_mode || "GEOFENCED");
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Sign in via INhouseFM Core OS first.");
    }
  }, [roleSlug]);

  useEffect(() => {
    loadDirectory();
  }, [loadDirectory]);

  const runAction = async (successText: string, fn: () => Promise<void>) => {
    setErrorMsg("");
    setStatusMsg("");
    try {
      await fn();
      setStatusMsg(successText);
      await loadDirectory();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Action failed");
    }
  };

  const sampleCsv = data?.csvTemplateHeaders
    ? `${data.csvTemplateHeaders.join(",")}\n${prefix}-101,Sample Staff,staff101@example.com,+919800000101,Operations,Supervisor,GENERAL_IST,FULL_TIME,OFFICE,2026-12-04,${data.availableRoles?.[0]?.slug || ""},,,2027-12-01,true`
    : "";

  return (
    <AdminLayout>
      <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Users className="h-6 w-6 text-indigo-600" />
            <h1 className="text-2xl font-bold text-slate-900">INhouseFM Unified People &amp; Role Hub</h1>
            {data?.orgType && (
              <Badge className="bg-indigo-600 text-white">Active Scope: {data.orgType}</Badge>
            )}
          </div>
          <p className="text-sm text-slate-600 mt-1">
            One standardized HRMS template across Internal, Vendor &amp; Client teams — locked by an automatic DB Role-Separation Firewall.
          </p>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          {errorMsg}
        </div>
      )}

      <Tabs defaultValue="directory">
        <TabsList className="grid w-full grid-cols-2 md:grid-cols-4 h-auto">
          <TabsTrigger value="directory" className="gap-1.5">
            <Users className="h-4 w-4" /> Unified Directory ({data?.employees?.length ?? 0})
          </TabsTrigger>
          <TabsTrigger value="roles" className="gap-1.5">
            <ShieldCheck className="h-4 w-4" /> Ecosystem Role Firewall
          </TabsTrigger>
          <TabsTrigger value="csv" className="gap-1.5">
            <FileSpreadsheet className="h-4 w-4" /> Standard CSV Format
          </TabsTrigger>
          <TabsTrigger value="settings" className="gap-1.5">
            <Settings className="h-4 w-4" /> HRMS Opt-In Settings
          </TabsTrigger>
        </TabsList>

        <TabsContent value="directory" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <UserPlus className="h-4 w-4 text-indigo-600" /> Onboard Employee in Active {data?.orgType || "Tenant"} Scope
              </CardTitle>
              <CardDescription>
                Only roles belonging to your active ecosystem ({data?.orgType || "..."}) are allowed — cross-ecosystem role mixing is blocked by DB triggers.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2">
              <Input placeholder={`Code (e.g. ${prefix}-101)`} value={empCode} onChange={(e) => setEmpCode(e.target.value)} />
              <Input placeholder="Full Name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
              <Input placeholder="Official Email (optional)" value={email} onChange={(e) => setEmail(e.target.value)} />
              <Input placeholder="Phone (+91...)" value={phone} onChange={(e) => setPhone(e.target.value)} />
              <Input placeholder="Department" value={department} onChange={(e) => setDepartment(e.target.value)} />
              <Input placeholder="Designation" value={designation} onChange={(e) => setDesignation(e.target.value)} />
              <Input
                type="password"
                placeholder="Initial Login Password (min 8 chars, optional)"
                value={initialPassword}
                onChange={(e) => setInitialPassword(e.target.value)}
              />
              <Select value={roleSlug} onValueChange={setRoleSlug}>
                <SelectTrigger>
                  <SelectValue placeholder="Ecosystem Role" />
                </SelectTrigger>
                <SelectContent>
                  {(data?.availableRoles ?? []).map((r: any) => (
                    <SelectItem key={r.slug} value={r.slug}>
                      {r.name} ({r.slug})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex gap-2 md:col-span-4 justify-end">
                <Select value={workMode} onValueChange={setWorkMode}>
                  <SelectTrigger className="w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="OFFICE">OFFICE</SelectItem>
                    <SelectItem value="ONSITE_KITCHEN">ONSITE_KITCHEN</SelectItem>
                    <SelectItem value="FIELD">FIELD</SelectItem>
                    <SelectItem value="REMOTE">REMOTE</SelectItem>
                    <SelectItem value="HYBRID">HYBRID</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  disabled={!empCode.trim() || !fullName.trim()}
                  onClick={() =>
                    runAction(`Onboarded ${fullName} under standard ${data?.orgType} template.`, async () => {
                      const trimmedPass = initialPassword.trim();
                      if (trimmedPass && trimmedPass.length < 8) {
                        throw new Error("Initial Login Password must be at least 8 characters (or leave blank).");
                      }
                      if (trimmedPass && !email.trim()) {
                        throw new Error("Official Email is required when setting an Initial Login Password.");
                      }
                      await apiFetch("/api/v1/people", {
                        method: "POST",
                        body: JSON.stringify({
                          action: "UPSERT_EMPLOYEE",
                          payload: {
                            employeeCode: empCode.trim(),
                            fullName: fullName.trim(),
                            officialEmail: email.trim() || undefined,
                            phoneE164: phone.trim() || undefined,
                            department: department.trim() || undefined,
                            designation: designation.trim() || undefined,
                            roleSlug: roleSlug || undefined,
                            initialPassword: trimmedPass || undefined,
                            workMode,
                          },
                        }),
                      });
                      setEmpCode("");
                      setFullName("");
                      setEmail("");
                      setPhone("");
                      setInitialPassword("");
                    })
                  }
                >
                  Save Employee &amp; Provision Login
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="pt-4">
              <div className="divide-y rounded-md border">
                {(data?.employees ?? []).length === 0 ? (
                  <p className="p-4 text-sm text-slate-500">
                    No unified employees in active tenant context yet. Switch to Cookhouse (VENDOR) or Internal INhouseFM in Core OS, or add above.
                  </p>
                ) : (
                  (data?.employees ?? []).map((emp: any) => (
                    <div key={emp.id} className="p-3 flex flex-wrap items-center justify-between gap-3 text-sm">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-indigo-700">{emp.employee_code}</span>
                          <Link href={`/admin/inhouse-people/${emp.id}`} className="font-semibold text-slate-900 hover:text-indigo-700 hover:underline">
                            {emp.full_name}
                          </Link>
                          <Badge variant={emp.lifecycle_status === "ACTIVE" ? "default" : "secondary"}>
                            {emp.lifecycle_status}
                          </Badge>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {emp.department} · {emp.designation} · {emp.work_mode} · {emp.official_email || emp.phone_e164 || "No contact"}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {(emp.assigned_roles ?? []).map((rs: string) => (
                          <Badge key={rs} variant="outline" className="text-xs">
                            {rs}
                          </Badge>
                        ))}
                        <Link href={`/admin/inhouse-people/${emp.id}`}>
                          <Button size="sm" variant="outline">Open 360° Profile</Button>
                        </Link>
                        {emp.lifecycle_status === "ACTIVE" && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-rose-600 hover:text-rose-700"
                            onClick={() =>
                              runAction(`Offboarded ${emp.full_name} across unified directory & memberships.`, async () => {
                                await apiFetch("/api/v1/people", {
                                  method: "POST",
                                  body: JSON.stringify({
                                    action: "OFFBOARD",
                                    payload: { unifiedEmployeeId: emp.id },
                                  }),
                                });
                              })
                            }
                          >
                            <Ban className="h-3.5 w-3.5 mr-1" /> Offboard
                          </Button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="roles" className="mt-4">
          <div className="grid gap-4 md:grid-cols-3">
            {(["PLATFORM_OPERATOR", "VENDOR", "CLIENT"] as const).map((eco) => {
              const list = data?.roleArchitectureMatrix?.[eco] ?? [];
              return (
                <Card key={eco} className={data?.orgType === eco ? "border-indigo-500 ring-1 ring-indigo-200" : ""}>
                  <CardHeader>
                    <CardTitle className="text-base flex items-center justify-between">
                      <span>{eco === "PLATFORM_OPERATOR" ? "INhouseFM Internal" : eco === "VENDOR" ? "Vendor Workforce" : "Client Corporate"}</span>
                      <Badge variant={data?.orgType === eco ? "default" : "outline"}>{list.length} Roles</Badge>
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Strictly isolated via PostgreSQL trigger <code>trg_enforce_role_org_firewall</code>.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {list.map((r: any) => (
                      <div key={r.slug} className="rounded border p-2.5 text-xs flex items-center justify-between">
                        <div>
                          <div className="font-semibold text-slate-900">{r.name}</div>
                          <div className="font-mono text-slate-500">{r.slug}</div>
                        </div>
                        <Badge variant="secondary">{r.permissionCount} perms</Badge>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </TabsContent>

        <TabsContent value="csv" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Standard Universal CSV Template (`UNIFIED_PEOPLE_STD`)</CardTitle>
              <CardDescription>
                Same format works for Internal Staff, Vendor Kitchen Teams, and Client Employees (including RFID badges &amp; FSSAI medical expiry).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex justify-between items-center">
                <span className="text-xs text-slate-500">Click Load Sample Template or paste your CSV rows below:</span>
                <Button size="sm" variant="outline" onClick={() => setCsvText(sampleCsv)}>
                  Load Standard Sample CSV
                </Button>
              </div>
              <Textarea
                rows={7}
                placeholder="Paste standard CSV with header row..."
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                className="font-mono text-xs"
              />
              <Button
                disabled={!csvText.trim()}
                onClick={() =>
                  runAction("Bulk imported standard employees cleanly.", async () => {
                    await apiFetch("/api/v1/people", {
                      method: "POST",
                      body: JSON.stringify({ action: "BULK_CSV", payload: { csvText } }),
                    });
                    setCsvText("");
                  })
                }
              >
                Import Standard CSV Batch
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="settings" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Organization HRMS Standard Configuration</CardTitle>
              <CardDescription>
                Toggle full HRMS (attendance tracking, leave/WFH approvals, and code prefixes) cleanly per Vendor or Client tenant.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              <Input
                className="w-40"
                placeholder="Prefix (e.g. CHK)"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
              />
              <Select value={attendanceMode} onValueChange={setAttendanceMode}>
                <SelectTrigger className="w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="GEOFENCED">GEOFENCED Attendance</SelectItem>
                  <SelectItem value="BIOMETRIC">BIOMETRIC Sync</SelectItem>
                  <SelectItem value="SHIFT_ONLY">SHIFT_ONLY</SelectItem>
                  <SelectItem value="DISABLED">DISABLED</SelectItem>
                </SelectContent>
              </Select>
              <Button
                onClick={() =>
                  runAction("Saved tenant standard HRMS configuration.", async () => {
                    await apiFetch("/api/v1/people", {
                      method: "POST",
                      body: JSON.stringify({
                        action: "CONFIGURE_HRMS",
                        payload: {
                          hrmsEnabled: true,
                          attendanceMode,
                          leaveWfhEnabled: true,
                          payrollVaultEnabled: false,
                          employeeCodePrefix: prefix || "EMP",
                        },
                      }),
                    });
                  })
                }
              >
                Save HRMS Model
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      </div>
    </AdminLayout>
  );
}
