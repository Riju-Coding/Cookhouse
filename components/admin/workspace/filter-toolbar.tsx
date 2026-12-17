"use client"

import { Search, X } from "lucide-react"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

export interface ActiveFilterChip {
  key: string
  label: string
  onRemove: () => void
}

/**
 * Unified search + filter bar for data tables.
 * Put page-specific controls (date range, site, status Selects) in `children`;
 * show what is applied with `activeFilters` so users can remove one at a time.
 */
export function FilterToolbar({
  search,
  onSearchChange,
  searchPlaceholder = "Search…",
  activeFilters = [],
  onClearAll,
  resultCount,
  children,
  trailing,
  className,
}: {
  search?: string
  onSearchChange?: (value: string) => void
  searchPlaceholder?: string
  activeFilters?: ActiveFilterChip[]
  /** Clears search and every filter. Shown only when something is applied. */
  onClearAll?: () => void
  /** e.g. "Showing 24 of 310" — pass the already-formatted node. */
  resultCount?: React.ReactNode
  children?: React.ReactNode
  /** Right-aligned slot (view toggles, column pickers). */
  trailing?: React.ReactNode
  className?: string
}) {
  const hasSearch = Boolean(search && search.trim())
  const anythingApplied = hasSearch || activeFilters.length > 0

  return (
    <div className={cn("rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2", className)}>
      <div className="flex flex-wrap items-center gap-2">
        {onSearchChange && (
          <div className="relative w-full sm:w-auto sm:min-w-[260px] sm:flex-1 sm:max-w-md">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              type="search"
              value={search ?? ""}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="h-9 bg-white pl-8 pr-8"
            />
            {hasSearch && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
        {children}
        {(resultCount || trailing) && (
          <div className="ml-auto flex items-center gap-2">
            {resultCount && <span className="text-xs text-slate-500">{resultCount}</span>}
            {trailing}
          </div>
        )}
      </div>

      {anythingApplied && (activeFilters.length > 0 || onClearAll) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {activeFilters.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 py-0.5 pl-2 pr-1 text-[11px] font-medium text-indigo-700"
            >
              {chip.label}
              <button
                type="button"
                onClick={chip.onRemove}
                aria-label={`Remove filter ${chip.label}`}
                className="rounded-full p-0.5 hover:bg-indigo-100"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {onClearAll && (
            <button type="button" onClick={onClearAll} className="text-[11px] font-medium text-slate-500 underline-offset-2 hover:text-rose-600 hover:underline">
              Clear all
            </button>
          )}
        </div>
      )}
    </div>
  )
}
