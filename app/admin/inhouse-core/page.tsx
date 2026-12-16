"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AdminLayout } from "@/components/admin/admin-layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { auth } from "@/lib/firebase";
import {
  ShieldCheck,
  Building2,
  MapPin,
  Users,
  ClipboardList,
  Flag,
  FileCheck2,
  ScrollText,
  RefreshCw,
  KeyRound,
  Lock,
} from "lucide-react";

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
    throw new Error(data.detail || data.title || `HTTP ${res.status}`);
  }
  return data;
}

export default function InhouseCoreFoundationPage() {
  const [health, setHealth] = useState<any>(null);
  const [me, setMe] = useState<any>(null);
  const [locations, setLocations] = useState<any[]>([]);
  const [memberships, setMemberships] = useState<any[]>([]);
  const [workItems, setWorkItems] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [statusMsg, setStatusMsg] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [busy, setBusy] = useState(false);

  // Forms
  const [loginEmail, setLoginEmail] = useState("platform-admin@inhousefm.local");
  const [loginPassword, setLoginPassword] = useState("InhouseDev!2026");
  const [locKind, setLocKind] = useState("BUILDING");
  const [locName, setLocName] = useState("");
  const [workType, setWorkType] = useState("INCIDENT");
  const [workTitle, setWorkTitle] = useState("");
  const [flagKey, setFlagKey] = useState("enable_dual_name_reports");

  const loadWorkspaceData = useCallback(async () => {
    try {
      setErrorMsg("");
      const h = await apiFetch("/api/v1/health");
      setHealth(h);

      try {
        const session = await apiFetch("/api/v1/auth/me");
        setMe(session);

        const [locRes, memRes, workRes, auditRes, flagRes] = await Promise.allSettled([
          apiFetch("/api/v1/orgs/locations"),
          apiFetch("/api/v1/iam/memberships"),
          apiFetch("/api/v1/work-items"),
          apiFetch("/api/v1/audit?limit=25"),
          apiFetch("/api/v1/config/flags"),
        ]);

        if (locRes.status === "fulfilled") setLocations(locRes.value.locations ?? []);
        if (memRes.status === "fulfilled") setMemberships(memRes.value.memberships ?? []);
        if (workRes.status === "fulfilled") setWorkItems(workRes.value.workItems ?? []);
        if (auditRes.status === "fulfilled") setAuditLogs(auditRes.value.auditLogs ?? []);
        if (flagRes.status === "fulfilled") setFlags(flagRes.value.featureFlags ?? {});
      } catch {
        setMe(null);
      }
    } catch (e: any) {
      setErrorMsg(e.message || "Failed loading foundation state.");
    }
  }, []);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusy(true);
    setErrorMsg("");
    setStatusMsg("");
    try {
      await fn();
      setStatusMsg(label);
      await loadWorkspaceData();
    } catch (e: any) {
      setErrorMsg(e.message || "Operation failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminLayout>
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-6 w-6 text-indigo-600" />
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                INhouseFM Core Platform Foundation
              </h1>
              <Badge variant="outline" className="border-indigo-200 bg-indigo-50 text-indigo-700">
                Stage 3 · PostgreSQL RLS + Hybrid Auth
              </Badge>
            </div>
            <p className="text-sm text-slate-600 mt-1">
              Unified Multi-Tenant IAM, Organization Hierarchy, RBAC/ABAC, Polymorphic Work Kernel, S3 Vault &amp; Audit Stream.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={loadWorkspaceData} disabled={busy}>
              <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh State
            </Button>
            {me && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => runAction("Signed out of INhouseFM server session.", () => apiFetch("/api/v1/auth/logout", { method: "POST" }))}
              >
                Sign Out Server Session
              </Button>
            )}
          </div>
        </div>

        {/* Telemetry Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card>
            <CardContent className="pt-4">
              <p className="text-xs font-medium text-slate-500 uppercase">PostgreSQL Engine</p>
              <p className="text-lg font-semibold mt-1">{health?.dbEngine ?? "checking..."}</p>
              <p className="text-xs text-emerald-700 mt-0.5">
                {health?.migrationsApplied?.length ?? 0} SQL migrations active
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <p className="text-xs font-medium text-slate-500 uppercase">Active Tenant Context</p>
              <p className="text-lg font-semibold mt-1 truncate">
                {me
                  ? me.organizations?.find((o: any) => o.tenant_id === me.activeTenantId)?.display_name ?? me.orgType
                  : "Not Signed In"}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">
                {me ? `OrgType: ${me.orgType}` : "Authenticate or bootstrap below"}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <p className="text-xs font-medium text-slate-500 uppercase">Active RBAC Roles</p>
              <p className="text-lg font-semibold mt-1">{me ? me.roles?.join(", ") : "—"}</p>
              <p className="text-xs text-slate-500 mt-0.5">{me ? `${me.permissions?.length ?? 0} server permissions` : "0 active grants"}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4">
              <p className="text-xs font-medium text-slate-500 uppercase">Firebase Auth Bridge</p>
              <p className="text-lg font-semibold mt-1">
                {health?.firebaseBridgeEnabled ? "Active (Server Verified)" : "Disabled"}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">CSRF + HttpOnly Cookies + RLS</p>
            </CardContent>
          </Card>
        </div>

        {statusMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">
            {errorMsg}
          </div>
        )}

        {/* Session & Multi-Tenant Context Card */}
        {!me ? (
          <Card className="border-indigo-200">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <KeyRound className="h-5 w-5 text-indigo-600" />
                Connect to INhouseFM Server Session
              </CardTitle>
              <CardDescription>
                Authenticate against PostgreSQL IAM or exchange your live Firebase session securely on the server.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-3">
                <Label>Email</Label>
                <Input value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} />
                <Label>Password</Label>
                <Input type="password" value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} />
                <div className="flex flex-wrap gap-2 pt-2">
                  <Button
                    disabled={busy}
                    onClick={() =>
                      runAction("Signed in to INhouseFM server session.", async () => {
                        await apiFetch("/api/v1/auth/login", {
                          method: "POST",
                          body: JSON.stringify({ email: loginEmail, password: loginPassword }),
                        });
                      })
                    }
                  >
                    Sign In (Server IAM)
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      runAction("Bootstrapped development Operator, Vendor & Client organizations in PostgreSQL.", async () => {
                        await apiFetch("/api/v1/auth/bootstrap-dev", {
                          method: "POST",
                          body: JSON.stringify({ adminEmail: loginEmail, adminPassword: loginPassword }),
                        });
                      })
                    }
                  >
                    Bootstrap Dev Orgs
                  </Button>
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 border p-4 space-y-3">
                <p className="text-sm font-medium text-slate-800 flex items-center gap-1.5">
                  <Lock className="h-4 w-4 text-indigo-600" /> Hybrid Firebase Auth Bridge (`Option B`)
                </p>
                <p className="text-xs text-slate-600">
                  Exchanges the current Cookhouse browser Firebase ID Token via <code>firebase-admin</code> on the server for a tenant-isolated PostgreSQL session cookie.
                </p>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    runAction("Exchanged Firebase ID token for INhouseFM server session.", async () => {
                      const idToken = await auth.currentUser?.getIdToken();
                      if (!idToken) throw new Error("No active Firebase browser session found.");
                      await apiFetch("/api/v1/auth/firebase-exchange", {
                        method: "POST",
                        body: JSON.stringify({ idToken }),
                      });
                    })
                  }
                >
                  Exchange Current Firebase Token
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-6">
            {/* Context Switcher Bar */}
            <Card>
              <CardContent className="pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <Building2 className="h-5 w-5 text-indigo-600" />
                  <div>
                    <p className="text-sm font-medium text-slate-900">Multi-Context Organization Switcher</p>
                    <p className="text-xs text-slate-500">
                      Every switch validates server DB memberships and isolates PostgreSQL queries via <code>SET LOCAL</code> RLS.
                    </p>
                  </div>
                </div>
                <div className="w-full sm:w-80">
                  <Select
                    value={me.activeTenantId}
                    onValueChange={(tenantId) =>
                      runAction("Switched active tenant context.", async () => {
                        await apiFetch("/api/v1/auth/switch-org", {
                          method: "POST",
                          body: JSON.stringify({ tenantId }),
                        });
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(me.organizations ?? []).map((o: any) => (
                        <SelectItem key={o.tenant_id} value={o.tenant_id}>
                          {o.display_name} ({o.org_type})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </CardContent>
            </Card>

            {/* Foundation Workbench Tabs */}
            <Tabs defaultValue="locations">
              <TabsList className="grid w-full grid-cols-2 md:grid-cols-5 h-auto">
                <TabsTrigger value="locations" className="gap-1.5">
                  <MapPin className="h-4 w-4" /> Locations ({locations.length})
                </TabsTrigger>
                <TabsTrigger value="memberships" className="gap-1.5">
                  <Users className="h-4 w-4" /> Members ({memberships.length})
                </TabsTrigger>
                <TabsTrigger value="work" className="gap-1.5">
                  <ClipboardList className="h-4 w-4" /> Work Kernel ({workItems.length})
                </TabsTrigger>
                <TabsTrigger value="config" className="gap-1.5">
                  <Flag className="h-4 w-4" /> Flags &amp; Vault
                </TabsTrigger>
                <TabsTrigger value="audit" className="gap-1.5">
                  <ScrollText className="h-4 w-4" /> Audit ({auditLogs.length})
                </TabsTrigger>
              </TabsList>

              <TabsContent value="locations" className="mt-4">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Tenant Location Hierarchy</CardTitle>
                    <CardDescription>Sites, Buildings, Cafeterias &amp; Kitchens isolated by active tenant RLS.</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <Select value={locKind} onValueChange={setLocKind}>
                        <SelectTrigger className="sm:w-48"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="SITE">SITE</SelectItem>
                          <SelectItem value="BUILDING">BUILDING</SelectItem>
                          <SelectItem value="CAFETERIA">CAFETERIA</SelectItem>
                          <SelectItem value="CENTRAL_KITCHEN">CENTRAL_KITCHEN</SelectItem>
                          <SelectItem value="WAREHOUSE">WAREHOUSE</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        placeholder="Location name (e.g. Tower B Cafeteria)"
                        value={locName}
                        onChange={(e) => setLocName(e.target.value)}
                      />
                      <Button
                        disabled={busy || locName.trim().length < 2}
                        onClick={() =>
                          runAction("Location created in active tenant.", async () => {
                            await apiFetch("/api/v1/orgs/locations", {
                              method: "POST",
                              body: JSON.stringify({ locationKind: locKind, name: locName }),
                            });
                            setLocName("");
                          })
                        }
                      >
                        Add Location
                      </Button>
                    </div>
                    <div className="divide-y rounded-md border">
                      {locations.length === 0 ? (
                        <p className="p-4 text-sm text-slate-500">No locations in active tenant yet.</p>
                      ) : (
                        locations.map((loc) => (
                          <div key={loc.id} className="p-3 flex items-center justify-between text-sm">
                            <span className="font-medium">{loc.name}</span>
                            <Badge variant="outline">{loc.location_kind}</Badge>
                          </div>
                        ))
                      )}
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="memberships" className="mt-4">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Organization Directory &amp; ABAC Scopes</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="divide-y rounded-md border">
                      {memberships.map((m) => (
                        <div key={m.id} className="p-3 flex items-center justify-between text-sm">
                          <div>
                            <p className="font-medium">{m.full_name}</p>
                            <p className="text-xs text-slate-500">{m.email} · {m.designation ?? "Member"}</p>
                          </div>
                          <Badge>{m.status}</Badge>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="work" className="mt-4">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Polymorphic Work &amp; SLA Kernel</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <Select value={workType} onValueChange={setWorkType}>
                        <SelectTrigger className="sm:w-52"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="INCIDENT">INCIDENT</SelectItem>
                          <SelectItem value="SERVICE_REQUEST">SERVICE_REQUEST</SelectItem>
                          <SelectItem value="MENU_REVISION">MENU_REVISION</SelectItem>
                          <SelectItem value="HR_LEAVE_WFH">HR_LEAVE_WFH</SelectItem>
                          <SelectItem value="CHANGE_REQUEST">CHANGE_REQUEST</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        placeholder="Work item title..."
                        value={workTitle}
                        onChange={(e) => setWorkTitle(e.target.value)}
                      />
                      <Button
                        disabled={busy || workTitle.trim().length < 3}
                        onClick={() =>
                          runAction("Created work item with SLA clock.", async () => {
                            await apiFetch("/api/v1/work-items", {
                              method: "POST",
                              body: JSON.stringify({ workType, title: workTitle, priority: 2 }),
                            });
                            setWorkTitle("");
                          })
                        }
                      >
                        Create Work Item
                      </Button>
                    </div>
                    <div className="divide-y rounded-md border">
                      {workItems.length === 0 ? (
                        <p className="p-4 text-sm text-slate-500">No work items inside active tenant.</p>
                      ) : (
                        workItems.map((w) => (
                          <div key={w.id} className="p-3 flex items-center justify-between text-sm">
                            <div>
                              <span className="font-mono text-xs text-indigo-600 mr-2">{w.ticket_number}</span>
                              <span className="font-medium">{w.title}</span>
                              <span className="text-xs text-slate-500 ml-2">({w.work_type})</span>
                            </div>
                            <Badge variant="outline">{w.status}</Badge>
                          </div>
                        ))
                      )}
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="config" className="mt-4">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <FileCheck2 className="h-4 w-4 text-indigo-600" /> Tenant Feature Flags &amp; Vault Test
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex gap-2">
                      <Input value={flagKey} onChange={(e) => setFlagKey(e.target.value)} />
                      <Button
                        variant="outline"
                        onClick={() =>
                          runAction("Updated tenant feature flag.", async () => {
                            await apiFetch("/api/v1/config/flags", {
                              method: "POST",
                              body: JSON.stringify({ flags: { [flagKey]: !flags[flagKey] } }),
                            });
                          })
                        }
                      >
                        Toggle Flag ({String(Boolean(flags[flagKey]))})
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() =>
                          runAction("Registered PENDING_SCAN S3 Vault document entry.", async () => {
                            await apiFetch("/api/v1/docs/presign", {
                              method: "POST",
                              body: JSON.stringify({
                                moduleDomain: "compliance",
                                originalName: "fssai-check.pdf",
                                mimeType: "application/pdf",
                                byteSize: 102400,
                              }),
                            });
                          })
                        }
                      >
                        Test S3 Vault Registration
                      </Button>
                    </div>
                    <pre className="rounded-md bg-slate-950 text-slate-100 p-3 text-xs overflow-auto">
                      {JSON.stringify(flags, null, 2)}
                    </pre>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="audit" className="mt-4">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Immutable Partitioned Audit Stream</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="divide-y rounded-md border">
                      {auditLogs.map((a) => (
                        <div key={a.id} className="p-2.5 flex items-center justify-between text-xs">
                          <div>
                            <span className="font-semibold text-slate-800">{a.action}</span>
                            <span className="text-slate-500 ml-2">
                              {a.resource_type}:{a.resource_id}
                            </span>
                          </div>
                          <span className="text-slate-400 font-mono">
                            {new Date(a.created_at).toLocaleString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
