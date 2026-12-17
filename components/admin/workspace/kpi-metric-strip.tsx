import { ArrowDownRight, ArrowUpRight, Minus, type LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { TONE_CLASSES, type WorkspaceTone } from "./tones"
import { KpiStripSkeleton } from "./skeletons"

export interface KpiMetric {
  key: string
  label: string
  value: React.ReactNode
  hint?: React.ReactNode
  icon?: LucideIcon
  tone?: WorkspaceTone
  /** Change vs previous period, e.g. 12.5 → "▲ 12.5%". Sign picks the arrow. */
  delta?: number | null
  deltaLabel?: string
  /** For metrics where going down is good (e.g. overdue count), flip the delta colour. */
  lowerIsBetter?: boolean
  onClick?: () => void
  active?: boolean
}

function DeltaBadge({ delta, label, lowerIsBetter }: { delta: number; label?: string; lowerIsBetter?: boolean }) {
  const direction = delta > 0 ? "up" : delta < 0 ? "down" : "flat"
  const good = direction === "flat" ? null : (direction === "up") !== Boolean(lowerIsBetter)
  const Icon = direction === "up" ? ArrowUpRight : direction === "down" ? ArrowDownRight : Minus
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 text-[11px] font-semibold",
        good === null ? "text-slate-500" : good ? "text-emerald-600" : "text-rose-600"
      )}
    >
      <Icon aria-hidden="true" className="h-3 w-3" />
      {Math.abs(delta).toLocaleString("en-IN", { maximumFractionDigits: 1 })}%
      {label && <span className="font-normal text-slate-500 ml-0.5">{label}</span>}
    </span>
  )
}

/** Row of KPI cards at the top of a workspace. Cards with onClick act as quick filters. */
export function KpiMetricStrip({ metrics, loading = false, className }: { metrics: KpiMetric[]; loading?: boolean; className?: string }) {
  if (loading) return <KpiStripSkeleton count={metrics.length || 4} />
  const cols = metrics.length >= 5 ? "lg:grid-cols-5" : metrics.length === 3 ? "lg:grid-cols-3" : metrics.length <= 2 ? "lg:grid-cols-2" : "lg:grid-cols-4"
  return (
    <div className={cn("grid grid-cols-2 md:grid-cols-3 gap-3", cols, className)}>
      {metrics.map((metric) => {
        const tone = TONE_CLASSES[metric.tone ?? "neutral"]
        const Icon = metric.icon
        const body = (
          <>
            <div className="flex items-start justify-between gap-2">
              <div className={cn("text-[11px] font-medium", tone.label)}>{metric.label}</div>
              {Icon && <Icon aria-hidden="true" className={cn("h-4 w-4 shrink-0", tone.icon)} />}
            </div>
            <div className={cn("text-lg font-bold mt-0.5 tabular-nums", tone.value)}>{metric.value}</div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {typeof metric.delta === "number" && Number.isFinite(metric.delta) && (
                <DeltaBadge delta={metric.delta} label={metric.deltaLabel} lowerIsBetter={metric.lowerIsBetter} />
              )}
              {metric.hint && <span className={cn("text-[11px]", tone.hint)}>{metric.hint}</span>}
            </div>
          </>
        )
        const cardClass = cn(
          "rounded-xl border p-3.5 text-left shadow-sm transition-colors",
          tone.card,
          metric.active && "ring-2 ring-indigo-400 ring-offset-1"
        )
        return metric.onClick ? (
          <button
            key={metric.key}
            type="button"
            onClick={metric.onClick}
            aria-pressed={metric.active ?? false}
            className={cn(cardClass, "hover:border-indigo-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500")}
          >
            {body}
          </button>
        ) : (
          <div key={metric.key} className={cardClass}>
            {body}
          </div>
        )
      })}
    </div>
  )
}
