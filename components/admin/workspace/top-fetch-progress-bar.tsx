"use client"

import { useEffect, useState } from "react"
import { cn } from "@/lib/utils"

/**
 * Thin progress bar for in-page data fetches (initial load and background refresh).
 * Route changes already get NextTopLoader in the shell; this one is for data.
 *
 * - Waits `delayMs` before showing, so instant cache hits don't flash a bar.
 * - Stays visible for at least `minVisibleMs` once shown, so it never flickers.
 * - Renders nothing at all while idle.
 */
export function TopFetchProgressBar({
  active,
  delayMs = 150,
  minVisibleMs = 300,
  className,
}: {
  active: boolean
  delayMs?: number
  minVisibleMs?: number
  className?: string
}) {
  const [visible, setVisible] = useState(false)
  const [shownAt, setShownAt] = useState<number | null>(null)

  useEffect(() => {
    if (active) {
      if (visible) return
      const timer = setTimeout(() => {
        setVisible(true)
        setShownAt(Date.now())
      }, delayMs)
      return () => clearTimeout(timer)
    }
    if (!visible) return
    const elapsed = shownAt ? Date.now() - shownAt : minVisibleMs
    const timer = setTimeout(() => {
      setVisible(false)
      setShownAt(null)
    }, Math.max(0, minVisibleMs - elapsed))
    return () => clearTimeout(timer)
  }, [active, visible, shownAt, delayMs, minVisibleMs])

  if (!visible) return null
  return (
    <div
      role="progressbar"
      aria-label="Loading data"
      className={cn("pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden rounded-t-xl bg-indigo-100", className)}
    >
      <div className="inhouse-progress-indeterminate h-full w-1/3 bg-indigo-500" />
    </div>
  )
}
