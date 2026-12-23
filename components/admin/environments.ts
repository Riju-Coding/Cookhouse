/**
 * The three INhouseFM environments. The signed-in organisation's type decides
 * which one a person is in: its home page, which workspace tabs show, and the
 * badge in the top bar. Data scoping is done by the server (RLS); this file
 * only shapes navigation.
 */
import { ECOSYSTEM_TABS, type InhouseEcosystem } from "./nav-registry"

export type OrgType = "PLATFORM_OPERATOR" | "VENDOR" | "CLIENT"
export type EnvironmentKey = "platform" | "vendor" | "client"

export interface EnvironmentInfo {
  key: EnvironmentKey
  orgType: OrgType
  label: string
  description: string
  home: string
  /** Workspace tabs shown in the side rail ("all" is always shown). */
  ecosystems: InhouseEcosystem[] | "all"
  /** Classes for the badge on the dark top bar. */
  badge: string
  dot: string
}

export const ENVIRONMENTS: Record<OrgType, EnvironmentInfo> = {
  PLATFORM_OPERATOR: {
    key: "platform",
    orgType: "PLATFORM_OPERATOR",
    label: "Platform",
    description: "Operator console: every vendor, client and setting",
    home: "/admin/inhouse-core",
    ecosystems: "all",
    badge: "border-violet-400/40 bg-violet-500/10 text-violet-100",
    dot: "bg-violet-400",
  },
  VENDOR: {
    key: "vendor",
    orgType: "VENDOR",
    label: "Vendor",
    description: "Corporate catering: kitchens, stock, menus and your clients",
    home: "/admin/inhouse-vendor-erp",
    ecosystems: ["vendor_erp", "client_portal", "workplace"],
    badge: "border-indigo-400/40 bg-indigo-500/10 text-indigo-100",
    dot: "bg-indigo-400",
  },
  CLIENT: {
    key: "client",
    orgType: "CLIENT",
    label: "Company",
    description: "Your sites, menus, meals and people",
    home: "/admin/inhouse-client-portal",
    ecosystems: ["client_portal", "workplace"],
    badge: "border-sky-400/40 bg-sky-500/10 text-sky-100",
    dot: "bg-sky-400",
  },
}

export function environmentFor(orgType: string | null | undefined): EnvironmentInfo | null {
  return orgType && orgType in ENVIRONMENTS ? ENVIRONMENTS[orgType as OrgType] : null
}

/** Workspace tabs for this environment; everything when the environment is unknown. */
export function environmentEcosystemTabs(orgType: string | null | undefined) {
  const env = environmentFor(orgType)
  if (!env || env.ecosystems === "all") return ECOSYSTEM_TABS
  const allowed = new Set<string>(env.ecosystems)
  return ECOSYSTEM_TABS.filter((tab) => tab.key === "all" || allowed.has(tab.key))
}

/**
 * Where to send someone who opens the generic dashboard. Vendor and company
 * users go to their own home; the platform keeps the command dashboard.
 */
export function environmentHomeRedirect(orgType: string | null | undefined, pathname: string): string | null {
  const env = environmentFor(orgType)
  if (!env || env.key === "platform") return null
  return pathname === "/admin" ? env.home : null
}

/** "vendor_kitchen_manager" → "Kitchen manager". */
export function roleLabel(slug: string | null | undefined): string {
  if (!slug) return ""
  const words = slug.replace(/^(platform|internal|vendor|client)_/, "").split("_").filter(Boolean)
  const text = words.join(" ")
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : ""
}
