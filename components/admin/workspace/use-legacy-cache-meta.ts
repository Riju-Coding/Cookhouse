"use client"

import { useSyncExternalStore } from "react"
import { getLegacyCacheMeta, subscribeLegacyCacheMeta } from "@/lib/legacy-cache-meta"
import type { WorkspaceCacheMeta } from "./cache-status"

/**
 * Latest cache result for a legacy collection, for the WorkspaceHeader badge:
 *   const cache = useLegacyCacheMeta("suppliers")
 *   <WorkspaceHeader cache={cache} … />
 * Returns null until the page has loaded that collection once.
 */
export function useLegacyCacheMeta(collection: string): WorkspaceCacheMeta | null {
  return useSyncExternalStore(
    subscribeLegacyCacheMeta,
    () => getLegacyCacheMeta(collection),
    () => null
  )
}
