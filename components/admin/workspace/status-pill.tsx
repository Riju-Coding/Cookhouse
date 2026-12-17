import { cn } from "@/lib/utils"
import { TONE_CLASSES, statusTone, type WorkspaceTone } from "./tones"

/**
 * Small rounded status label with a coloured dot.
 * Pass `tone` to force a colour; otherwise it's picked from the status text
 * (e.g. "Approved" → emerald, "Overdue" → rose).
 */
export function StatusPill({
  status,
  tone,
  className,
  children,
}: {
  status?: string | null
  tone?: WorkspaceTone
  className?: string
  children?: React.ReactNode
}) {
  const resolved = TONE_CLASSES[tone ?? statusTone(status)]
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium",
        resolved.pill,
        className
      )}
    >
      <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", resolved.dot)} />
      {children ?? status ?? "—"}
    </span>
  )
}
