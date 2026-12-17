import { ADMIN_CATEGORIES, ADMIN_NAVIGATION, ECOSYSTEM_TABS, type AdminNavItem } from "@/components/admin/nav-registry"

export interface WorkspaceCrumb {
  label: string
  href?: string
}

function normalizePath(pathname: string | null | undefined): string {
  return (pathname || "").split("?")[0].replace(/\/+$/, "") || "/admin"
}

/** The nav registry entry for this path (longest matching href), or undefined. */
export function resolveWorkspaceNavItem(pathname: string | null | undefined): AdminNavItem | undefined {
  const path = normalizePath(pathname)
  if (path === "/admin") return ADMIN_NAVIGATION.find((item) => item.href === "/admin")
  return ADMIN_NAVIGATION.filter((item) => item.href !== "/admin" && (path === item.href || path.startsWith(`${item.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]
}

/**
 * Builds "Admin / <Ecosystem> / <Page>" breadcrumbs from the nav registry,
 * so a page never has to hard-code its own trail.
 * Uses the longest matching href, so /admin/company-menus/excel-upload
 * resolves to its own entry and not to /admin/company-menus.
 */
export function resolveWorkspaceBreadcrumbs(pathname: string | null | undefined): WorkspaceCrumb[] {
  const path = normalizePath(pathname)
  const crumbs: WorkspaceCrumb[] = [{ label: "Admin", href: "/admin" }]
  if (path === "/admin") return crumbs

  const match = resolveWorkspaceNavItem(path)

  if (!match) {
    const lastSegment = path.split("/").filter(Boolean).pop() || ""
    const label = lastSegment.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    if (label) crumbs.push({ label })
    return crumbs
  }

  const ecosystem = ECOSYSTEM_TABS.find((tab) => tab.key === match.ecosystem)
  const category = ADMIN_CATEGORIES.find((cat) => cat.key === match.category)
  const groupLabel = ecosystem?.label ?? category?.label
  if (groupLabel) crumbs.push({ label: groupLabel })

  crumbs.push({ label: match.name, href: path === match.href ? undefined : match.href })
  if (path !== match.href) {
    const rest = path.slice(match.href.length).split("/").filter(Boolean).pop() || ""
    if (rest) crumbs.push({ label: rest.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) })
  }
  return crumbs
}
