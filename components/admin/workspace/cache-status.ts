import type { WorkspaceTone } from "./tones"

/** Where a page's data came from on its last load. Mirrors CacheHitSource on the server. */
export type WorkspaceDataSource = "redis" | "memory" | "miss" | "live" | "unknown"

export interface WorkspaceCacheMeta {
  source: WorkspaceDataSource
  /** Server-side latency of the last read, in milliseconds. */
  latencyMs?: number | null
  /** True while an SSE / realtime subscription is connected for this page. */
  live?: boolean
}

export interface CacheBadgeView {
  label: string
  tone: WorkspaceTone
  title: string
}

function msSuffix(latencyMs?: number | null): string {
  if (latencyMs === null || latencyMs === undefined || !Number.isFinite(latencyMs)) return ""
  return ` · ${Math.max(0, Math.round(latencyMs))}ms`
}

/**
 * Turns cache metadata into the text and colour of the header badge.
 * Same wording the Stock workspace already uses, so the two stay in step.
 */
export function describeCacheStatus(meta: WorkspaceCacheMeta | null | undefined): CacheBadgeView | null {
  if (!meta) return null
  if (meta.live) {
    return { label: `Live${msSuffix(meta.latencyMs)}`, tone: "emerald", title: "Realtime updates connected" }
  }
  switch (meta.source) {
    case "redis":
      return { label: `Redis Cached${msSuffix(meta.latencyMs)}`, tone: "indigo", title: "Served from the Redis cache" }
    case "memory":
      return { label: `Cache Ready${msSuffix(meta.latencyMs)}`, tone: "sky", title: "Served from the in-memory cache" }
    case "miss":
      return { label: `Direct Sync${msSuffix(meta.latencyMs)}`, tone: "neutral", title: "Loaded straight from the database" }
    default:
      return null
  }
}

/**
 * Reads the cache headers the legacy read endpoints will send (`X-Cache`, `X-Cache-Latency-Ms`).
 * Accepts anything with a `get(name)` method so it works with fetch `Headers` and test doubles.
 */
export function readCacheMetaFromHeaders(headers: { get(name: string): string | null } | null | undefined): WorkspaceCacheMeta {
  const raw = (headers?.get("x-cache") || "").trim().toLowerCase()
  const source: WorkspaceDataSource = raw === "redis" || raw === "memory" || raw === "miss" ? raw : "unknown"
  const latencyRaw = headers?.get("x-cache-latency-ms")
  const latency = latencyRaw === null || latencyRaw === undefined || latencyRaw === "" ? null : Number(latencyRaw)
  return { source, latencyMs: Number.isFinite(latency as number) ? (latency as number) : null }
}
