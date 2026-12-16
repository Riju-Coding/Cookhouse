"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Building2, KeyRound, ShieldCheck, Sparkles, ArrowRight } from "lucide-react";

function readCsrfCookie(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)inhousefm_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

function resolveDefaultRoute(orgType: string, roles: string[]): string {
  if (orgType === "VENDOR") return "/admin/inhouse-vendor-erp";
  if (orgType === "CLIENT") return "/admin/inhouse-client-portal";
  if (roles.includes("internal_lead_developer") || roles.includes("internal_developer")) {
    return "/admin/inhouse-devops-pm";
  }
  if (roles.includes("internal_hr_exec")) return "/admin/inhouse-people";
  if (roles.includes("platform_super_admin")) return "/admin";
  return "/admin/inhouse-workplace";
}

export default function InhouseEnterpriseLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [mfaRequired, setMfaRequired] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [me, setMe] = useState<any>(null);

  useEffect(() => {
    fetch("/api/v1/auth/me", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.userId) setMe(data);
      })
      .catch(() => {});
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg("");
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      const csrf = readCsrfCookie();
      if (csrf) headers["x-csrf-token"] = csrf;

      const res = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({
          email: email.trim(),
          password,
          totpCode: totpCode.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 202 && data.status === "MFA_REQUIRED") {
        setMfaRequired(true);
        setLoading(false);
        return;
      }
      if (!res.ok) {
        throw new Error(data.detail || data.title || `Sign in failed (HTTP ${res.status})`);
      }

      const meRes = await fetch("/api/v1/auth/me", { credentials: "include" });
      const meData = meRes.ok ? await meRes.json() : null;
      const orgType = meData?.orgType || data?.activeTenant?.orgType || "PLATFORM_OPERATOR";
      const roles: string[] = meData?.roles || [];
      router.push(resolveDefaultRoute(orgType, roles));
      router.refresh();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleSwitchTenant = async (tenantId: string, orgType: string) => {
    setErrorMsg("");
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      const csrf = readCsrfCookie();
      if (csrf) headers["x-csrf-token"] = csrf;

      const res = await fetch("/api/v1/auth/switch-org", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ tenantId }),
      });
      const switched = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(switched.detail || "Environment switch denied.");

      const meRes = await fetch("/api/v1/auth/me", { credentials: "include" });
      const meData = meRes.ok ? await meRes.json() : null;
      router.push(resolveDefaultRoute(orgType, meData?.roles ?? []));
      router.refresh();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to switch workspace.");
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-4">
        <div className="text-center space-y-2">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-lg">
            <Sparkles className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">INhouseFM Enterprise Portal</h1>
          <p className="text-xs text-slate-400">
            Role-isolated login for Internal Engineering, HR, Vendor Teams &amp; Client Corporate Admins
          </p>
        </div>

        <Card className="bg-slate-900 border-slate-800 text-slate-100">
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-indigo-400" /> Sign In with PostgreSQL IAM
            </CardTitle>
            <CardDescription className="text-slate-400 text-xs">
              Routes you automatically to your ecosystem workspace based on assigned role &amp; tenant scope.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {errorMsg && (
              <div className="rounded-md border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleLogin} className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Work Email</label>
                <Input
                  type="email"
                  required
                  placeholder="lead.dev@inhousefm.com or vendor@cookhouse.in"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="bg-slate-950 border-slate-700 text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-300">Password</label>
                <Input
                  type="password"
                  required
                  placeholder="••••••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="bg-slate-950 border-slate-700 text-white"
                />
              </div>
              {mfaRequired && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-amber-300">Authenticator MFA Code</label>
                  <Input
                    type="text"
                    placeholder="6-digit TOTP"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    className="bg-slate-950 border-amber-500/50 text-white"
                  />
                </div>
              )}
              <Button type="submit" disabled={loading} className="w-full bg-indigo-600 hover:bg-indigo-500 text-white">
                {loading ? "Verifying IAM Credentials..." : "Sign In & Launch Workspace"}
              </Button>
            </form>

            {me && (
              <div className="pt-3 border-t border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400 flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" /> Active Session
                  </span>
                  <Badge variant="outline" className="border-indigo-500/40 text-indigo-300">
                    {me.orgType} · {(me.roles ?? []).join(", ") || "Member"}
                  </Badge>
                </div>
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Switch Authorized Environment ({me.organizations?.length ?? 0})
                  </div>
                  {(me.organizations ?? []).map((org: any) => (
                    <button
                      key={org.tenant_id}
                      type="button"
                      onClick={() => handleSwitchTenant(org.tenant_id, org.org_type)}
                      className="w-full flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-left text-xs hover:border-indigo-500 transition-colors"
                    >
                      <span className="flex items-center gap-2">
                        <Building2 className="h-3.5 w-3.5 text-indigo-400" />
                        <span>
                          <span className="font-semibold text-white">{org.display_name}</span>
                          <span className="ml-2 text-[10px] text-slate-400">{org.org_type}</span>
                        </span>
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="pt-2 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
              <Link href="/login" className="hover:text-slate-200 underline">
                Classic Cookhouse Login
              </Link>
              <Link href="/admin/inhouse-core" className="hover:text-indigo-300">
                Core OS Bootstrap →
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
