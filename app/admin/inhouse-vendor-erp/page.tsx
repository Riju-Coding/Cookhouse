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
import { ChefHat, Package, Receipt, ShieldAlert, ArrowRightLeft, Users } from "lucide-react";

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

export default function InhouseVendorErpPage() {
  const [me, setMe] = useState<any>(null);
  const [displayMode, setDisplayMode] = useState<"MASTER" | "LEGACY_SQL" | "STORE_RATE_LIST">("MASTER");
  const [ingredients, setIngredients] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [crew, setCrew] = useState<any[]>([]);
  const [errorMsg, setErrorMsg] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  // Quick Add Canonical Ingredient form
  const [canonicalName, setCanonicalName] = useState("");
  const [category, setCategory] = useState("Dairy");
  const [storageCondition, setStorageCondition] = useState<"AMBIENT" | "CHILLER" | "DEEP_FREEZE">("CHILLER");

  // 3-Way Mapping form
  const [mapIngId, setMapIngId] = useState("");
  const [mapSource, setMapSource] = useState<"LEGACY_SQL" | "STORE_RATE_LIST">("LEGACY_SQL");
  const [mapCode, setMapCode] = useState("");
  const [mapName, setMapName] = useState("");
  const [mapRate, setMapRate] = useState("");

  const loadData = useCallback(async () => {
    try {
      setErrorMsg("");
      const session = await apiFetch("/api/v1/auth/me");
      setMe(session);

      const [ingRes, invRes, crewRes] = await Promise.allSettled([
        apiFetch(`/api/v1/vendor/ingredients?mode=${displayMode}`),
        apiFetch("/api/v1/vendor/invoices/client"),
        apiFetch("/api/v1/vendor/crew"),
      ]);
      if (ingRes.status === "fulfilled") setIngredients(ingRes.value.ingredients ?? []);
      if (invRes.status === "fulfilled") setInvoices(invRes.value.invoices ?? []);
      if (crewRes.status === "fulfilled") setCrew(crewRes.value.crew ?? []);
    } catch (e: any) {
      setMe(null);
      setErrorMsg(e.message || "Sign in via /admin/inhouse-core first under a Vendor or Client context.");
    }
  }, [displayMode]);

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
              <ChefHat className="h-6 w-6 text-indigo-600" />
              <h1 className="text-2xl font-bold text-slate-900">INhouseFM Vendor &amp; Catering ERP</h1>
              <Badge variant="outline" className="bg-emerald-50 border-emerald-200 text-emerald-700">
                Stage 4 · PostgreSQL ACID Ledger
              </Badge>
              <Link href="/admin/stock-management">
                <Button size="sm" variant="outline" className="ml-2 gap-1.5 border-indigo-200 text-indigo-700 hover:bg-indigo-50">
                  <Package className="h-4 w-4" /> Stock Manager (Opening / Closing / Issue)
                </Button>
              </Link>
            </div>
            <p className="text-sm text-slate-600 mt-1">
              Canonical Master + Dual-Name 3-Way Data Reconciliation, Recipes/Costing, FEFO Stock, PPQ/MG &amp; SAC 996333 Billing.
            </p>
          </div>
          {me && (
            <div className="flex items-center gap-2">
              <Badge variant="secondary">Tenant: {me.orgType}</Badge>
              <Select value={displayMode} onValueChange={(v) => setDisplayMode(v as any)}>
                <SelectTrigger className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="MASTER">Display: ERP Master Name</SelectItem>
                  <SelectItem value="LEGACY_SQL">Display: Old SQL Billing Name</SelectItem>
                  <SelectItem value="STORE_RATE_LIST">Display: Store Rate List Name</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {statusMsg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{statusMsg}</div>}
        {errorMsg && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{errorMsg}</div>}

        <Tabs defaultValue="ingredients">
          <TabsList className="grid w-full grid-cols-2 md:grid-cols-4 h-auto">
            <TabsTrigger value="ingredients" className="gap-1.5">
              <Package className="h-4 w-4" /> Ingredients &amp; 3-Way Toggle ({ingredients.length})
            </TabsTrigger>
            <TabsTrigger value="crew" className="gap-1.5">
              <Users className="h-4 w-4" /> Vendor Staff &amp; Crew ({crew.length})
            </TabsTrigger>
            <TabsTrigger value="reconcile" className="gap-1.5">
              <ArrowRightLeft className="h-4 w-4" /> 3-Way External Mapping
            </TabsTrigger>
            <TabsTrigger value="billing" className="gap-1.5">
              <Receipt className="h-4 w-4" /> Client GST Invoices ({invoices.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="ingredients" className="mt-4 space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Add Immutable ERP Ingredient</CardTitle>
                <CardDescription>Preserves canonical master identity while allowing SQL &amp; Rate-Sheet toggled billing views.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col sm:flex-row gap-2">
                <Input placeholder="Canonical ingredient (e.g. Malai Paneer Fresh)" value={canonicalName} onChange={(e) => setCanonicalName(e.target.value)} />
                <Input className="sm:w-36" placeholder="Category" value={category} onChange={(e) => setCategory(e.target.value)} />
                <Select value={storageCondition} onValueChange={(v) => setStorageCondition(v as any)}>
                  <SelectTrigger className="sm:w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="AMBIENT">AMBIENT</SelectItem>
                    <SelectItem value="CHILLER">CHILLER</SelectItem>
                    <SelectItem value="DEEP_FREEZE">DEEP_FREEZE</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  disabled={!canonicalName.trim()}
                  onClick={() =>
                    runAction("Created immutable canonical ingredient.", async () => {
                      await apiFetch("/api/v1/vendor/ingredients", {
                        method: "POST",
                        body: JSON.stringify({
                          canonicalName,
                          category,
                          baseUom: "g",
                          purchaseUom: "kg",
                          uomFactor: 1000,
                          storageCondition,
                        }),
                      });
                      setCanonicalName("");
                    })
                  }
                >
                  Create Master Item
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <div className="divide-y rounded-md border">
                  {ingredients.length === 0 ? (
                    <p className="p-4 text-sm text-slate-500">No ingredients in active Vendor tenant yet (switch to Vendor Context in Core OS).</p>
                  ) : (
                    ingredients.map((i) => (
                      <div key={i.id} className="p-3 grid grid-cols-1 md:grid-cols-4 gap-2 text-sm items-center">
                        <div>
                          <p className="font-semibold text-indigo-700">{i.toggledDisplayName}</p>
                          <p className="text-xs text-slate-500">Master: {i.canonical_name}</p>
                        </div>
                        <div className="text-xs text-slate-600">
                          SQL Alias: {i.legacy_sql_name ?? <span className="text-amber-600">Unlinked</span>}
                        </div>
                        <div className="text-xs text-slate-600">
                          Store Rate Alias: {i.store_rate_name ?? <span className="text-amber-600">Unlinked</span>}
                        </div>
                        <div className="flex justify-end gap-2">
                          {i.store_unit_rate && <Badge variant="outline">₹{Number(i.store_unit_rate).toFixed(2)}/{i.purchase_uom}</Badge>}
                          <Badge>{i.storage_condition}</Badge>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="crew" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Vendor Workforce &amp; Kitchen Crew Roster (`VND-02`)</CardTitle>
                <CardDescription>
                  Cookhouse staff synced from Firestore alongside food-handler medical &amp; police verification status.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="divide-y rounded-md border">
                  {crew.length === 0 ? (
                    <p className="p-4 text-sm text-slate-500">
                      No vendor staff synced in active Vendor tenant yet (run <code>pnpm db:sync-firestore</code> and switch to Cookhouse Vendor in Core OS).
                    </p>
                  ) : (
                    crew.map((m) => (
                      <div key={m.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                        <div>
                          <p className="font-semibold text-slate-900">{m.full_name}</p>
                          <p className="text-xs text-slate-500">
                            Role: {m.role_title} {m.phone_e164 ? `· ${m.phone_e164}` : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant={m.status === "ACTIVE" ? "default" : "secondary"}>{m.status}</Badge>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="reconcile" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Link Legacy SQL or Store Rate Item to Master Ingredient</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                <Select value={mapIngId} onValueChange={setMapIngId}>
                  <SelectTrigger><SelectValue placeholder="Master Ingredient" /></SelectTrigger>
                  <SelectContent>
                    {ingredients.map((i) => (
                      <SelectItem key={i.id} value={i.id}>{i.canonical_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={mapSource} onValueChange={(v) => setMapSource(v as any)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="LEGACY_SQL">LEGACY_SQL</SelectItem>
                    <SelectItem value="STORE_RATE_LIST">STORE_RATE_LIST</SelectItem>
                  </SelectContent>
                </Select>
                <Input placeholder="Ext Code (e.g. sql_213)" value={mapCode} onChange={(e) => setMapCode(e.target.value)} />
                <Input placeholder="Ext Name (Old Billing)" value={mapName} onChange={(e) => setMapName(e.target.value)} />
                <div className="flex gap-2">
                  <Input placeholder="Rate ₹" value={mapRate} onChange={(e) => setMapRate(e.target.value)} />
                  <Button
                    disabled={!mapIngId || !mapCode || !mapName}
                    onClick={() =>
                      runAction("Saved 3-Way mapping cleanly.", async () => {
                        await apiFetch("/api/v1/vendor/ingredients/map-3way", {
                          method: "POST",
                          body: JSON.stringify({
                            ingredientId: mapIngId,
                            sourceSystem: mapSource,
                            externalCode: mapCode,
                            externalName: mapName,
                            unitRate: mapRate ? Number(mapRate) : undefined,
                          }),
                        });
                        setMapCode("");
                        setMapName("");
                        setMapRate("");
                      })
                    }
                  >
                    Link
                  </Button>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="billing" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-indigo-600" /> B2B Client Reconciliation &amp; GST Invoices (`SAC 996333`)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="divide-y rounded-md border">
                  {invoices.length === 0 ? (
                    <p className="p-4 text-sm text-slate-500">No invoices visible in active tenant context.</p>
                  ) : (
                    invoices.map((inv) => (
                      <div key={inv.id} className="p-3 flex items-center justify-between text-sm">
                        <div>
                          <p className="font-mono font-semibold">{inv.invoice_number} ({inv.sac_code})</p>
                          <p className="text-xs text-slate-500">
                            Taxable: ₹{inv.taxable_amount} · CGST ₹{inv.cgst_amount} + SGST ₹{inv.sgst_amount} + IGST ₹{inv.igst_amount}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-bold">₹{inv.total_invoice_amt}</p>
                          <Badge variant="outline">{inv.recon_status}</Badge>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
