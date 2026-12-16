"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AdminLayout } from "@/components/admin/admin-layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UtensilsCrossed, Users, Ticket, CheckCircle2, XCircle, Ban } from "lucide-react";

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
  if (!res.ok) throw new Error(data.detail || data.title || `HTTP ${res.status}`);
  return data;
}

export default function InhouseClientPortalPage() {
  const [me, setMe] = useState<any>(null);
  const [menuSlots, setMenuSlots] = useState<any[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  // Quick employee onboard inputs
  const [empCode, setEmpCode] = useState("");
  const [empName, setEmpName] = useState("");
  const [empEmail, setEmpEmail] = useState("");
  const [scanToken, setScanToken] = useState("");

  const loadData = useCallback(async () => {
    try {
      setErrorMsg("");
      const session = await apiFetch("/api/v1/auth/me");
      setMe(session);

      const [menusRes, empRes, ordRes] = await Promise.allSettled([
        apiFetch("/api/v1/client/menus?publishedOnly=false"),
        apiFetch("/api/v1/client/employees"),
        apiFetch("/api/v1/client/orders"),
      ]);
      if (menusRes.status === "fulfilled") setMenuSlots(menusRes.value.slots ?? []);
      if (empRes.status === "fulfilled") setEmployees(empRes.value.employees ?? []);
      if (ordRes.status === "fulfilled") setOrders(ordRes.value.orders ?? []);
    } catch (e: any) {
      setMe(null);
      setErrorMsg(e.message || "Sign in under Client or Vendor context via /admin/inhouse-core.");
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
      setErrorMsg(e.message || "Request failed.");
    }
  };

  return (
    <AdminLayout>
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <UtensilsCrossed className="h-6 w-6 text-indigo-600" />
              <h1 className="text-2xl font-bold text-slate-900">INhouseFM Client Dining &amp; Menus Portal</h1>
              <Badge variant="outline" className="border-indigo-200 bg-indigo-50 text-indigo-700">
                Stage 4B · ABAC Menus, Subsidies &amp; Signed QR
              </Badge>
            </div>
            <p className="text-sm text-slate-600 mt-1">
              Building Menu Approval Workflows, Corporate Employee Lifecycle, Subsidized Meal Ordering &amp; Atomic Counter QR Verification.
            </p>
          </div>
          {me && <Badge variant="secondary">Context: {me.orgType}</Badge>}
        </div>

        {statusMsg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{statusMsg}</div>}
        {errorMsg && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{errorMsg}</div>}

        <Tabs defaultValue="menus">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="menus" className="gap-1.5">
              <UtensilsCrossed className="h-4 w-4" /> Building 5-Tier Menus ({menuSlots.length})
            </TabsTrigger>
            <TabsTrigger value="employees" className="gap-1.5">
              <Users className="h-4 w-4" /> Employees ({employees.length})
            </TabsTrigger>
            <TabsTrigger value="orders" className="gap-1.5">
              <Ticket className="h-4 w-4" /> Meal Orders &amp; QR ({orders.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="menus" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Submitted &amp; Published 5-Tier Menus</CardTitle>
                <CardDescription>Client Building Admins approve/publish menus cleanly scoped to their assigned building.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="divide-y rounded-md border">
                  {menuSlots.length === 0 ? (
                    <p className="p-4 text-sm text-slate-500">No menu slots available in active tenant context.</p>
                  ) : (
                    menuSlots.map((slot) => (
                      <div key={slot.slot_id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm">
                        <div>
                          <p className="font-semibold">
                            {slot.item_name} <span className="text-xs font-normal text-slate-500">({slot.dietary_tag})</span>
                          </p>
                          <p className="text-xs text-slate-500">
                            {slot.service_date} · {slot.service_name} &gt; {slot.sub_service_name} &gt; {slot.meal_plan_name} &gt; {slot.sub_meal_plan_name} · ₹{slot.selling_price_inr}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant={slot.workflow_status === "PUBLISHED" ? "default" : "outline"}>
                            {slot.workflow_status} v{slot.version_no}
                          </Badge>
                          {slot.workflow_status === "SUBMITTED" && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-emerald-700"
                                onClick={() =>
                                  runAction("Menu approved & published.", () =>
                                    apiFetch(`/api/v1/client/menus/${slot.menu_id}/decide`, {
                                      method: "POST",
                                      body: JSON.stringify({ decision: "APPROVED" }),
                                    })
                                  )
                                }
                              >
                                <CheckCircle2 className="h-4 w-4 mr-1" /> Publish
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-rose-700"
                                onClick={() =>
                                  runAction("Menu rejected.", () =>
                                    apiFetch(`/api/v1/client/menus/${slot.menu_id}/decide`, {
                                      method: "POST",
                                      body: JSON.stringify({ decision: "REJECTED", notes: "Needs revision" }),
                                    })
                                  )
                                }
                              >
                                <XCircle className="h-4 w-4 mr-1" /> Reject
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="employees" className="mt-4 space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Corporate Employee Directory</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <Input placeholder="Emp Code (E-101)" value={empCode} onChange={(e) => setEmpCode(e.target.value)} />
                  <Input placeholder="Full Name" value={empName} onChange={(e) => setEmpName(e.target.value)} />
                  <Input placeholder="corporate@company.com" value={empEmail} onChange={(e) => setEmpEmail(e.target.value)} />
                  <Button
                    disabled={!empCode || !empName || !empEmail}
                    onClick={() =>
                      runAction("Onboarded client employee cleanly.", async () => {
                        await apiFetch("/api/v1/client/employees", {
                          method: "POST",
                          body: JSON.stringify({
                            employeeCode: empCode,
                            fullName: empName,
                            corporateEmail: empEmail,
                          }),
                        });
                        setEmpCode("");
                        setEmpName("");
                        setEmpEmail("");
                      })
                    }
                  >
                    Add Employee
                  </Button>
                </div>
                <div className="divide-y rounded-md border">
                  {employees.map((emp) => (
                    <div key={emp.id} className="p-3 flex items-center justify-between text-sm">
                      <div>
                        <p className="font-medium">{emp.full_name} ({emp.employee_code})</p>
                        <p className="text-xs text-slate-500">{emp.corporate_email}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant={emp.lifecycle_status === "ACTIVE" ? "default" : "destructive"}>
                          {emp.lifecycle_status}
                        </Badge>
                        {emp.lifecycle_status === "ACTIVE" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              runAction("Employee offboarded and meal subsidies revoked.", () =>
                                apiFetch(`/api/v1/client/employees/${emp.id}/offboard`, { method: "POST" })
                              )
                            }
                          >
                            <Ban className="h-3.5 w-3.5 mr-1" /> Offboard
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="orders" className="mt-4 space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Meal Orders, Subsidy Splits &amp; Counter QR Redemption</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex gap-2">
                  <Input
                    placeholder="Paste signed QR token at Vendor Counter to redeem..."
                    value={scanToken}
                    onChange={(e) => setScanToken(e.target.value)}
                  />
                  <Button
                    disabled={!scanToken.trim()}
                    onClick={() =>
                      runAction("QR Coupon verified and redeemed atomically.", async () => {
                        await apiFetch("/api/v1/vendor/qr/redeem", {
                          method: "POST",
                          body: JSON.stringify({ signedQrToken: scanToken.trim() }),
                        });
                        setScanToken("");
                      })
                    }
                  >
                    Scan &amp; Redeem
                  </Button>
                </div>
                <div className="divide-y rounded-md border">
                  {orders.map((o) => (
                    <div key={o.id} className="p-3 flex items-center justify-between text-sm">
                      <div>
                        <p className="font-mono font-semibold">{o.coupon_code} ({o.order_kind})</p>
                        <p className="text-xs text-slate-500">
                          {o.service_date} · Gross ₹{o.gross_amount} (Subsidy ₹{o.subsidy_amount} / Co-pay ₹{o.copay_amount})
                        </p>
                      </div>
                      <Badge variant={o.order_status === "REDEEMED" ? "default" : "outline"}>{o.order_status}</Badge>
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
