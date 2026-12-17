import { cn } from "@/lib/utils"

/**
 * One shimmer block. Uses the `inhouse-shimmer` class from app/globals.css
 * (a soft moving highlight, turned off for prefers-reduced-motion).
 */
export function ShimmerBlock({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("inhouse-shimmer rounded-md bg-slate-200/80", className)} />
}

export function WorkspaceHeaderSkeleton({ actions = 3 }: { actions?: number }) {
  return (
    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
      <div className="space-y-2.5 flex-1">
        <ShimmerBlock className="h-3 w-40" />
        <div className="flex items-center gap-2.5">
          <ShimmerBlock className="h-7 w-7 rounded-lg bg-indigo-100" />
          <ShimmerBlock className="h-6 w-64" />
          <ShimmerBlock className="h-5 w-24 rounded-full bg-slate-100" />
        </div>
        <ShimmerBlock className="h-3.5 w-3/4 max-w-xl bg-slate-100" />
      </div>
      <div className="flex items-center gap-2">
        {Array.from({ length: actions }).map((_, idx) => (
          <ShimmerBlock key={idx} className={cn("h-8 rounded-md bg-slate-100", idx === actions - 1 ? "w-28 bg-indigo-100" : "w-24")} />
        ))}
      </div>
    </div>
  )
}

export function KpiStripSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className={cn("grid grid-cols-2 gap-3", count >= 5 ? "lg:grid-cols-5" : count === 3 ? "lg:grid-cols-3" : "lg:grid-cols-4")}>
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2">
          <ShimmerBlock className="h-3 w-24" />
          <ShimmerBlock className="h-6 w-28" />
          <ShimmerBlock className="h-3 w-20 bg-slate-100" />
        </div>
      ))}
    </div>
  )
}

export function FilterToolbarSkeleton() {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <ShimmerBlock className="h-9 w-full max-w-sm bg-white" />
      <ShimmerBlock className="h-8 w-28 bg-white" />
      <ShimmerBlock className="h-8 w-28 bg-white" />
    </div>
  )
}

/** Rows that look like table rows. Use inside a table card while the first load is running. */
export function TableRowsSkeleton({ rows = 8, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div className="divide-y divide-slate-100" role="status" aria-label="Loading rows">
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <div key={rowIdx} className="flex items-center gap-4 px-4 py-3">
          {Array.from({ length: columns }).map((__, colIdx) => (
            <div key={colIdx} className={cn("space-y-1.5", colIdx === 0 ? "flex-[2]" : "flex-1")}>
              <ShimmerBlock className={cn("h-4", colIdx === 0 ? "w-3/4" : "w-2/3 bg-slate-100")} />
              {colIdx === 0 && <ShimmerBlock className="h-3 w-1/2 bg-slate-100" />}
            </div>
          ))}
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  )
}

/**
 * Full first-load placeholder for a workspace page: header, KPI strip,
 * filter bar and table. Drop-in replacement for a bare "Loading..." text.
 */
export function WorkspaceSkeleton({
  kpis = 4,
  rows = 8,
  columns = 5,
  showFilters = true,
}: {
  kpis?: number
  rows?: number
  columns?: number
  showFilters?: boolean
}) {
  return (
    <div className="space-y-5 max-w-[1600px] mx-auto pb-12 animate-in fade-in duration-300" aria-busy="true">
      <WorkspaceHeaderSkeleton />
      {kpis > 0 && <KpiStripSkeleton count={kpis} />}
      {showFilters && <FilterToolbarSkeleton />}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <ShimmerBlock className="h-5 w-48" />
          <ShimmerBlock className="h-4 w-20 bg-slate-100" />
        </div>
        <TableRowsSkeleton rows={rows} columns={columns} />
      </div>
    </div>
  )
}
