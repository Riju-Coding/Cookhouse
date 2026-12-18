import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Unsubscribe,
} from "firebase/firestore"
import { db } from "../firebase"
import { bestEffortMirror, isAccessDeniedError, LegacyApiError, legacyIamFetch } from "../legacy-iam-client"
import {
  requestStockReason,
  StockChangePendingError,
  StockReasonCancelledError,
  type PendingStockRequest,
  type StockWriteOpts,
} from "../stock-change-client"
import { phase3GetDoc } from "../legacy-phase3-client"
import {
  ingredientsService,
  suppliersService,
  templatesService,
  type Ingredient,
  type Supplier,
  type Template,
} from "../firestore"
import type {
  StockConsumptionEntry,
  StockIssueDepartment,
  StockIssueEntry,
  StockOpeningSnapshot,
  StockPurchaseEntry,
} from "../stock-management"

const COLLECTIONS = {
  OPENING_SNAPSHOTS: "stock_opening_snapshots",
  PURCHASES: "stock_purchases",
  CONSUMPTIONS: "stock_consumptions",
  ISSUES: "stock_issues",
  ISSUE_DEPARTMENTS: "stock_issue_departments",
  SERVICES: "services",
  SUB_SERVICES: "subServices",
  COMPANIES: "companies",
  BUILDINGS: "buildings",
  DAILY_DISPATCH: "dailyDispatch",
} as const

function chunkArray<T>(items: T[], chunkSize = 400): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize))
  }
  return chunks
}

function mapDocs<T>(docs: Array<{ id: string; data: () => any }>): T[] {
  return docs.map((d) => ({ id: d.id, ...d.data() }) as T)
}

export interface StockCompanyRef {
  id: string
  name: string
  code?: string
  regionPreset?: string
  timeZone?: string
  currency?: string
}

export interface StockBuildingRef {
  id: string
  name: string
  code?: string
  companyId: string
  companyName?: string
}

export interface StockServiceRef {
  id: string
  name: string
  order?: number
}

export interface StockSubServiceRef {
  id: string
  name: string
  serviceId: string
  serviceName?: string
}

const STOCK_LEGACY_PATH = "/api/v1/stock/legacy"

/**
 * Sends one stock write. When the server needs a reason (an entry dated before today), asks for
 * one and sends again. When the server files the write for approval instead of applying it,
 * throws StockChangePendingError so callers do not treat it as saved.
 */
async function stockWrite<T = Record<string, unknown>>(
  method: "POST" | "PATCH" | "DELETE",
  body: Record<string, unknown>,
  opts?: StockWriteOpts
): Promise<T & { applied?: boolean; pendingRequest?: PendingStockRequest }> {
  let reason = opts?.reason
  for (let attempt = 0; ; attempt++) {
    const payload = { ...body, ...(reason ? { reason } : {}), ...(opts?.source ? { source: opts.source } : {}) }
    const path =
      method === "DELETE"
        ? `${STOCK_LEGACY_PATH}?kind=${encodeURIComponent(String(body.kind))}&id=${encodeURIComponent(String(body.id))}`
        : STOCK_LEGACY_PATH
    try {
      const res = await legacyIamFetch<T & { applied?: boolean; pendingRequest?: PendingStockRequest }>(path, {
        method,
        body: JSON.stringify(payload),
      })
      if (res.applied === false && res.pendingRequest) throw new StockChangePendingError(res.pendingRequest)
      return res
    } catch (err) {
      if (attempt === 0 && err instanceof LegacyApiError && err.code === "REASON_REQUIRED") {
        const given = await requestStockReason(err.message)
        if (!given) throw new StockReasonCancelledError()
        reason = given
        // Kept on the options so the next write of the same action (an import's other parts) reuses it.
        if (opts) opts.reason = given
        continue
      }
      throw err
    }
  }
}

async function mirrorBatch(collectionName: string, entries: Array<Record<string, any>>, ids: string[] | undefined) {
  await bestEffortMirror(async () => {
    const list = ids || []
    for (const chunk of chunkArray(entries.map((entry, idx) => ({ entry, id: list[idx] })), 400)) {
      const batch = writeBatch(db)
      for (const item of chunk) {
        const ref = item.id ? doc(db, collectionName, item.id) : doc(collection(db, collectionName))
        batch.set(ref, { ...item.entry, createdAt: serverTimestamp(), updatedAt: serverTimestamp() })
      }
      await batch.commit()
    }
  })
}

export interface StockWorkspaceDataset {
  ingredients: Ingredient[]
  templates: Template[]
  suppliers: Supplier[]
  recipes: any[]
  services: StockServiceRef[]
  subServices: StockSubServiceRef[]
  companies: StockCompanyRef[]
  buildings: StockBuildingRef[]
  departments: StockIssueDepartment[]
  storeAliasesByMaster: Record<string, string[]>
  sqlAliasesByMaster: Record<string, string[]>
  snapshots: StockOpeningSnapshot[]
  purchases: StockPurchaseEntry[]
  consumptions: StockConsumptionEntry[]
  issues: StockIssueEntry[]
}

async function notifyStockCacheInvalidate(): Promise<void> {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("inhouse-stock-mutated"))
  }
  try {
    await legacyIamFetch("/api/v1/vendor/stock/cache", {
      method: "POST",
      body: JSON.stringify({ action: "invalidate" }),
    })
  } catch {
    // Non-fatal cache invalidation
  }
}

export interface CachedStockMeta {
  cacheSource: "redis" | "memory" | "miss"
  latencyMs: number
}

export const stockService = {
  async loadWorkspaceDatasetCached(forceRefresh = false): Promise<{
    dataset: StockWorkspaceDataset
    meta: CachedStockMeta
  }> {
    const started = Date.now()
    try {
      const qs = forceRefresh ? "?mode=workspace&refresh=1" : "?mode=workspace"
      const res = await legacyIamFetch<{
        dataset: StockWorkspaceDataset
        cacheSource: "redis" | "memory" | "miss"
        latencyMs: number
      }>(`/api/v1/vendor/stock/cache${qs}`)
      if (res?.dataset) {
        return {
          dataset: res.dataset,
          meta: {
            cacheSource: res.cacheSource,
            latencyMs: res.latencyMs ?? Math.max(1, Date.now() - started),
          },
        }
      }
    } catch (err) {
      if (isAccessDeniedError(err)) throw err
      // Fallback transparently to direct Firestore load
    }
    const dataset = await this.loadWorkspaceDataset()
    return {
      dataset,
      meta: { cacheSource: "miss", latencyMs: Math.max(1, Date.now() - started) },
    }
  },

  async queryCachedLedger(params: {
    fromDate: string
    toDate: string
    valuationMode: "erp_rate" | "actual_purchase"
    q?: string
    category?: string
    activityFilter?: string
    excludeFreshProduce?: boolean
  }) {
    const sp = new URLSearchParams({
      mode: "ledger",
      fromDate: params.fromDate,
      toDate: params.toDate,
      valuationMode: params.valuationMode,
      q: params.q || "",
      category: params.category || "ALL",
      activityFilter: params.activityFilter || "has_stock_or_activity",
      excludeFreshProduce: params.excludeFreshProduce ? "1" : "0",
    })
    return legacyIamFetch<{
      rows: any[]
      totals: any
      negativeItems: number
      cacheSource: "redis" | "memory" | "miss"
      latencyMs: number
    }>(`/api/v1/vendor/stock/cache?${sp.toString()}`)
  },

  async searchIngredientsCached(q: string, limit = 80) {
    const sp = new URLSearchParams({
      mode: "search",
      q: q || "",
      limit: String(limit),
    })
    return legacyIamFetch<{
      items: Ingredient[]
      totalMatches: number
      cacheSource: "redis" | "memory" | "miss"
      latencyMs: number
    }>(`/api/v1/vendor/stock/cache?${sp.toString()}`)
  },
  /**
   * Loads master ERP ingredients, 3-way linkup aliases (Store Rate + Old SQL),
   * recipes (for Dispatch calculation preview), Services/Sub-Services, Departments, Companies/Buildings, and ledgers.
   */
  async loadWorkspaceDataset(): Promise<StockWorkspaceDataset> {
    if (typeof window !== "undefined") {
      try {
        const res = await legacyIamFetch<{ dataset: StockWorkspaceDataset }>("/api/v1/stock/legacy")
        if (res?.dataset) return res.dataset
      } catch (err) {
        if (isAccessDeniedError(err)) throw err
        console.warn("[Phase2 SQL] Falling back to Firestore loadWorkspaceDataset:", err)
      }
    }

    const [
      ingredients,
      templates,
      suppliers,
      rateSettingsSnap,
      recipeMasterSnap,
      recipesSnap,
      servicesSnap,
      subServicesSnap,
      companiesSnap,
      buildingsSnap,
      departmentsSnap,
      snapshotsSnap,
      purchasesSnap,
      consumptionsSnap,
      issuesSnap,
    ] = await Promise.all([
      ingredientsService.getAll(),
      templatesService.getAll(),
      suppliersService.getAll(),
      getDoc(doc(db, "settings", "nov_2026_rate_mappings")).catch(() => null),
      getDocs(collection(db, "recipeMaster")).catch(() => ({ docs: [] })),
      getDocs(collection(db, "recipes")).catch(() => ({ docs: [] })),
      getDocs(collection(db, COLLECTIONS.SERVICES)).catch(() => ({ docs: [] })),
      getDocs(collection(db, COLLECTIONS.SUB_SERVICES)).catch(() => ({ docs: [] })),
      getDocs(collection(db, COLLECTIONS.COMPANIES)).catch(() => ({ docs: [] })),
      getDocs(collection(db, COLLECTIONS.BUILDINGS)).catch(() => ({ docs: [] })),
      getDocs(collection(db, COLLECTIONS.ISSUE_DEPARTMENTS)).catch(() => ({ docs: [] })),
      getDocs(collection(db, COLLECTIONS.OPENING_SNAPSHOTS)).catch(() => ({ docs: [] })),
      getDocs(collection(db, COLLECTIONS.PURCHASES)).catch(() => ({ docs: [] })),
      getDocs(collection(db, COLLECTIONS.CONSUMPTIONS)).catch(() => ({ docs: [] })),
      getDocs(collection(db, COLLECTIONS.ISSUES)).catch(() => ({ docs: [] })),
    ])

    // 1. Build Store Rate List aliases per Master Ingredient ID
    const storeAliasesByMaster: Record<string, string[]> = {}
    if (rateSettingsSnap?.exists()) {
      const rawData = rateSettingsSnap.data() || {}
      const data = rawData.mappings && typeof rawData.mappings === "object" ? rawData.mappings : rawData
      for (const value of Object.values(data)) {
        const m = value as any
        if (m && m.status === "MATCHED" && m.masterId && m.sheetItemName) {
          if (!storeAliasesByMaster[m.masterId]) storeAliasesByMaster[m.masterId] = []
          storeAliasesByMaster[m.masterId].push(String(m.sheetItemName))
        }
      }
    }

    // 2. Build Old SQL aliases per Master Ingredient ID + collect recipes
    const sqlAliasesByMaster: Record<string, string[]> = {}
    const recipeMap = new Map<string, any>()
    for (const d of [...recipeMasterSnap.docs, ...recipesSnap.docs]) {
      const r = { id: d.id, ...d.data() } as any
      recipeMap.set(d.id, r)
      if (Array.isArray(r.ingredients)) {
        for (const rIng of r.ingredients) {
          if (rIng?.ingredientId && rIng?.oldItemName) {
            if (!sqlAliasesByMaster[rIng.ingredientId]) sqlAliasesByMaster[rIng.ingredientId] = []
            sqlAliasesByMaster[rIng.ingredientId].push(String(rIng.oldItemName))
          }
        }
      }
    }

    const services: StockServiceRef[] = servicesSnap.docs
      .map((d) => {
        const v = d.data() as any
        return {
          id: d.id,
          name: String(v?.name || d.id),
          order: Number(v?.order) || 99,
        }
      })
      .sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.name.localeCompare(b.name))

    const subServices: StockSubServiceRef[] = subServicesSnap.docs
      .map((d) => {
        const v = d.data() as any
        return {
          id: d.id,
          name: String(v?.name || d.id),
          serviceId: String(v?.serviceId || ""),
          serviceName: v?.serviceName ? String(v.serviceName) : undefined,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))

    const companies: StockCompanyRef[] = companiesSnap.docs
      .map((d) => {
        const v = d.data() as any
        return {
          id: d.id,
          name: String(v?.name || v?.companyName || d.id),
          code: v?.code ? String(v.code) : undefined,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))

    const buildings: StockBuildingRef[] = buildingsSnap.docs
      .map((d) => {
        const v = d.data() as any
        return {
          id: d.id,
          name: String(v?.name || d.id),
          code: v?.code ? String(v.code) : undefined,
          companyId: String(v?.companyId || ""),
          companyName: v?.companyName ? String(v.companyName) : undefined,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))

    const departments = mapDocs<StockIssueDepartment>(departmentsSnap.docs).sort(
      (a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || a.name.localeCompare(b.name)
    )

    return {
      ingredients,
      templates,
      suppliers,
      recipes: Array.from(recipeMap.values()),
      services,
      subServices,
      companies,
      buildings,
      departments,
      storeAliasesByMaster,
      sqlAliasesByMaster,
      snapshots: mapDocs<StockOpeningSnapshot>(snapshotsSnap.docs),
      purchases: mapDocs<StockPurchaseEntry>(purchasesSnap.docs),
      consumptions: mapDocs<StockConsumptionEntry>(consumptionsSnap.docs),
      issues: mapDocs<StockIssueEntry>(issuesSnap.docs),
    }
  },

  /**
   * Subscribes to live Cloud SQL + Redis workspace ledgers (with instant refresh on local
   * stock mutations and transparent Firestore `onSnapshot` fallback if the API is unreachable).
   */
  subscribeLiveLedgers(handlers: {
    onSnapshots: (rows: StockOpeningSnapshot[]) => void
    onPurchases: (rows: StockPurchaseEntry[]) => void
    onConsumptions: (rows: StockConsumptionEntry[]) => void
    onIssues: (rows: StockIssueEntry[]) => void
    onDepartments: (rows: StockIssueDepartment[]) => void
    onServices?: (rows: StockServiceRef[]) => void
    onSubServices?: (rows: StockSubServiceRef[]) => void
    onCompanies?: (rows: StockCompanyRef[]) => void
    onBuildings?: (rows: StockBuildingRef[]) => void
    onError?: (err: Error) => void
  }): () => void {
    let disposed = false
    let firestoreUnsubs: Unsubscribe[] = []
    let fallbackActive = false

    const attachFirestoreFallback = () => {
      if (fallbackActive || disposed) return
      fallbackActive = true
      const onErr = (err: Error) => handlers.onError?.(err)
      firestoreUnsubs.push(
        onSnapshot(
          collection(db, COLLECTIONS.OPENING_SNAPSHOTS),
          (snap) => handlers.onSnapshots(mapDocs<StockOpeningSnapshot>(snap.docs)),
          onErr
        )
      )
      firestoreUnsubs.push(
        onSnapshot(
          collection(db, COLLECTIONS.PURCHASES),
          (snap) => handlers.onPurchases(mapDocs<StockPurchaseEntry>(snap.docs)),
          onErr
        )
      )
      firestoreUnsubs.push(
        onSnapshot(
          collection(db, COLLECTIONS.CONSUMPTIONS),
          (snap) => handlers.onConsumptions(mapDocs<StockConsumptionEntry>(snap.docs)),
          onErr
        )
      )
      firestoreUnsubs.push(
        onSnapshot(
          collection(db, COLLECTIONS.ISSUES),
          (snap) => handlers.onIssues(mapDocs<StockIssueEntry>(snap.docs)),
          onErr
        )
      )
      firestoreUnsubs.push(
        onSnapshot(
          collection(db, COLLECTIONS.ISSUE_DEPARTMENTS),
          (snap) => {
            const rows = mapDocs<StockIssueDepartment>(snap.docs).sort(
              (a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || a.name.localeCompare(b.name)
            )
            handlers.onDepartments(rows)
          },
          onErr
        )
      )
      if (handlers.onServices) {
        firestoreUnsubs.push(
          onSnapshot(
            collection(db, COLLECTIONS.SERVICES),
            (snap) => {
              const rows: StockServiceRef[] = snap.docs
                .map((d) => {
                  const v = d.data() as any
                  return { id: d.id, name: String(v?.name || d.id), order: Number(v?.order) || 99 }
                })
                .sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.name.localeCompare(b.name))
              handlers.onServices?.(rows)
            },
            onErr
          )
        )
      }
      if (handlers.onSubServices) {
        firestoreUnsubs.push(
          onSnapshot(
            collection(db, COLLECTIONS.SUB_SERVICES),
            (snap) => {
              const rows: StockSubServiceRef[] = snap.docs
                .map((d) => {
                  const v = d.data() as any
                  return {
                    id: d.id,
                    name: String(v?.name || d.id),
                    serviceId: String(v?.serviceId || ""),
                    serviceName: v?.serviceName ? String(v.serviceName) : undefined,
                  }
                })
                .sort((a, b) => a.name.localeCompare(b.name))
              handlers.onSubServices?.(rows)
            },
            onErr
          )
        )
      }
      if (handlers.onCompanies) {
        firestoreUnsubs.push(
          onSnapshot(
            collection(db, COLLECTIONS.COMPANIES),
            (snap) => {
              const rows: StockCompanyRef[] = snap.docs
                .map((d) => {
                  const v = d.data() as any
                  return {
                    id: d.id,
                    name: String(v?.name || v?.companyName || d.id),
                    code: v?.code ? String(v.code) : undefined,
                  }
                })
                .sort((a, b) => a.name.localeCompare(b.name))
              handlers.onCompanies?.(rows)
            },
            onErr
          )
        )
      }
      if (handlers.onBuildings) {
        firestoreUnsubs.push(
          onSnapshot(
            collection(db, COLLECTIONS.BUILDINGS),
            (snap) => {
              const rows: StockBuildingRef[] = snap.docs
                .map((d) => {
                  const v = d.data() as any
                  return {
                    id: d.id,
                    name: String(v?.name || d.id),
                    code: v?.code ? String(v.code) : undefined,
                    companyId: String(v?.companyId || ""),
                    companyName: v?.companyName ? String(v.companyName) : undefined,
                  }
                })
                .sort((a, b) => a.name.localeCompare(b.name))
              handlers.onBuildings?.(rows)
            },
            onErr
          )
        )
      }
    }

    const syncSql = async (refresh = false) => {
      if (disposed || typeof window === "undefined") return
      try {
        const qs = refresh ? "?mode=workspace&refresh=1" : "?mode=workspace"
        const res = await legacyIamFetch<{ dataset: StockWorkspaceDataset }>(`/api/v1/vendor/stock/cache${qs}`)
        if (disposed || !res?.dataset) return
        const ds = res.dataset
        handlers.onSnapshots(ds.snapshots || [])
        handlers.onPurchases(ds.purchases || [])
        handlers.onConsumptions(ds.consumptions || [])
        handlers.onIssues(ds.issues || [])
        handlers.onDepartments(ds.departments || [])
        handlers.onServices?.(ds.services || [])
        handlers.onSubServices?.(ds.subServices || [])
        handlers.onCompanies?.(ds.companies || [])
        handlers.onBuildings?.(ds.buildings || [])
      } catch (err: any) {
        if (isAccessDeniedError(err)) {
          handlers.onError?.(err)
          return
        }
        if (!fallbackActive) {
          console.warn("[Phase2 SQL] subscribeLiveLedgers falling back to Firestore:", err)
          attachFirestoreFallback()
        }
        handlers.onError?.(err instanceof Error ? err : new Error(String(err)))
      }
    }

    void syncSql(false)
    const pollTimer = setInterval(() => {
      if (!fallbackActive) void syncSql(false)
    }, 10_000)

    const onMutated = () => {
      if (!fallbackActive) void syncSql(true)
    }
    if (typeof window !== "undefined") {
      window.addEventListener("inhouse-stock-mutated", onMutated)
    }

    return () => {
      disposed = true
      clearInterval(pollTimer)
      if (typeof window !== "undefined") {
        window.removeEventListener("inhouse-stock-mutated", onMutated)
      }
      for (const unsub of firestoreUnsubs) unsub()
    }
  },

  // ─── ISSUE DEPARTMENTS / COST CENTERS ──────────────────────────────────────
  async addDepartment(
    entry: Omit<StockIssueDepartment, "id" | "createdAt" | "updatedAt">
  ): Promise<string> {
    const res = await legacyIamFetch<{ id: string }>("/api/v1/stock/legacy", {
      method: "POST",
      body: JSON.stringify({ kind: "department", entry }),
    })
    await bestEffortMirror(() =>
      setDoc(doc(db, COLLECTIONS.ISSUE_DEPARTMENTS, res.id), {
        ...entry,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    )
    await notifyStockCacheInvalidate()
    return res.id
  },

  async updateDepartment(id: string, data: Partial<StockIssueDepartment>): Promise<void> {
    await legacyIamFetch("/api/v1/stock/legacy", {
      method: "PATCH",
      body: JSON.stringify({ kind: "department", id, data }),
    })
    await bestEffortMirror(() =>
      updateDoc(doc(db, COLLECTIONS.ISSUE_DEPARTMENTS, id), {
        ...data,
        updatedAt: serverTimestamp(),
      })
    )
    await notifyStockCacheInvalidate()
  },

  async deleteDepartment(id: string): Promise<void> {
    await legacyIamFetch(`/api/v1/stock/legacy?kind=department&id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    })
    await bestEffortMirror(() => deleteDoc(doc(db, COLLECTIONS.ISSUE_DEPARTMENTS, id)))
    await notifyStockCacheInvalidate()
  },

  async loadDispatchForDate(date: string) {
    return phase3GetDoc("dailyDispatch", date)
  },

  // ─── OPENING SNAPSHOTS ──────────────────────────────────────────────────────
  // Every write below may ask for a reason (entries dated before today) and may be sent for
  // approval instead of applied (entries older than yesterday): see lib/stock-change-client.ts.
  async upsertOpeningSnapshots(
    entries: Array<Omit<StockOpeningSnapshot, "id" | "updatedAt">>,
    opts?: StockWriteOpts
  ): Promise<number> {
    if (!entries.length) return 0
    const res = await stockWrite<{ count: number }>("POST", { kind: "snapshots", entries }, opts)
    await bestEffortMirror(async () => {
      for (const chunk of chunkArray(entries, 400)) {
        const batch = writeBatch(db)
        for (const entry of chunk) {
          const id = `${entry.effectiveDate}__${entry.ingredientId}`
          batch.set(
            doc(db, COLLECTIONS.OPENING_SNAPSHOTS, id),
            { ...entry, updatedAt: serverTimestamp() },
            { merge: true }
          )
        }
        await batch.commit()
      }
    })
    await notifyStockCacheInvalidate()
    return res.count ?? entries.length
  },

  async updateOpeningSnapshot(id: string, data: Partial<StockOpeningSnapshot>, opts?: StockWriteOpts): Promise<void> {
    await stockWrite("PATCH", { kind: "opening", id, data }, opts)
    await bestEffortMirror(() =>
      updateDoc(doc(db, COLLECTIONS.OPENING_SNAPSHOTS, id), { ...data, updatedAt: serverTimestamp() })
    )
    await notifyStockCacheInvalidate()
  },

  async deleteOpeningSnapshot(id: string, opts?: StockWriteOpts): Promise<void> {
    await stockWrite("DELETE", { kind: "snapshot", id }, opts)
    await bestEffortMirror(() => deleteDoc(doc(db, COLLECTIONS.OPENING_SNAPSHOTS, id)))
    await notifyStockCacheInvalidate()
  },

  // ─── PURCHASES (STOCK IN) ───────────────────────────────────────────────────
  async addPurchase(entry: Omit<StockPurchaseEntry, "id" | "createdAt" | "updatedAt">, opts?: StockWriteOpts): Promise<string> {
    const res = await stockWrite<{ ids: string[] }>("POST", { kind: "purchases", entries: [entry] }, opts)
    const id = res.ids[0]
    await bestEffortMirror(() =>
      setDoc(doc(db, COLLECTIONS.PURCHASES, id), {
        ...entry,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    )
    await notifyStockCacheInvalidate()
    return id
  },

  async addPurchasesBatch(
    entries: Array<Omit<StockPurchaseEntry, "id" | "createdAt" | "updatedAt">>,
    opts?: StockWriteOpts
  ): Promise<number> {
    if (!entries.length) return 0
    const res = await stockWrite<{ count: number; ids: string[] }>("POST", { kind: "purchases", entries }, opts)
    await mirrorBatch(COLLECTIONS.PURCHASES, entries, res.ids)
    await notifyStockCacheInvalidate()
    return res.count ?? entries.length
  },

  async updatePurchase(id: string, data: Partial<StockPurchaseEntry>, opts?: StockWriteOpts): Promise<void> {
    await stockWrite("PATCH", { kind: "purchase", id, data }, opts)
    await bestEffortMirror(() =>
      updateDoc(doc(db, COLLECTIONS.PURCHASES, id), { ...data, updatedAt: serverTimestamp() })
    )
    await notifyStockCacheInvalidate()
  },

  async deletePurchase(id: string, opts?: StockWriteOpts): Promise<void> {
    await stockWrite("DELETE", { kind: "purchase", id }, opts)
    await bestEffortMirror(() => deleteDoc(doc(db, COLLECTIONS.PURCHASES, id)))
    await notifyStockCacheInvalidate()
  },

  // ─── CONSUMPTIONS (MANUAL / EXCEL / DISPATCH) ──────────────────────────────
  async addConsumption(
    entry: Omit<StockConsumptionEntry, "id" | "createdAt" | "updatedAt">,
    opts?: StockWriteOpts
  ): Promise<string> {
    const res = await stockWrite<{ ids: string[] }>("POST", { kind: "consumptions", entries: [entry] }, opts)
    const id = res.ids[0]
    await bestEffortMirror(() =>
      setDoc(doc(db, COLLECTIONS.CONSUMPTIONS, id), {
        ...entry,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    )
    await notifyStockCacheInvalidate()
    return id
  },

  async addConsumptionsBatch(
    entries: Array<Omit<StockConsumptionEntry, "id" | "createdAt" | "updatedAt">>,
    opts?: StockWriteOpts
  ): Promise<number> {
    if (!entries.length) return 0
    const res = await stockWrite<{ count: number; ids: string[] }>("POST", { kind: "consumptions", entries }, opts)
    await mirrorBatch(COLLECTIONS.CONSUMPTIONS, entries, res.ids)
    await notifyStockCacheInvalidate()
    return res.count ?? entries.length
  },

  async updateConsumption(id: string, data: Partial<StockConsumptionEntry>, opts?: StockWriteOpts): Promise<void> {
    await stockWrite("PATCH", { kind: "consumption", id, data }, opts)
    await bestEffortMirror(() =>
      updateDoc(doc(db, COLLECTIONS.CONSUMPTIONS, id), { ...data, updatedAt: serverTimestamp() })
    )
    await notifyStockCacheInvalidate()
  },

  async deleteConsumption(id: string, opts?: StockWriteOpts): Promise<void> {
    await stockWrite("DELETE", { kind: "consumption", id }, opts)
    await bestEffortMirror(() => deleteDoc(doc(db, COLLECTIONS.CONSUMPTIONS, id)))
    await notifyStockCacheInvalidate()
  },

  // ─── RANDOM / AD-HOC ITEM ISSUES ────────────────────────────────────────────
  async addIssue(entry: Omit<StockIssueEntry, "id" | "createdAt" | "updatedAt">, opts?: StockWriteOpts): Promise<string> {
    const res = await stockWrite<{ ids: string[] }>("POST", { kind: "issues", entries: [entry] }, opts)
    const id = res.ids[0]
    await bestEffortMirror(() =>
      setDoc(doc(db, COLLECTIONS.ISSUES, id), {
        ...entry,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    )
    await notifyStockCacheInvalidate()
    return id
  },

  async addIssuesBatch(
    entries: Array<Omit<StockIssueEntry, "id" | "createdAt" | "updatedAt">>,
    opts?: StockWriteOpts
  ): Promise<number> {
    if (!entries.length) return 0
    const res = await stockWrite<{ count: number; ids: string[] }>("POST", { kind: "issues", entries }, opts)
    await mirrorBatch(COLLECTIONS.ISSUES, entries, res.ids)
    await notifyStockCacheInvalidate()
    return res.count ?? entries.length
  },

  async updateIssue(id: string, data: Partial<StockIssueEntry>, opts?: StockWriteOpts): Promise<void> {
    await stockWrite("PATCH", { kind: "issue", id, data }, opts)
    await bestEffortMirror(() =>
      updateDoc(doc(db, COLLECTIONS.ISSUES, id), { ...data, updatedAt: serverTimestamp() })
    )
    await notifyStockCacheInvalidate()
  },

  async deleteIssue(id: string, opts?: StockWriteOpts): Promise<void> {
    await stockWrite("DELETE", { kind: "issue", id }, opts)
    await bestEffortMirror(() => deleteDoc(doc(db, COLLECTIONS.ISSUES, id)))
    await notifyStockCacheInvalidate()
  },
}
