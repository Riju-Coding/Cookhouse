"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ChefHat,
  Ticket,
  ClipboardList,
  Code,
  Workflow,
  ShieldCheck,
  ArrowUpRight,
  Layers,
  UtensilsCrossed,
  FileCheck2,
  Truck,
  Sparkles,
  Users,
} from "lucide-react";

const ECOSYSTEM_MODULES = [
  {
    title: "Unified People & Role Hub",
    subtitle: "Separated Internal, Vendor & Client HRMS Templates + Role Firewall",
    href: "/admin/inhouse-people",
    icon: Users,
    accent: "from-rose-500/10 to-pink-500/5 border-rose-200/80",
    badge: "People Master",
  },
  {
    title: "Vendor Catering ERP",
    subtitle: "3-Way Ingredients, BOM Recipes, PO/GRN/FEFO, KOT & GST",
    href: "/admin/inhouse-vendor-erp",
    icon: ChefHat,
    accent: "from-amber-500/10 to-orange-500/5 border-amber-200/80",
    badge: "Ecosystem A",
  },
  {
    title: "Client Dining & QR Edge",
    subtitle: "Sites/Buildings, 5-Tier Menu Approvals, Subsidies & Mobile BFF",
    href: "/admin/inhouse-client-portal",
    icon: Ticket,
    accent: "from-emerald-500/10 to-teal-500/5 border-emerald-200/80",
    badge: "Ecosystem B",
  },
  {
    title: "Internal Workplace (HR & ITSM)",
    subtitle: "Employee Org Chart, HRSD Payroll Vault, Tickets, SLAs & KB",
    href: "/admin/inhouse-workplace",
    icon: ClipboardList,
    accent: "from-blue-500/10 to-cyan-500/5 border-blue-200/80",
    badge: "Ecosystem C",
  },
  {
    title: "Projects, ITAM & DevOps CAB",
    subtitle: "Kanban, Timesheets, Asset Lifecycle, GRC CAPA & Prod Releases",
    href: "/admin/inhouse-devops-pm",
    icon: Code,
    accent: "from-violet-500/10 to-purple-500/5 border-violet-200/80",
    badge: "Engineering",
  },
  {
    title: "Automation Flow Studio & BI",
    subtitle: "No-Code Workflows, Read-Replica Analytics, CSV Packs & Mobile BFF",
    href: "/admin/inhouse-automation-bi",
    icon: Workflow,
    accent: "from-indigo-500/10 to-sky-500/5 border-indigo-200/80",
    badge: "Intelligence",
  },
  {
    title: "Core OS, Multi-Tenancy & SecOps",
    subtitle: "Hybrid Auth Bridge, Tenant Contexts, RLS Hardening & Audits",
    href: "/admin/inhouse-core",
    icon: ShieldCheck,
    accent: "from-slate-500/10 to-slate-500/5 border-slate-300",
    badge: "Platform Core",
  },
];

const CLASSIC_LIVE_SHORTCUTS = [
  { name: "Ingredients (3-Way Linkup)", href: "/admin/ingredients", icon: Layers },
  { name: "Stock Management (Opening/Closing)", href: "/admin/stock-management", icon: ClipboardList },
  { name: "Recipe Master", href: "/admin/recipes", icon: ChefHat },
  { name: "Combined Menu Builder", href: "/admin/combined-menu", icon: UtensilsCrossed },
  { name: "Company Menus", href: "/admin/company-menus", icon: FileCheck2 },
  { name: "Meal Plan Structure", href: "/admin/meal-plan-structure", icon: Layers },
  { name: "Daily Dispatch", href: "/admin/dispatch", icon: Truck },
];

export function InhouseCommandHome({ userLabel }: { userLabel?: string }) {
  const [pgTelemetry, setPgTelemetry] = useState<{ connected: boolean; migrations?: number; tables?: number }>({
    connected: false,
  });

  useEffect(() => {
    let active = true;
    fetch("/api/v1/security/hardening", { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data?.drills) return;
        const latest = data.drills[0];
        if (latest) {
          setPgTelemetry({
            connected: true,
            migrations: latest.verified_migrations,
            tables: latest.verified_tables,
          });
        } else {
          setPgTelemetry({ connected: true });
        }
      })
      .catch(() => {
        // Silently show Core OS sign-in card if user hasn't opened an INhouseFM API session yet
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 p-6 text-white shadow-lg border border-indigo-900/50">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 rounded-full bg-indigo-500/20 px-3 py-1 text-xs font-medium text-indigo-200 border border-indigo-400/30">
              <Sparkles className="h-3.5 w-3.5" />
              INhouseFM Enterprise Business Operating System · Stages 1–8 Complete
            </div>
            <h1 className="text-2xl font-bold tracking-tight">
              Unified Multi-Tenant Command Center{userLabel ? ` · ${userLabel}` : ""}
            </h1>
            <p className="text-sm text-slate-300 max-w-2xl">
              Operate Catering ERP, Client Dining &amp; QR Edge, HRMS/ITSM, DevOps CAB, and Flow Automation side-by-side with zero disruption to live Cookhouse Firestore workflows.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge className="bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 px-3 py-1">
              {pgTelemetry.connected
                ? `PG Session Active${pgTelemetry.tables ? ` · ${pgTelemetry.tables} RLS Tables` : ""}`
                : "PostgreSQL RLS Core Ready"}
            </Badge>
            <Button asChild size="sm" variant="secondary">
              <Link href="/admin/inhouse-core">Open Core OS Session</Link>
            </Button>
          </div>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {ECOSYSTEM_MODULES.map((mod) => {
          const Icon = mod.icon;
          return (
            <Link key={mod.href} href={mod.href} className="group block">
              <Card className={`h-full bg-gradient-to-br ${mod.accent} transition-all hover:shadow-md hover:-translate-y-0.5`}>
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between">
                    <Badge variant="outline" className="bg-white/80 text-slate-700 font-medium">
                      {mod.badge}
                    </Badge>
                    <ArrowUpRight className="h-4 w-4 text-slate-400 group-hover:text-indigo-600 transition-colors" />
                  </div>
                  <CardTitle className="mt-2 flex items-center gap-2 text-base">
                    <Icon className="h-5 w-5 text-indigo-600" />
                    {mod.title}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <CardDescription className="text-slate-600 text-xs leading-relaxed">
                    {mod.subtitle}
                  </CardDescription>
                </CardContent>
              </Card>
            </Link>
          );
        })}
      </div>

      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">Live Cookhouse Firestore Quick-Jump</CardTitle>
              <CardDescription className="text-xs">
                Preserved 100% intact for daily menu operations — switch to &ldquo;Classic UI&rdquo; in the top bar anytime.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
          {CLASSIC_LIVE_SHORTCUTS.map((sc) => {
            const Icon = sc.icon;
            return (
              <Link
                key={sc.href}
                href={sc.href}
                className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/40 transition-colors"
              >
                <Icon className="h-4 w-4 text-slate-500 shrink-0" />
                <span className="truncate">{sc.name}</span>
              </Link>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
