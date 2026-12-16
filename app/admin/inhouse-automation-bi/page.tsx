"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AdminLayout } from "@/components/admin/admin-layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Activity, BarChart3, Play, Smartphone, Workflow, Download, ShieldCheck } from "lucide-react";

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
  if (res.status === 304) return { notModified: true, etag: res.headers.get("etag") };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || data.title || `HTTP ${res.status}`);
  return { ...data, etag: res.headers.get("etag") };
}

export default function InhouseAutomationBiPage() {
  const [flowsData, setFlowsData] = useState<{ flows: any[]; executions: any[] }>({ flows: [], executions: [] });
  const [biData, setBiData] = useState<any>(null);
  const [mobileFeed, setMobileFeed] = useState<any>(null);
  const [mobileEtag, setMobileEtag] = useState<string>("");
  const [flowName, setFlowName] = useState("");
  const [triggerEvent, setTriggerEvent] = useState("work_item.created");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const loadAll = useCallback(async () => {
    setErrorMsg("");
    const [fRes, bRes, mRes] = await Promise.allSettled([
      apiFetch("/api/v1/automation/flows"),
      apiFetch("/api/v1/analytics/dashboard"),
      apiFetch("/api/v1/mobile/bootstrap", mobileEtag ? { headers: { "if-none-match": mobileEtag } } : undefined),
    ]);
    if (fRes.status === "fulfilled") setFlowsData(fRes.value);
    if (bRes.status === "fulfilled") setBiData(bRes.value);
    if (mRes.status === "fulfilled") {
      if (!mRes.value.notModified) {
        setMobileFeed(mRes.value);
        if (mRes.value.etag) setMobileEtag(mRes.value.etag);
      } else {
        setStatusMsg(`Mobile BFF returned HTTP 304 Not Modified (ETag ${mRes.value.etag}).`);
      }
    }
  }, [mobileEtag]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const createDraftFlow = async () => {
    try {
      setErrorMsg("");
      const res = await apiFetch("/api/v1/automation/flows", {
        method: "POST",
        body: JSON.stringify({
          action: "CREATE",
          payload: {
            name: flowName.trim() || `Flow ${Date.now()}`,
            triggerEvent: triggerEvent.trim() || "work_item.created",
            outboundWebhookUrl: webhookUrl.trim() || undefined,
            steps: [
              { stepId: "s1", kind: "QUEUE_NOTIFICATION", config: { title: "Automation Check", body: "Executed." } },
            ],
          },
        }),
      });
      setFlowName("");
      setStatusMsg(`Created draft flow ${res.flow?.name} (Dry-Run locked until activated).`);
      await loadAll();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed creating flow");
    }
  };

  const triggerFlowExecution = async (flowId: string, dryRun: boolean) => {
    try {
      setErrorMsg("");
      const res = await apiFetch("/api/v1/automation/flows", {
        method: "POST",
        body: JSON.stringify({
          action: "EXECUTE",
          payload: {
            flowId,
            correlationId: `ui-${Date.now()}`,
            recursionDepth: 0,
            dryRun,
          },
        }),
      });
      setStatusMsg(`Flow executed (${res.execution?.executionMode}): ${res.execution?.status}`);
      await loadAll();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed executing flow");
    }
  };

  const computeSnapshot = async () => {
    try {
      setErrorMsg("");
      await apiFetch("/api/v1/analytics/dashboard", {
        method: "POST",
        body: JSON.stringify({ action: "COMPUTE_SNAPSHOT", payload: {} }),
      });
      setStatusMsg("Computed today's cross-domain KPI snapshot cleanly.");
      await loadAll();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Snapshot failed");
    }
  };

  const exportCsvPack = async () => {
    try {
      setErrorMsg("");
      const res = await apiFetch("/api/v1/analytics/dashboard", {
        method: "POST",
        body: JSON.stringify({
          action: "GENERATE_REPORT",
          payload: { reportType: "EXECUTIVE_PACK", outputFormat: "CSV" },
        }),
      });
      setStatusMsg(`Report ${res.report?.jobId?.slice(0, 8)} ready (${res.report?.rowCount} rows, SHA256 verified).`);
      await loadAll();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Export failed");
    }
  };

  return (
    <AdminLayout>
      <div className="space-y-6 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">INhouseFM Automation Studio, BI & Mobile Edge</h1>
            <p className="text-sm text-muted-foreground">
              Stage 6: Cycle-Guarded Flow Studio (`AUT-01`), Read-Replica BI & Exports (`ANL-01`), and ETag Mobile BFF (`CLI-08`).
            </p>
          </div>
          <Button variant="outline" onClick={loadAll}>
            <Activity className="mr-2 h-4 w-4" /> Refresh Telemetry
          </Button>
        </div>

        {statusMsg && (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-900">
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
            {errorMsg}
          </div>
        )}

        <Tabs defaultValue="automation" className="space-y-4">
          <TabsList>
            <TabsTrigger value="automation">
              <Workflow className="mr-2 h-4 w-4" /> Flow Studio (`AUT-01`)
            </TabsTrigger>
            <TabsTrigger value="analytics">
              <BarChart3 className="mr-2 h-4 w-4" /> Executive BI (`ANL-01`)
            </TabsTrigger>
            <TabsTrigger value="mobile">
              <Smartphone className="mr-2 h-4 w-4" /> Mobile BFF (`CLI-08`)
            </TabsTrigger>
          </TabsList>

          <TabsContent value="automation" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Create Safe No-Code Automation Flow</CardTitle>
                <CardDescription>
                  Enforces max recursion depth `5`, max step quota `100`, HTTPS SSRF guard, and Sandbox Dry-Run before activation.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 md:grid-cols-4">
                <Input placeholder="Flow name" value={flowName} onChange={(e) => setFlowName(e.target.value)} />
                <Input placeholder="Trigger event" value={triggerEvent} onChange={(e) => setTriggerEvent(e.target.value)} />
                <Input placeholder="Optional HTTPS Webhook" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} />
                <Button onClick={createDraftFlow}>Save Draft Flow</Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Registered Flows & Guarded Execution Trace</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {flowsData.flows.map((f) => (
                  <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3">
                    <div>
                      <div className="font-medium">{f.name}</div>
                      <div className="text-xs text-muted-foreground">
                        Trigger: {f.trigger_event} · Steps: {f.step_count}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={f.status === "ACTIVE" ? "default" : "secondary"}>{f.status}</Badge>
                      <Button size="sm" variant="outline" onClick={() => triggerFlowExecution(f.id, true)}>
                        <Play className="mr-1 h-3 w-3" /> Dry-Run
                      </Button>
                    </div>
                  </div>
                ))}
                {flowsData.flows.length === 0 && (
                  <p className="text-sm text-muted-foreground">No flows created in current tenant yet.</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="analytics" className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Read-Replica Executive KPIs (`READ ONLY` + 5s Timeout)</CardTitle>
                  <CardDescription>
                    Cross-domain snapshot isolated strictly by PostgreSQL RLS and Blind-Cost / HRSD privacy boundaries.
                  </CardDescription>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={computeSnapshot}>
                    <ShieldCheck className="mr-2 h-4 w-4" /> Compute Snapshot
                  </Button>
                  <Button onClick={exportCsvPack}>
                    <Download className="mr-2 h-4 w-4" /> Generate Safe CSV
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {biData?.liveMetrics ? (
                  <div className="grid gap-3 md:grid-cols-3">
                    {Object.entries(biData.liveMetrics).map(([k, v]) => (
                      <div key={k} className="rounded border p-3">
                        <div className="text-xs text-muted-foreground">{k}</div>
                        <div className="text-xl font-bold">{String(v)}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">Sign in via `/admin/inhouse-core` to inspect BI metrics.</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="mobile" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Mobile BFF Edge Feed (`/api/v1/mobile/bootstrap`)</CardTitle>
                <CardDescription>
                  Current ETag: `{mobileEtag || "none"}` · Enforces zero vendor-cost leakage and automatic offboarding lock.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {mobileFeed ? (
                  <pre className="max-h-80 overflow-auto rounded bg-slate-950 p-4 text-xs text-slate-100">
                    {JSON.stringify(mobileFeed, null, 2)}
                  </pre>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Switch context to an active `CLIENT` employee membership (`client.mobile:self`) to inspect live mobile delta payload.
                  </p>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
