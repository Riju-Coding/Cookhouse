import { Inbox, SearchX, type LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/**
 * What to show when a table has no rows.
 * - variant "empty": nothing exists yet → offer the create action.
 * - variant "no-results": filters hide everything → offer to clear them.
 */
export function EmptyStatePanel({
  variant = "empty",
  title,
  description,
  icon,
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  compact = false,
  className,
}: {
  variant?: "empty" | "no-results"
  title?: string
  description?: React.ReactNode
  icon?: LucideIcon
  actionLabel?: string
  onAction?: () => void
  secondaryActionLabel?: string
  onSecondaryAction?: () => void
  compact?: boolean
  className?: string
}) {
  const Icon = icon ?? (variant === "no-results" ? SearchX : Inbox)
  const heading = title ?? (variant === "no-results" ? "No matching records" : "Nothing here yet")
  const body =
    description ?? (variant === "no-results" ? "Try a different search or clear the filters." : "Records you add will appear here.")

  return (
    <div className={cn("flex flex-col items-center justify-center text-center", compact ? "py-8 px-4" : "py-14 px-6", className)}>
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-slate-100">
        <Icon aria-hidden="true" className="h-5 w-5 text-slate-500" />
      </div>
      <h3 className="text-sm font-semibold text-slate-900">{heading}</h3>
      <p className="mt-1 max-w-sm text-xs text-slate-500">{body}</p>
      {(onAction || onSecondaryAction) && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {onSecondaryAction && secondaryActionLabel && (
            <Button variant="outline" size="sm" onClick={onSecondaryAction}>
              {secondaryActionLabel}
            </Button>
          )}
          {onAction && actionLabel && (
            <Button size="sm" onClick={onAction} className="bg-indigo-600 hover:bg-indigo-700 text-white">
              {actionLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
