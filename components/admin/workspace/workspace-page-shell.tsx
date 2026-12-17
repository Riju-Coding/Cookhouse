"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { ChevronRight, Database, Download, Filter, Plus, Radio, RefreshCw, type LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { describeCacheStatus, type WorkspaceCacheMeta } from "./cache-status"
import { resolveWorkspaceBreadcrumbs, resolveWorkspaceNavItem, type WorkspaceCrumb } from "./breadcrumbs"
import { TONE_CLASSES } from "./tones"
import { TopFetchProgressBar } from "./top-fetch-progress-bar"

/** Page container: same width, spacing and bottom padding on every module. */
export function WorkspacePageShell({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("space-y-5 max-w-[1600px] mx-auto pb-12", className)}>{children}</div>
}

export interface WorkspaceHeaderProps {
  title: string
  description?: React.ReactNode
  /** Defaults to the icon of this page's nav menu entry. */
  icon?: LucideIcon
  /** Override the trail; by default it is built from the nav registry and current path. */
  breadcrumbs?: WorkspaceCrumb[]
  /** Shown as a pill next to the title, e.g. 128 → "128 records". */
  recordCount?: number | null
  recordLabel?: string
  cache?: WorkspaceCacheMeta | null
  /** Shows the thin progress bar on top of the header (background refresh). */
  fetching?: boolean
  onRefresh?: () => void
  refreshing?: boolean
  onExport?: () => void
  exporting?: boolean
  onToggleFilters?: () => void
  filtersActive?: boolean
  onCreate?: () => void
  createLabel?: string
  /** Extra buttons, placed before the standard ones. */
  actions?: React.ReactNode
  /** Extra badges, placed after the record count and cache badges. */
  badges?: React.ReactNode
  /** Keep the header pinned while the page scrolls. Default true. */
  sticky?: boolean
  className?: string
}

/**
 * ServiceNow-style page header: breadcrumb, title + count pill + cache badge,
 * then one aligned toolbar (custom actions, Refresh, Filters, Export, + New).
 */
export function WorkspaceHeader({
  title,
  description,
  icon,
  breadcrumbs,
  recordCount,
  recordLabel = "records",
  cache,
  fetching = false,
  onRefresh,
  refreshing = false,
  onExport,
  exporting = false,
  onToggleFilters,
  filtersActive = false,
  onCreate,
  createLabel = "New",
  actions,
  badges,
  sticky = true,
  className,
}: WorkspaceHeaderProps) {
  const pathname = usePathname()
  const trail = breadcrumbs ?? resolveWorkspaceBreadcrumbs(pathname)
  const Icon = icon ?? resolveWorkspaceNavItem(pathname)?.icon
  const cacheBadge = describeCacheStatus(cache)

  return (
    <header
      className={cn(
        "relative flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white/95 backdrop-blur border border-slate-200 rounded-xl p-4 shadow-sm",
        sticky && "sticky top-[var(--workspace-sticky-top,0px)] z-10",
        className
      )}
    >
      <TopFetchProgressBar active={fetching || refreshing} />
      <div className="min-w-0">
        {trail.length > 1 && (
          <nav aria-label="Breadcrumb" className="mb-1">
            <ol className="flex flex-wrap items-center gap-1 text-[11px] font-medium text-slate-500">
              {trail.map((crumb, idx) => (
                <li key={`${crumb.label}-${idx}`} className="flex items-center gap-1">
                  {idx > 0 && <ChevronRight aria-hidden="true" className="h-3 w-3 text-slate-300" />}
                  {crumb.href && idx < trail.length - 1 ? (
                    <Link href={crumb.href} className="hover:text-indigo-700 hover:underline">
                      {crumb.label}
                    </Link>
                  ) : (
                    <span aria-current={idx === trail.length - 1 ? "page" : undefined} className={idx === trail.length - 1 ? "text-slate-700" : undefined}>
                      {crumb.label}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {Icon && <Icon aria-hidden="true" className="h-6 w-6 shrink-0 text-indigo-600" />}
          <h1 className="text-xl md:text-2xl font-bold text-slate-900 truncate">{title}</h1>
          {typeof recordCount === "number" && (
            <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-semibold", TONE_CLASSES.neutral.pill)}>
              {recordCount.toLocaleString("en-IN")} {recordLabel}
            </span>
          )}
          {cacheBadge && (
            <span
              title={cacheBadge.title}
              className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", TONE_CLASSES[cacheBadge.tone].pill)}
            >
              {cache?.live ? <Radio aria-hidden="true" className="h-3 w-3 animate-pulse" /> : <Database aria-hidden="true" className="h-3 w-3" />}
              {cacheBadge.label}
            </span>
          )}
          {badges}
        </div>
        {description && <p className="text-xs md:text-sm text-slate-600 mt-1">{description}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {actions}
        {onRefresh && (
          <Button variant="outline" size="sm" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw className={cn("h-4 w-4 mr-1.5", refreshing && "animate-spin")} />
            Refresh
          </Button>
        )}
        {onToggleFilters && (
          <Button
            variant="outline"
            size="sm"
            onClick={onToggleFilters}
            aria-pressed={filtersActive}
            className={cn(filtersActive && "border-indigo-300 bg-indigo-50 text-indigo-700")}
          >
            <Filter className="h-4 w-4 mr-1.5" />
            Filters
          </Button>
        )}
        {onExport && (
          <Button variant="outline" size="sm" onClick={onExport} disabled={exporting}>
            <Download className={cn("h-4 w-4 mr-1.5", exporting && "animate-pulse")} />
            Export
          </Button>
        )}
        {onCreate && (
          <Button size="sm" onClick={onCreate} className="bg-indigo-600 hover:bg-indigo-700 text-white">
            <Plus className="h-4 w-4 mr-1.5" />
            {createLabel}
          </Button>
        )}
      </div>
    </header>
  )
}
