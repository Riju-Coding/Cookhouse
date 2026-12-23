"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import NextTopLoader from "nextjs-toploader";
import {
  Bell,
  Building2,
  Command,
  KeyRound,
  LogOut,
  Menu,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ActivityTracker } from "@/components/attendance/ActivityTracker";
import { SessionTimeTracker } from "@/components/attendance/SessionTimeTracker";
import { UiVersionToggle } from "@/components/admin/ui-version-toggle";
import {
  type AdminNavItem,
  type InhouseEcosystem,
  type UiMode,
} from "@/components/admin/nav-registry";
import {
  environmentEcosystemTabs,
  environmentFor,
  environmentHomeRedirect,
  roleLabel,
} from "@/components/admin/environments";

interface InhouseEnterpriseShellProps {
  children: React.ReactNode;
  uiMode: UiMode;
  onUiModeChange: (mode: UiMode) => void;
  accessibleItems: AdminNavItem[];
  pendingApprovalsCount: number;
  userType?: string;
  isSuperAdmin?: boolean;
  onSignOut: () => Promise<void>;
}

interface AuthMeOrganization {
  tenant_id: string;
  org_type: "PLATFORM_OPERATOR" | "VENDOR" | "CLIENT";
  display_name: string;
}

interface AuthMeSession {
  userId: string;
  activeTenantId: string;
  orgType: "PLATFORM_OPERATOR" | "VENDOR" | "CLIENT";
  roles: string[];
  permissions: string[];
  organizations: AuthMeOrganization[];
}

function readCsrfCookieClient(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)inhousefm_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

function canSeeV2Route(href: string, session: AuthMeSession): boolean {
  const { orgType, roles, permissions } = session;
  const isSuper = roles.includes("platform_super_admin");
  if (isSuper || href === "/admin" || href === "/admin/inhouse-core") return true;

  const isDevOnly =
    (roles.includes("internal_lead_developer") || roles.includes("internal_developer")) &&
    !roles.includes("internal_ops_manager");
  const permSet = new Set(permissions);
  switch (href) {
    case "/admin/inhouse-vendor-erp":
      if (isDevOnly) return false;
      return orgType === "VENDOR" || (orgType === "PLATFORM_OPERATOR" && permSet.has("org.contract:read"));
    case "/admin/inhouse-client-portal":
      if (isDevOnly) return false;
      return orgType === "CLIENT" || (orgType === "PLATFORM_OPERATOR" && permSet.has("org.location:read"));
    case "/admin/inhouse-people":
    case "/admin/people":
      return permSet.has("people.directory:read") || permSet.has("people.directory:manage");
    case "/admin/inhouse-workplace":
      return orgType === "PLATFORM_OPERATOR" || permSet.has("work.item:read") || permSet.has("hrms.attendance:self");
    case "/admin/inhouse-devops-pm":
      return (
        orgType === "PLATFORM_OPERATOR" &&
        (roles.includes("internal_lead_developer") ||
          roles.includes("internal_developer") ||
          permSet.has("projects.work:manage") ||
          permSet.has("devops.deploy:request") ||
          permSet.has("itsm.ticket:triage"))
      );
    case "/admin/inhouse-automation-bi":
      return permSet.has("analytics.bi:read") || permSet.has("automation.flow:manage");
    default:
      return true;
  }
}

export function InhouseEnterpriseShell({
  children,
  uiMode,
  onUiModeChange,
  accessibleItems,
  pendingApprovalsCount,
  userType,
  isSuperAdmin,
  onSignOut,
}: InhouseEnterpriseShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [activeEco, setActiveEco] = useState<"all" | InhouseEcosystem>("all");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [pgSession, setPgSession] = useState<AuthMeSession | null>(null);
  const [switchingEnv, setSwitchingEnv] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/v1/auth/me", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.userId) setPgSession(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pathname]);

  const environment = environmentFor(pgSession?.orgType);
  const ecosystemTabs = useMemo(() => environmentEcosystemTabs(pgSession?.orgType), [pgSession?.orgType]);

  // Vendor and company users land on their own home instead of the operator dashboard.
  useEffect(() => {
    const target = environmentHomeRedirect(pgSession?.orgType, pathname);
    if (target) router.replace(target);
  }, [pgSession?.orgType, pathname, router]);

  const handleEnvSwitch = async (targetTenantId: string) => {
    if (!targetTenantId || targetTenantId === pgSession?.activeTenantId) return;
    setSwitchingEnv(true);
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      const csrf = readCsrfCookieClient();
      if (csrf) headers["x-csrf-token"] = csrf;
      const res = await fetch("/api/v1/auth/switch-org", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ tenantId: targetTenantId }),
      });
      if (res.ok) {
        const data = await res.json();
        const orgType = data?.activeTenant?.orgType as "PLATFORM_OPERATOR" | "VENDOR" | "CLIENT" | undefined;
        router.push(environmentFor(orgType)?.home ?? "/admin/inhouse-core");
        router.refresh();
        window.location.reload();
      }
    } finally {
      setSwitchingEnv(false);
    }
  };

  const handleCombinedSignOut = async () => {
    try {
      const headers: Record<string, string> = {};
      const csrf = readCsrfCookieClient();
      if (csrf) headers["x-csrf-token"] = csrf;
      await fetch("/api/v1/auth/logout", { method: "POST", headers, credentials: "include" });
    } catch {
      // ignore PG logout failures
    }
    await onSignOut();
  };

  useEffect(() => {
    const matched = accessibleItems.find((item) => item.href === pathname && item.ecosystem !== "command");
    if (matched) {
      setActiveEco(matched.ecosystem);
    }
  }, [pathname, accessibleItems]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      } else if (e.key === "Escape") {
        setCmdOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const scopedNavItems = useMemo(() => {
    if (activeEco === "all") return accessibleItems;
    return accessibleItems.filter((item) => item.ecosystem === activeEco || item.href === "/admin");
  }, [activeEco, accessibleItems]);

  const v2Items = useMemo(
    () =>
      scopedNavItems.filter(
        (i) => i.engine === "INHOUSE_V2" && (!pgSession || canSeeV2Route(i.href, pgSession))
      ),
    [scopedNavItems, pgSession]
  );
  const classicItems = useMemo(
    () => scopedNavItems.filter((i) => i.engine === "FIRESTORE_LIVE"),
    [scopedNavItems]
  );

  const cmdResults = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase();
    const list = q
      ? accessibleItems.filter(
          (i) => i.name.toLowerCase().includes(q) || i.href.toLowerCase().includes(q) || i.ecosystem.includes(q)
        )
      : accessibleItems.filter((i) => i.engine === "INHOUSE_V2").concat(accessibleItems.slice(0, 8));
    return list.slice(0, 14);
  }, [cmdQuery, accessibleItems]);

  const NavRail = ({ mobile = false }: { mobile?: boolean }) => (
    <div className="flex h-full flex-col bg-slate-900 text-slate-200">
      <div className="px-3 pt-4 pb-2">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 px-2 mb-2">
          Ecosystem Workspace
        </div>
        <div className="grid grid-cols-2 gap-1.5 px-1">
          {ecosystemTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveEco(tab.key)}
              className={cn(
                "rounded-md px-2 py-1.5 text-left text-[11px] font-medium transition-colors truncate",
                activeEco === tab.key
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "bg-slate-800/70 text-slate-300 hover:bg-slate-800 hover:text-white"
              )}
              title={tab.description}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
        {v2Items.length > 0 && (
          <div>
            <div className="px-2 mb-1.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
              <span>INhouseFM v2 Workspaces</span>
              <Badge className="bg-indigo-500/20 text-indigo-200 border-0 text-[9px] px-1.5 py-0">SQL RLS</Badge>
            </div>
            <div className="space-y-0.5">
              {v2Items.map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={mobile ? () => setSidebarOpen(false) : undefined}
                    className={cn(
                      "flex items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium transition-colors",
                      active
                        ? "bg-indigo-600/90 text-white shadow-sm"
                        : "text-slate-300 hover:bg-slate-800 hover:text-white"
                    )}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{item.name}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        )}

        {classicItems.length > 0 && (
          <div>
            <div className="px-2 mb-1.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <span>Live Operational Tools</span>
              <Badge className="bg-emerald-500/15 text-emerald-300 border-0 text-[9px] px-1.5 py-0">Live</Badge>
            </div>
            <div className="space-y-0.5">
              {classicItems.map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={mobile ? () => setSidebarOpen(false) : undefined}
                    className={cn(
                      "flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors",
                      active
                        ? "bg-slate-700 text-white"
                        : "text-slate-400 hover:bg-slate-800/80 hover:text-slate-100"
                    )}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{item.name}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        )}
      </nav>

      <div className="border-t border-slate-800 p-3 space-y-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={handleCombinedSignOut}
          className="w-full justify-start text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          <LogOut className="mr-2 h-4 w-4" />
          Sign Out
        </Button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 [--workspace-sticky-top:4rem]">
      <NextTopLoader color="#4f46e5" height={3} showSpinner={false} />
      <ActivityTracker />

      {/* Enterprise Top Navigation Bar */}
      <header className="fixed top-0 left-0 right-0 z-50 flex h-14 items-center gap-3 border-b border-slate-800 bg-slate-950 px-4 text-white shadow-sm">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSidebarOpen(true)}
          className="lg:hidden text-slate-200 hover:bg-slate-800"
        >
          <Menu className="h-5 w-5" />
        </Button>

        <Link href={environment?.home ?? "/admin"} className="flex items-center gap-2 shrink-0">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white shadow">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="hidden sm:block leading-tight">
            <div className="text-sm font-bold tracking-tight">INhouseFM</div>
            <div className="text-[10px] text-indigo-300">Enterprise Business OS</div>
          </div>
        </Link>

        {/* Cmd+K Global Launcher Button */}
        <button
          type="button"
          onClick={() => setCmdOpen(true)}
          className="ml-2 flex flex-1 max-w-md items-center justify-between rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-400 hover:border-slate-700 hover:text-slate-200 transition-colors"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5" />
            <span>Jump to workspace, menu builder, ITSM, DevOps...</span>
          </span>
          <kbd className="hidden sm:inline-flex items-center gap-0.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
            <Command className="h-2.5 w-2.5" />K
          </kbd>
        </button>

        {/* Right Controls + Environment Switcher + Top-Bar Version Toggle */}
        <div className="ml-auto flex items-center gap-2.5">
          {pgSession ? (
            <div className="flex items-center gap-1.5 rounded-lg bg-slate-900 border border-indigo-500/40 px-2 py-1 text-xs">
              <Building2 className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
              <select
                aria-label="Switch Environment Organization"
                disabled={switchingEnv}
                value={pgSession.activeTenantId}
                onChange={(e) => handleEnvSwitch(e.target.value)}
                className="bg-transparent text-slate-100 text-xs font-medium focus:outline-none max-w-[190px] cursor-pointer"
              >
                {pgSession.organizations.map((org) => (
                  <option key={org.tenant_id} value={org.tenant_id} className="bg-slate-900 text-slate-100">
                    {org.display_name} ({org.org_type})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <Link
              href="/login"
              className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-600/20 px-2.5 py-1 text-xs font-medium text-indigo-200 hover:bg-indigo-600/40"
            >
              <KeyRound className="h-3 w-3" />
              <span>INhouseFM Login</span>
            </Link>
          )}

          {pendingApprovalsCount > 0 && (
            <Link
              href="/admin/approvals"
              className="hidden md:inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-400/30 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/25"
            >
              <Bell className="h-3.5 w-3.5" />
              <span>{pendingApprovalsCount} Pending</span>
            </Link>
          )}

          {environment ? (
            <div
              title={environment.description}
              className={cn("hidden md:flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium", environment.badge)}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", environment.dot)} />
              <span>{environment.label}</span>
              {pgSession?.roles[0] && <span className="hidden xl:inline font-normal opacity-75">{roleLabel(pgSession.roles[0])}</span>}
            </div>
          ) : (
            <div className="hidden xl:flex items-center gap-1.5 rounded-full bg-slate-900 border border-slate-800 px-2.5 py-1 text-[11px] text-slate-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span>{isSuperAdmin ? "Super Admin" : userType || "Operator"}</span>
            </div>
          )}

          <div className="hidden md:block text-xs text-slate-300">
            <SessionTimeTracker />
          </div>

          <UiVersionToggle mode={uiMode} onChange={onUiModeChange} variant="dark" />
        </div>
      </header>

      {/* Mobile Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="fixed inset-0 bg-slate-950/75" onClick={() => setSidebarOpen(false)} />
          <div className="fixed inset-y-0 left-0 flex w-72 flex-col bg-slate-900 shadow-2xl">
            <div className="flex h-14 items-center justify-between px-4 border-b border-slate-800 text-white">
              <span className="font-bold">INhouseFM OS</span>
              <Button variant="ghost" size="sm" onClick={() => setSidebarOpen(false)} className="text-slate-300">
                <X className="h-5 w-5" />
              </Button>
            </div>
            <div className="flex-1 overflow-hidden">
              <NavRail mobile />
            </div>
          </div>
        </div>
      )}

      {/* Desktop Left Rail */}
      <aside className="hidden lg:fixed lg:top-14 lg:bottom-0 lg:left-0 lg:flex lg:w-64 lg:flex-col lg:z-40 border-r border-slate-800">
        <NavRail />
      </aside>

      {/* Main Content Area */}
      <div className="lg:pl-64 pt-14 min-h-screen flex flex-col">
        <main className="flex-1 py-6 px-4 sm:px-6 lg:px-8">{children}</main>
      </div>

      {/* Cmd+K Command Palette Modal */}
      {cmdOpen && (
        <div className="fixed inset-0 z-[60] flex items-start justify-center bg-slate-950/60 pt-20 px-4" onClick={() => setCmdOpen(false)}>
          <div
            className="w-full max-w-xl rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center border-b px-3 py-2.5 gap-2">
              <Search className="h-4 w-4 text-slate-400" />
              <Input
                autoFocus
                placeholder="Type a module name or route (e.g. Ingredients, Vendor ERP, Flows, BI)..."
                value={cmdQuery}
                onChange={(e) => setCmdQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && cmdResults[0]) {
                    router.push(cmdResults[0].href);
                    setCmdOpen(false);
                    setCmdQuery("");
                  }
                }}
                className="border-0 focus-visible:ring-0 shadow-none text-sm"
              />
              <Button variant="ghost" size="sm" onClick={() => setCmdOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
              {cmdResults.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={() => {
                      router.push(item.href);
                      setCmdOpen(false);
                      setCmdQuery("");
                    }}
                    className="flex w-full items-center justify-between px-4 py-2.5 text-left text-sm hover:bg-indigo-50/70 transition-colors"
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="h-4 w-4 text-indigo-600" />
                      <span className="font-medium text-slate-800">{item.name}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <Badge variant="outline" className="text-[10px]">
                        {item.engine === "INHOUSE_V2" ? "INhouseFM v2" : "Firestore"}
                      </Badge>
                    </span>
                  </button>
                );
              })}
              {cmdResults.length === 0 && (
                <div className="px-4 py-8 text-center text-xs text-slate-500">
                  No accessible route matches &ldquo;{cmdQuery}&rdquo;.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
