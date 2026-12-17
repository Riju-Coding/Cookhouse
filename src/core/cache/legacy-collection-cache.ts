/**
 * Read-through cache for the legacy collection endpoints, which most admin
 * pages use to load whole collections:
 *   phase2: GET /api/v1/erp/legacy/{catalog/<type>,ingredients,recipes}
 *   phase3-5: GET /api/v1/phase{3,4,5}/legacy?collection=…
 *
 * Design (fail-open, built on redis-cache.ts):
 *  - Each collection has a VERSION token. Cached lists are stored under
 *    `…:<collection>:<version>:<scope>`. Invalidating = writing a new version,
 *    so no SCAN is needed and other instances' in-memory copies stop being read.
 *  - Writes are recorded per transaction and the version is bumped only AFTER
 *    the commit succeeds. A read racing with the write may store old rows,
 *    but under the old version, so nobody reads them again.
 *  - Collections that share SQL tables are invalidated together (GROUPS).
 *  - Very hot / realtime collections are never cached (UNCACHED).
 *  - Callers MUST run permission checks before calling readLegacyListCached and
 *    must put anything that changes the result (user filter, limit, dates) in `scope`.
 */
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { SqlClient } from "@/src/core/db/types";
import { cacheGetJson, cacheSetJson, type CacheHitSource } from "@/src/core/cache/redis-cache";

export type LegacyPhase = "phase2" | "phase3" | "phase4" | "phase5";

const KEY_PREFIX = "legacy:v1";
/** Lifetime of a cached list. Also the worst-case staleness for writes this server can't see (offline sync scripts, Firestore-only writes). */
export const LEGACY_LIST_TTL_SEC = 120;
const VERSION_TTL_SEC = 24 * 60 * 60;
/** Lists bigger than this (serialized) are not cached, to protect Redis and the 250-entry memory fallback. */
export const LEGACY_LIST_MAX_CACHE_BYTES = 5 * 1024 * 1024;

/** Never cached: written every few seconds/minutes by trackers, or realtime by nature, or kept out on purpose. */
const UNCACHED: Record<LegacyPhase, ReadonlySet<string>> = {
  phase2: new Set(),
  // dailyDispatch is left uncached until the Dispatch page is reviewed separately (its workflow is protected).
  phase3: new Set(["dailyDispatch"]),
  phase4: new Set(["login_sessions", "attendance_sessions"]),
  phase5: new Set(["live_notifications"]),
};

/** Collections whose list results depend on the same tables: a write to one invalidates all. */
const GROUPS: Record<LegacyPhase, ReadonlyArray<ReadonlyArray<string>>> = {
  // phase2: catalog types share one table but each list filters by its own entity_type, so no groups.
  phase2: [],
  phase3: [
    ["companies", "vendors", "buildings"], // core_tenancy.organizations + org_locations; buildings map company ids
    ["mealPlans", "subMealPlans", "categories", "menuItems"], // client_meal.legacy_menu_catalog
    ["structureAssignments", "mealPlanStructureAssignments"], // client_meal.legacy_structure_assignments
  ],
  phase4: [["attendance", "attendance_sessions"]],
  phase5: [
    ["tickets", "ticket_comments"],
    ["rewards", "user_reward_stats"],
    [
      "complianceForms",
      "complianceSubForms",
      "complianceTemplates",
      "complianceTemplateFields",
      "complianceRecords",
      "vendorComplianceTemplates",
    ],
  ],
};

export function isLegacyCollectionCacheable(phase: LegacyPhase, collection: string): boolean {
  return !UNCACHED[phase].has(collection);
}

/** The collection itself plus every collection in its group. */
export function relatedLegacyCollections(phase: LegacyPhase, collection: string): string[] {
  const out = new Set<string>([collection]);
  for (const group of GROUPS[phase]) {
    if (group.includes(collection)) group.forEach((c) => out.add(c));
  }
  return Array.from(out);
}

function versionKey(phase: LegacyPhase, collection: string): string {
  return `${KEY_PREFIX}:ver:${phase}:${collection}`;
}

function dataKey(phase: LegacyPhase, collection: string, version: string, scope: string): string {
  return `${KEY_PREFIX}:data:${phase}:${collection}:${version}:${scope}`;
}

function newVersionToken(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Stable, key-safe string for the things that change a list result. */
export function legacyListScopeKey(scope: Record<string, string | number | boolean | null | undefined>): string {
  const parts = Object.keys(scope)
    .sort()
    .filter((k) => scope[k] !== undefined && scope[k] !== null && scope[k] !== "")
    .map((k) => `${k}=${encodeURIComponent(String(scope[k]))}`);
  return parts.length ? parts.join("&") : "all";
}

export interface LegacyListResult<T> {
  items: T[];
  cacheSource: CacheHitSource;
  latencyMs: number;
}

/**
 * Returns the cached list if there is one for the current version, otherwise
 * runs `loader`, stores the result and returns it with cacheSource "miss".
 * Uncacheable collections always run `loader`.
 */
export async function readLegacyListCached<T>(
  phase: LegacyPhase,
  collection: string,
  scope: string,
  loader: () => Promise<T[]>
): Promise<LegacyListResult<T>> {
  const started = Date.now();
  const elapsed = () => Math.max(1, Date.now() - started);

  if (!isLegacyCollectionCacheable(phase, collection)) {
    const items = await loader();
    return { items, cacheSource: "miss", latencyMs: elapsed() };
  }

  const version = (await cacheGetJson<string>(versionKey(phase, collection))).value || "0";
  const key = dataKey(phase, collection, version, scope);
  const cached = await cacheGetJson<T[]>(key);
  if (cached.value) {
    return { items: cached.value, cacheSource: cached.source, latencyMs: elapsed() };
  }

  const items = await loader();
  try {
    if (JSON.stringify(items).length <= LEGACY_LIST_MAX_CACHE_BYTES) {
      await cacheSetJson(key, items, LEGACY_LIST_TTL_SEC);
    }
  } catch {
    // Caching is best-effort; the caller still gets fresh rows.
  }
  return { items, cacheSource: "miss", latencyMs: elapsed() };
}

/** Makes every cached list for these collections (and their groups) unreachable. */
export async function invalidateLegacyCollections(phase: LegacyPhase, collections: Iterable<string>): Promise<void> {
  const all = new Set<string>();
  for (const c of collections) relatedLegacyCollections(phase, c).forEach((r) => all.add(r));
  await Promise.all(
    Array.from(all).map(async (c) => {
      try {
        await cacheSetJson(versionKey(phase, c), newVersionToken(), VERSION_TTL_SEC);
      } catch {
        // Fail-open: the TTL still bounds staleness.
      }
    })
  );
}

// ─── Write tracking inside service transactions ──────────────────────────────

const touchedByTx = new WeakMap<object, { phase: LegacyPhase; collections: Set<string> }>();

/** Call at the start of every insert/update/delete helper with the transaction it runs on. */
export function noteLegacyWrite(tx: SqlClient, collection: string): void {
  touchedByTx.get(tx as unknown as object)?.collections.add(collection);
}

/**
 * Drop-in replacement for withSystemTx in the legacy services: runs the same
 * transaction, then (only if it committed) invalidates every collection that
 * noteLegacyWrite saw.
 */
export function createTrackedSystemTx(phase: LegacyPhase) {
  return async function trackedSystemTx<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> {
    let touched: Set<string> | null = null;
    const result = await withSystemTx(async (tx) => {
      const entry = { phase, collections: new Set<string>() };
      touchedByTx.set(tx as unknown as object, entry);
      touched = entry.collections;
      try {
        return await fn(tx);
      } finally {
        touchedByTx.delete(tx as unknown as object);
      }
    });
    const written = touched as Set<string> | null;
    if (written && written.size > 0) {
      await invalidateLegacyCollections(phase, written);
    }
    return result;
  };
}

/** Response headers that tell the browser where the list came from. */
export function legacyCacheHeaders(result: { cacheSource: CacheHitSource; latencyMs: number }): Record<string, string> {
  return {
    "X-Cache": result.cacheSource,
    "X-Cache-Latency-Ms": String(result.latencyMs),
    // The browser must not reuse this response itself; freshness is handled server-side.
    "Cache-Control": "private, no-store",
  };
}
