/**
 * Browser-side record of where each legacy collection's last list came from
 * (Redis, memory or a direct DB read), taken from the X-Cache headers sent by
 * GET /api/v1/phase{3,4,5}/legacy. Pages read it with useLegacyCacheMeta()
 * to show the cache badge in their header. Purely informational: nothing here
 * changes what data a page gets.
 */
import { readCacheMetaFromHeaders, type WorkspaceCacheMeta } from "@/components/admin/workspace/cache-status"

type Listener = () => void

const metaByCollection = new Map<string, WorkspaceCacheMeta>()
const listeners = new Set<Listener>()

const LEGACY_LIST_PATH = /^\/api\/v1\/phase[345]\/legacy(?:\?|$)/

/** Returns the collection name if `path` is a legacy list read, else null. */
export function legacyListCollectionFromPath(path: string): string | null {
  if (!LEGACY_LIST_PATH.test(path)) return null
  const query = path.split("?")[1] || ""
  const collection = new URLSearchParams(query).get("collection")
  return collection || null
}

/** Called by legacyIamFetch after every successful response. Ignores non-list paths and responses without X-Cache. */
export function recordLegacyCacheMeta(path: string, headers: { get(name: string): string | null }): void {
  const collection = legacyListCollectionFromPath(path)
  if (!collection) return
  const meta = readCacheMetaFromHeaders(headers)
  if (meta.source === "unknown") return
  metaByCollection.set(collection, meta)
  listeners.forEach((listener) => listener())
}

export function getLegacyCacheMeta(collection: string): WorkspaceCacheMeta | null {
  return metaByCollection.get(collection) ?? null
}

export function subscribeLegacyCacheMeta(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetLegacyCacheMetaForTest(): void {
  metaByCollection.clear()
  listeners.clear()
}
