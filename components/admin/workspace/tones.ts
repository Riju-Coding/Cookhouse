/**
 * Shared colour tones for the INhouseFM workspace kit.
 *
 * Every KPI card, status pill and badge picks one of these tones so that
 * "rose" means the same thing on Stock, Compliances and Ticketing.
 * Class strings are written out in full so Tailwind can see them.
 */
export type WorkspaceTone = "neutral" | "indigo" | "emerald" | "rose" | "amber" | "sky" | "violet"

interface ToneClasses {
  /** Card border + soft tinted background (KPI cards, panels). */
  card: string
  /** Small label text on a tinted card. */
  label: string
  /** Big value text on a tinted card. */
  value: string
  /** Secondary hint text on a tinted card. */
  hint: string
  /** Pill / badge: background, text and border. */
  pill: string
  /** Leading dot inside a pill. */
  dot: string
  /** Icon colour. */
  icon: string
}

export const TONE_CLASSES: Record<WorkspaceTone, ToneClasses> = {
  neutral: {
    card: "border-slate-200 bg-white",
    label: "text-slate-500",
    value: "text-slate-900",
    hint: "text-slate-400",
    pill: "bg-slate-50 text-slate-700 border-slate-200",
    dot: "bg-slate-400",
    icon: "text-slate-500",
  },
  indigo: {
    card: "border-indigo-200 bg-indigo-50/40",
    label: "text-indigo-700",
    value: "text-indigo-900",
    hint: "text-indigo-600",
    pill: "bg-indigo-50 text-indigo-700 border-indigo-200",
    dot: "bg-indigo-500",
    icon: "text-indigo-600",
  },
  emerald: {
    card: "border-emerald-200 bg-emerald-50/30",
    label: "text-emerald-700",
    value: "text-emerald-800",
    hint: "text-emerald-600",
    pill: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dot: "bg-emerald-500",
    icon: "text-emerald-600",
  },
  rose: {
    card: "border-rose-200 bg-rose-50/30",
    label: "text-rose-700",
    value: "text-rose-800",
    hint: "text-rose-600",
    pill: "bg-rose-50 text-rose-700 border-rose-200",
    dot: "bg-rose-500",
    icon: "text-rose-600",
  },
  amber: {
    card: "border-amber-200 bg-amber-50/40",
    label: "text-amber-800",
    value: "text-amber-900",
    hint: "text-amber-700",
    pill: "bg-amber-50 text-amber-800 border-amber-200",
    dot: "bg-amber-500",
    icon: "text-amber-600",
  },
  sky: {
    card: "border-sky-200 bg-sky-50/40",
    label: "text-sky-700",
    value: "text-sky-900",
    hint: "text-sky-600",
    pill: "bg-sky-50 text-sky-700 border-sky-200",
    dot: "bg-sky-500",
    icon: "text-sky-600",
  },
  violet: {
    card: "border-violet-200 bg-violet-50/40",
    label: "text-violet-700",
    value: "text-violet-900",
    hint: "text-violet-600",
    pill: "bg-violet-50 text-violet-700 border-violet-200",
    dot: "bg-violet-500",
    icon: "text-violet-600",
  },
}

/**
 * Maps the status words used across modules (tickets, compliances,
 * approvals, stock) to one tone, so pages don't each invent colours.
 * Unknown statuses fall back to neutral.
 */
const STATUS_TONE_MAP: Record<string, WorkspaceTone> = {
  active: "emerald",
  approved: "emerald",
  completed: "emerald",
  closed: "emerald",
  done: "emerald",
  resolved: "emerald",
  compliant: "emerald",
  paid: "emerald",
  present: "emerald",
  open: "sky",
  new: "sky",
  submitted: "sky",
  "in progress": "indigo",
  in_progress: "indigo",
  processing: "indigo",
  assigned: "indigo",
  pending: "amber",
  "on hold": "amber",
  on_hold: "amber",
  draft: "amber",
  expiring: "amber",
  late: "amber",
  inactive: "neutral",
  archived: "neutral",
  cancelled: "neutral",
  canceled: "neutral",
  rejected: "rose",
  failed: "rose",
  overdue: "rose",
  expired: "rose",
  breached: "rose",
  "non-compliant": "rose",
  absent: "rose",
  negative: "rose",
}

export function statusTone(status: string | null | undefined): WorkspaceTone {
  if (!status) return "neutral"
  return STATUS_TONE_MAP[status.trim().toLowerCase()] ?? "neutral"
}
