"use client"

import { cn } from "@/lib/utils"
import { EmptyStatePanel } from "./empty-state-panel"
import { TableRowsSkeleton } from "./skeletons"
import { TopFetchProgressBar } from "./top-fetch-progress-bar"

/**
 * Card that wraps a data table with one consistent look:
 * title row, optional toolbar, scrollable body with a sticky header, footer (pagination).
 *
 * States, in priority order:
 *   loading (first load)  → shimmer rows
 *   isEmpty               → `empty` node, or a default EmptyStatePanel
 *   otherwise             → children (your <table>)
 * `refreshing` keeps the rows visible and shows the thin progress bar (stale-while-revalidate).
 *
 * For the table itself, use WORKSPACE_TABLE_CLASSES so density and hover match everywhere.
 */
export function WorkspaceTableCard({
  title,
  description,
  headerRight,
  toolbar,
  footer,
  loading = false,
  refreshing = false,
  isEmpty = false,
  empty,
  skeletonRows = 8,
  skeletonColumns = 5,
  maxBodyHeight = "min(70vh, 900px)",
  children,
  className,
}: {
  title?: React.ReactNode
  description?: React.ReactNode
  headerRight?: React.ReactNode
  toolbar?: React.ReactNode
  footer?: React.ReactNode
  loading?: boolean
  refreshing?: boolean
  isEmpty?: boolean
  empty?: React.ReactNode
  skeletonRows?: number
  skeletonColumns?: number
  /** CSS max-height of the scroll area, so the sticky table header has something to stick to. Pass "none" to disable. */
  maxBodyHeight?: string
  children?: React.ReactNode
  className?: string
}) {
  const hasHeader = Boolean(title || description || headerRight)
  return (
    <section className={cn("relative rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden", className)} aria-busy={loading || refreshing}>
      <TopFetchProgressBar active={refreshing && !loading} />
      {hasHeader && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold text-slate-900">{title}</h2>}
            {description && <p className="text-xs text-slate-500 mt-0.5">{description}</p>}
          </div>
          {headerRight && <div className="flex items-center gap-2">{headerRight}</div>}
        </div>
      )}
      {toolbar && <div className="border-b border-slate-100 px-4 py-2.5">{toolbar}</div>}
      {loading ? (
        <TableRowsSkeleton rows={skeletonRows} columns={skeletonColumns} />
      ) : isEmpty ? (
        empty ?? <EmptyStatePanel />
      ) : (
        <div className="overflow-auto" style={maxBodyHeight === "none" ? undefined : { maxHeight: maxBodyHeight }}>
          {children}
        </div>
      )}
      {footer && !loading && <div className="border-t border-slate-100 px-4 py-2.5">{footer}</div>}
    </section>
  )
}

/**
 * Class names for a plain <table> (or shadcn Table) inside WorkspaceTableCard:
 *   <table className={WORKSPACE_TABLE_CLASSES.table}>
 *     <thead className={WORKSPACE_TABLE_CLASSES.thead}><tr><th className={WORKSPACE_TABLE_CLASSES.th}>…
 *     <tbody><tr className={WORKSPACE_TABLE_CLASSES.tr}><td className={WORKSPACE_TABLE_CLASSES.td}>…
 */
export const WORKSPACE_TABLE_CLASSES = {
  table: "w-full text-sm border-separate border-spacing-0",
  thead: "sticky top-0 z-[1] bg-slate-50",
  th: "border-b border-slate-200 px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500 whitespace-nowrap",
  tr: "even:bg-slate-50/50 hover:bg-indigo-50/40 transition-colors",
  td: "border-b border-slate-100 px-4 py-2.5 align-middle text-slate-700",
  tdNumeric: "border-b border-slate-100 px-4 py-2.5 align-middle text-right tabular-nums text-slate-700",
} as const
