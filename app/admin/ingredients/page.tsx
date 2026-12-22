"use client"

import { useState, useEffect, useMemo, useCallback } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs"
import {
  Plus,
  Edit,
  Trash2,
  Search,
  IndianRupee,
  Save,
  Calendar,
  History,
  TrendingUp,
  Sparkles,
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  Tag,
  Layers,
  Scale,
  Check,
  AlertCircle,
  XCircle,
  RefreshCw,
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  HelpCircle,
  UploadCloud,
  CheckCheck,
  ShieldCheck,
  Filter,
  ArrowUpDown,
  FileDown,
  Info,
  Building2,
  Truck,
  Link2
} from "lucide-react"
import { IngredientsForm } from "@/components/admin/ingredients-form"
import { IngredientsThreeWayLinkup } from "@/components/admin/ingredients-three-way-linkup"
import { StockSheetNamesTab } from "@/components/admin/stock-sheet-names-tab"
import {
  ingredientsService,
  templatesService,
  brandsService,
  subBrandsService,
  typesService,
  defaultsService,
  gpService,
  subGpService,
  taxTemplatesService,
  suppliersService,
  getEffectiveIngredientPrice,
  ALL_RATE_UNITS,
  isPackContainerUnit,
  normalizePackRateToStandard,
  parsePackSizeFromText,
  type PackNetUnit,
  type Ingredient,
  type IngredientPriceRecord,
  type Template,
  type Brand,
  type SubBrand,
  type Type,
  type Default,
  type GP,
  type SubGP,
  type TaxTemplate,
  type Supplier,
} from "@/lib/firestore"
import { doc, FieldPath, getDoc, setDoc, updateDoc, writeBatch } from "firebase/firestore"
import { db } from "@/lib/firebase"
import { bestEffortMirror, legacyIamFetch } from "@/lib/legacy-iam-client"
import { NOV_2026_SHEET_ITEMS, type SheetRateItem } from "@/lib/novRatesData"
import { toast } from "@/hooks/use-toast"

export interface SheetItemMapping {
  status: "MATCHED" | "UNMATCHED" | "NO_MATCH"
  masterId?: string
  masterName?: string
  sheetItemName?: string
  matchedBy?: "auto" | "manual"
  applied?: boolean
  appliedAt?: string
  appliedRate?: number
  updatedAt?: string
}

const sanitizeMappingEntry = (entry: SheetItemMapping): SheetItemMapping => {
  const clean: SheetItemMapping = {
    status: entry.status || "UNMATCHED",
  }
  if (entry.masterId !== undefined && entry.masterId !== null && entry.masterId !== "") clean.masterId = entry.masterId
  if (entry.masterName !== undefined && entry.masterName !== null && entry.masterName !== "") clean.masterName = entry.masterName
  if (entry.sheetItemName !== undefined && entry.sheetItemName !== null && entry.sheetItemName !== "") clean.sheetItemName = entry.sheetItemName
  if (entry.matchedBy !== undefined && entry.matchedBy !== null) clean.matchedBy = entry.matchedBy
  if (entry.applied !== undefined) clean.applied = Boolean(entry.applied)
  if (entry.appliedAt !== undefined && entry.appliedAt !== null && entry.appliedAt !== "") clean.appliedAt = entry.appliedAt
  if (entry.appliedRate !== undefined && entry.appliedRate !== null && !Number.isNaN(entry.appliedRate)) clean.appliedRate = Number(entry.appliedRate)
  if (entry.updatedAt !== undefined && entry.updatedAt !== null && entry.updatedAt !== "") clean.updatedAt = entry.updatedAt
  return clean
}

const sanitizeMappingsForFirestore = (mapObj: Record<string, SheetItemMapping>): Record<string, SheetItemMapping> => {
  const out: Record<string, SheetItemMapping> = {}
  for (const [k, v] of Object.entries(mapObj || {})) {
    if (v) out[k] = sanitizeMappingEntry(v)
  }
  return out
}

// ─── Helper to normalize strings for intelligent auto-matching ──────────────
const normalizeText = (text: string) => {
  return (text || "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\b(kg|pkt|pcs|pc|gm|g|box|bag|ltr|ml|fresh|rs|in|packet)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

const findBestMatch = (
  sheetItem: SheetRateItem,
  masterList: Ingredient[],
  getSupplierFn?: (ing: Ingredient) => string
): { master: Ingredient; score: number } | null => {
  const sheetNorm = normalizeText(sheetItem.itemName)
  const sheetExact = sheetItem.itemName.trim().toLowerCase().replace(/[^a-z0-9]/g, "")
  const sheetSupp = normalizeText(sheetItem.supplier || "")

  // 1. Direct exact normalized match
  for (const m of masterList) {
    const mExact = m.name.trim().toLowerCase().replace(/[^a-z0-9]/g, "")
    if (sheetExact === mExact && sheetExact.length > 2) {
      return { master: m, score: 1.0 }
    }
  }

  // 2. Token matching
  const sheetTokens = sheetNorm.split(" ").filter((t) => t.length > 1)
  if (sheetTokens.length === 0) return null

  let bestMaster: Ingredient | null = null
  let bestScore = 0

  for (const m of masterList) {
    const mNorm = normalizeText(m.name)
    const mTokens = mNorm.split(" ").filter((t) => t.length > 1)
    if (mTokens.length === 0) continue

    let score = 0
    if (mNorm === sheetNorm) {
      score = 0.98
    } else {
      const matchingTokens = sheetTokens.filter((t) => mTokens.includes(t))
      const overlapCount = matchingTokens.length

      if (sheetTokens.length === 1 && overlapCount === 1 && sheetTokens[0].length >= 5) {
        score = 0.85
      } else if (overlapCount >= 2) {
        const precision = overlapCount / sheetTokens.length
        const recall = overlapCount / mTokens.length
        score = (2 * precision * recall) / (precision + recall)
      }
    }

    // Supplier bonus: if candidate has matching supplier in our system, boost score
    if (score >= 0.5 && getSupplierFn) {
      const sysSupp = normalizeText(getSupplierFn(m))
      if (sysSupp && sheetSupp && (sysSupp.includes(sheetSupp) || sheetSupp.includes(sysSupp))) {
        score = Math.min(1.0, score + 0.15)
      }
    }

    if (score > bestScore) {
      bestScore = score
      bestMaster = m
    }
  }

  if (bestScore >= 0.65 && bestMaster) {
    return { master: bestMaster, score: bestScore }
  }

  return null
}

export default function IngredientsPage() {
  // Navigation Tabs: "master" (Ingredients Master), "migration" (1 Nov Rate Migration), "linkup3way" (3-Way Linkup)
  const [activeTab, setActiveTab] = useState<"master" | "migration" | "linkup3way" | "stocknames">("master")

  const [ingredients, setIngredients] = useState<Ingredient[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [brands, setBrands] = useState<Brand[]>([])
  const [subBrands, setSubBrands] = useState<SubBrand[]>([])
  const [types, setTypes] = useState<Type[]>([])
  const [defaults, setDefaults] = useState<Default[]>([])
  const [gps, setGps] = useState<GP[]>([])
  const [subGps, setSubGps] = useState<SubGP[]>([])
  const [taxTemplates, setTaxTemplates] = useState<TaxTemplate[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [loading, setLoading] = useState(false)
  const [searchTerm, setSearchTerm] = useState("")
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [editingItem, setEditingItem] = useState<Ingredient | null>(null)

  // ─── ID to Name & System Supplier Resolution Helpers ────────────────────
  const getNameById = useCallback((id: string | undefined, collection: any[]): string => {
    if (!id) return "Unknown"
    const item = collection.find((item) => item.id === id)
    return item?.name || "Unknown"
  }, [])

  const getMasterSupplierName = useCallback(
    (master: Ingredient | null | undefined): string => {
      if (!master) return "—"
      const names: string[] = []
      if (master.supplier1Id) {
        const s1 = getNameById(master.supplier1Id, suppliers)
        if (s1 && s1 !== "Unknown") names.push(s1)
      }
      if (master.supplier2Id) {
        const s2 = getNameById(master.supplier2Id, suppliers)
        if (s2 && s2 !== "Unknown" && !names.includes(s2)) names.push(s2)
      }
      if (master.supplier3Id) {
        const s3 = getNameById(master.supplier3Id, suppliers)
        if (s3 && s3 !== "Unknown" && !names.includes(s3)) names.push(s3)
      }
      return names.length > 0 ? names.join(", ") : "No Supplier"
    },
    [suppliers, getNameById]
  )

  // ─── Date-Wise Price Master Modal State ─────────────────────────────────
  const [isPriceModalOpen, setIsPriceModalOpen] = useState(false)
  const [selectedIngredientForPrice, setSelectedIngredientForPrice] = useState<Ingredient | null>(null)
  const [isSavingPrice, setIsSavingPrice] = useState(false)
  const [priceFormData, setPriceFormData] = useState<{
    effectiveDate: string
    price: string | number
    unit: string
    packNetQty: string | number
    packNetUnit: PackNetUnit
    session: string
    notes: string
  }>({
    effectiveDate: new Date().toISOString().split("T")[0],
    price: "",
    unit: "Kg",
    packNetQty: "",
    packNetUnit: "Gm",
    session: "Regular",
    notes: ""
  })

  // Default Static Rate Quick-Edit Modal state
  const [isDefaultRateModalOpen, setIsDefaultRateModalOpen] = useState(false)
  const [selectedIngredientForDefaultRate, setSelectedIngredientForDefaultRate] = useState<Ingredient | null>(null)
  const [defaultRateInput, setDefaultRateInput] = useState<string | number>("")
  const [defaultUnitInput, setDefaultUnitInput] = useState<string>("Kg")
  const [defaultPackQtyInput, setDefaultPackQtyInput] = useState<string | number>("")
  const [defaultPackUnitInput, setDefaultPackUnitInput] = useState<PackNetUnit>("Gm")
  const [isSavingDefaultRate, setIsSavingDefaultRate] = useState(false)

  // Date Simulation / Verification Inspector state
  const [simTestDate, setSimTestDate] = useState<string>(new Date().toISOString().split("T")[0])

  // ─── 1 Nov Rate Sheet Migration State ─────────────────────────────────────
  const [sheetItems] = useState<SheetRateItem[]>(NOV_2026_SHEET_ITEMS)
  const [mappings, setMappings] = useState<Record<string, SheetItemMapping>>({})
  const [mappingsLoading, setMappingsLoading] = useState(true)
  const [stockNameLinks, setStockNameLinks] = useState<Array<{ key: string; name: string; masterId: string }>>([])
  const [pendingStockNames, setPendingStockNames] = useState<number | null>(null)
  const [isSavingMappings, setIsSavingMappings] = useState(false)

  // Migration Filters & Controls (Default view is Pending/Unmatched)
  const [migrationSearch, setMigrationSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState<"ALL" | "UNMATCHED" | "MATCHED" | "NO_MATCH" | "APPLIED">("UNMATCHED")
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL")
  const [supplierFilter, setSupplierFilter] = useState<string>("ALL")
  const [migrationPage, setMigrationPage] = useState(1)
  const [migrationPageSize, setMigrationPageSize] = useState(25)
  const [effectiveDateInput, setEffectiveDateInput] = useState("2026-11-01")
  const [sessionInput, setSessionInput] = useState("01 Nov 2026 Revision")

  // Manual Mapping Modal State
  const [mappingModalItem, setMappingModalItem] = useState<SheetRateItem | null>(null)
  const [modalCatalogSearch, setModalCatalogSearch] = useState("")
  const [selectedMasterForModal, setSelectedMasterForModal] = useState<Ingredient | null>(null)
  const [isModalApplying, setIsModalApplying] = useState(false)

  // Bulk Apply Progress State
  const [isApplyingBulk, setIsApplyingBulk] = useState(false)
  const [bulkProgress, setBulkProgress] = useState<{ current: number; total: number }>({ current: 0, total: 0 })

  useEffect(() => {
    loadData()
  }, [])

  const loadData = async () => {
    try {
      setLoading(true)
      const [
        ingredientsData,
        templatesData,
        brandsData,
        subBrandsData,
        typesData,
        defaultsData,
        gpsData,
        subGpsData,
        taxTemplatesData,
        suppliersData,
      ] = await Promise.all([
        ingredientsService.getAll(),
        templatesService.getAll(),
        brandsService.getAll(),
        subBrandsService.getAll(),
        typesService.getAll(),
        defaultsService.getAll(),
        gpService.getAll(),
        subGpService.getAll(),
        taxTemplatesService.getAll(),
        suppliersService.getAll(),
      ])

      setIngredients(ingredientsData)
      setTemplates(templatesData)
      setBrands(brandsData)
      setSubBrands(subBrandsData)
      setTypes(typesData)
      setDefaults(defaultsData)
      setGps(gpsData)
      setSubGps(subGpsData)
      setTaxTemplates(taxTemplatesData)
      setSuppliers(suppliersData)

      // Initialize or load mappings with supplier awareness
      await loadMappingsFromStorage(ingredientsData, suppliersData)
    } catch (error) {
      console.error("Error loading data:", error)
    } finally {
      setLoading(false)
    }
  }

  // ─── Persistence: Load & Save Mappings ──────────────────────────────────
  const loadMappingsFromStorage = async (
    currentIngredients: Ingredient[],
    currentSuppliers: Supplier[]
  ) => {
    try {
      setMappingsLoading(true)
      let firestoreLoaded: Record<string, SheetItemMapping> | null = null
      let localLoaded: Record<string, SheetItemMapping> | null = null

      // 1. Load from Cloud SQL first (with Firestore settings collection fallback)
      try {
        const sqlRes = await legacyIamFetch<{ mappings: Record<string, SheetItemMapping> }>(
          "/api/v1/erp/legacy/rate-mappings"
        )
        if (sqlRes?.mappings && Object.keys(sqlRes.mappings).length > 0) {
          firestoreLoaded = sqlRes.mappings
          // Stock Excel names (keys stock__*) live in the same table but are not rate-sheet items:
          // keep them out of the sheet list (and out of rate apply), show them read-only in the hub.
          setStockNameLinks(
            Object.entries(sqlRes.mappings)
              .filter(([key, m]) => key.startsWith("stock__") && m?.status === "MATCHED" && m.masterId)
              .map(([key, m]) => ({ key, name: String(m.sheetItemName || key.slice(7)), masterId: String(m.masterId) }))
          )
        } else {
          const settingsDoc = doc(db, "settings", "nov_2026_rate_mappings")
          const snap = await getDoc(settingsDoc)
          if (snap.exists() && snap.data()?.mappings) {
            firestoreLoaded = snap.data().mappings
          }
        }
      } catch (err) {
        try {
          const settingsDoc = doc(db, "settings", "nov_2026_rate_mappings")
          const snap = await getDoc(settingsDoc)
          if (snap.exists() && snap.data()?.mappings) {
            firestoreLoaded = snap.data().mappings
          }
        } catch (fsErr) {
          console.warn("Mappings load notice:", err, fsErr)
        }
      }

      // 2. Also load localStorage (in case recent manual mappings were cached locally)
      if (typeof window !== "undefined") {
        const saved = localStorage.getItem("nov_2026_rate_mappings")
        if (saved) {
          try {
            localLoaded = JSON.parse(saved)
          } catch (e) {
            console.error(e)
          }
        }
      }

      // 3. Build reverse index from live Ingredients' priceHistory (id === "pr_nov26_<sheetItem.id>")
      const historyMatchedBySheetId = new Map<string, { master: Ingredient; priceRecord: IngredientPriceRecord }>()
      for (const ing of currentIngredients) {
        if (Array.isArray(ing.priceHistory)) {
          for (const rec of ing.priceHistory) {
            if (typeof rec.id === "string" && rec.id.startsWith("pr_nov26_")) {
              const sheetId = rec.id.replace("pr_nov26_", "")
              historyMatchedBySheetId.set(sheetId, { master: ing, priceRecord: rec })
            }
          }
        }
      }

      const resolveSupp = (ing: Ingredient) => {
        const s = currentSuppliers.find((x) => x.id === ing.supplier1Id)
        return s?.name || ""
      }

      const ingMap = new Map(currentIngredients.map((i) => [i.id, i]))
      const initialMappings: Record<string, SheetItemMapping> = {}
      let needsFirestoreResync = false

      for (const sheetItem of NOV_2026_SHEET_ITEMS) {
        const fsM = firestoreLoaded?.[sheetItem.id]
        const locM = localLoaded?.[sheetItem.id]
        const histHit = historyMatchedBySheetId.get(sheetItem.id)

        // Pick newest record between Firestore and localStorage (respect explicit unlinks/re-links)
        let savedM: SheetItemMapping | undefined = fsM
        if (locM && !fsM) {
          savedM = locM
          needsFirestoreResync = true
        } else if (locM && fsM) {
          const fsTime = fsM.updatedAt || fsM.appliedAt || ""
          const locTime = locM.updatedAt || locM.appliedAt || ""
          const locNewer =
            locTime && fsTime
              ? locTime > fsTime
              : locTime && !fsTime
              ? true
              : !locTime &&
                !fsTime &&
                ((locM.status !== "UNMATCHED" && fsM.status === "UNMATCHED") ||
                  (Boolean(locM.applied) && !fsM.applied) ||
                  (locM.matchedBy === "manual" && fsM.matchedBy !== "manual"))
          if (locNewer) {
            savedM = locM
            needsFirestoreResync = true
          }
        }

        const savedTime = savedM?.updatedAt || savedM?.appliedAt || ""
        const histTime = histHit ? histHit.priceRecord.updatedAt || histHit.priceRecord.createdAt || "" : ""
        const explicitlyMovedOrUnlinked = Boolean(
          savedM &&
            ((savedM.status === "UNMATCHED" || savedM.status === "NO_MATCH") ||
              (histHit && savedM.masterId && savedM.masterId !== histHit.master.id)) &&
            (!histHit || !savedM.applied || (savedTime && histTime ? savedTime >= histTime : true))
        )

        if (histHit && !explicitlyMovedOrUnlinked) {
          const entry: SheetItemMapping = {
            status: "MATCHED",
            masterId: histHit.master.id,
            masterName: histHit.master.name,
            sheetItemName: sheetItem.itemName,
            matchedBy: savedM?.matchedBy || "manual",
            applied: true,
            appliedRate: Number(histHit.priceRecord.price ?? sheetItem.rate),
          }
          if (histHit.priceRecord.updatedAt || savedM?.appliedAt) {
            entry.appliedAt = savedM?.appliedAt || histHit.priceRecord.updatedAt
          }
          if (!fsM || fsM.status !== "MATCHED" || !fsM.applied || fsM.masterId !== histHit.master.id) {
            needsFirestoreResync = true
          }
          initialMappings[sheetItem.id] = sanitizeMappingEntry(entry)
        } else if (savedM) {
          const isExplicitUnmatched = savedM.status === "UNMATCHED"
          const isExplicitNoMatch = savedM.status === "NO_MATCH"
          const master =
            !isExplicitUnmatched && !isExplicitNoMatch && savedM.masterId
              ? ingMap.get(savedM.masterId)
              : null
          const isAlreadyApplied = Boolean(
            !isExplicitUnmatched &&
              !isExplicitNoMatch &&
              master?.priceHistory?.some(
                (h) => h.effectiveDate === "2026-11-01" && Math.abs(h.price - sheetItem.rate) < 0.01
              )
          )

          const resolvedStatus: "MATCHED" | "UNMATCHED" | "NO_MATCH" = isExplicitNoMatch
            ? "NO_MATCH"
            : isExplicitUnmatched
            ? "UNMATCHED"
            : master || isAlreadyApplied || savedM.applied || savedM.status === "MATCHED"
            ? "MATCHED"
            : "UNMATCHED"

          const entry: SheetItemMapping = {
            ...savedM,
            status: resolvedStatus,
            sheetItemName: sheetItem.itemName,
            applied: resolvedStatus === "MATCHED" ? isAlreadyApplied || Boolean(savedM.applied) : false,
          }
          if (resolvedStatus === "MATCHED" && master) {
            entry.masterId = master.id
            entry.masterName = master.name
          } else if (resolvedStatus !== "MATCHED") {
            delete entry.masterId
            delete entry.masterName
            delete entry.appliedAt
            delete entry.appliedRate
          }
          if (resolvedStatus === "MATCHED" && isAlreadyApplied) {
            entry.appliedRate = sheetItem.rate
          }
          initialMappings[sheetItem.id] = sanitizeMappingEntry(entry)
        } else {
          // Auto Match with supplier comparison
          const match = findBestMatch(sheetItem, currentIngredients, resolveSupp)
          if (match) {
            const isAlreadyApplied = Boolean(
              match.master.priceHistory?.some(
                (h) => h.effectiveDate === "2026-11-01" && Math.abs(h.price - sheetItem.rate) < 0.01
              )
            )
            const entry: SheetItemMapping = {
              status: "MATCHED",
              masterId: match.master.id,
              masterName: match.master.name,
              sheetItemName: sheetItem.itemName,
              matchedBy: "auto",
              applied: isAlreadyApplied,
            }
            if (isAlreadyApplied) {
              entry.appliedRate = sheetItem.rate
            }
            initialMappings[sheetItem.id] = sanitizeMappingEntry(entry)
          } else {
            initialMappings[sheetItem.id] = {
              status: "UNMATCHED",
              sheetItemName: sheetItem.itemName,
            }
          }
        }
      }

      setMappings(initialMappings)

      // Automatically heal Firestore if localStorage or priceHistory had newer/recovered entries
      if (needsFirestoreResync) {
        await saveMappingsToStorage(initialMappings, true)
      }
    } finally {
      setMappingsLoading(false)
    }
  }

  const withFirestoreTimeout = async <T,>(promise: Promise<T>, timeoutMs = 3000): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new Error("FIRESTORE_TIMEOUT")), timeoutMs)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const runFirestoreWithBoundedWait = async (
    promise: Promise<unknown>,
    label: string,
    timeoutMs = 3000
  ): Promise<"synced" | "background"> => {
    try {
      await withFirestoreTimeout(promise, timeoutMs)
      return "synced"
    } catch (err: any) {
      if (err?.message === "FIRESTORE_TIMEOUT") {
        // Let the underlying Firestore write finish in the background without trapping the modal loader
        promise.catch((bgErr: any) => {
          console.error(`Background Firestore sync failed (${label}):`, bgErr)
          toast({
            title: "Cloud Sync Warning",
            description: `${label} saved locally, but Firestore sync failed: ${bgErr?.message || "Unknown error"}`,
            variant: "destructive",
          })
        })
        return "background"
      }
      throw err
    }
  }

  const saveMappingsToStorage = async (
    mapToSave: Record<string, SheetItemMapping>,
    silent = false,
    singleChangedKey?: string
  ) => {
    setIsSavingMappings(true)
    const sanitized = sanitizeMappingsForFirestore(mapToSave)
    const nowIso = new Date().toISOString()
    try {
      if (typeof window !== "undefined") {
        localStorage.setItem("nov_2026_rate_mappings", JSON.stringify(sanitized))
      }
      await legacyIamFetch("/api/v1/erp/legacy/rate-mappings", {
        method: "PUT",
        body: JSON.stringify(
          singleChangedKey && sanitized[singleChangedKey]
            ? { singleKey: singleChangedKey, mapping: sanitized[singleChangedKey] }
            : { mappings: sanitized }
        ),
      })

      await bestEffortMirror(async () => {
        const settingsDoc = doc(db, "settings", "nov_2026_rate_mappings")
        if (singleChangedKey && sanitized[singleChangedKey]) {
          try {
            await runFirestoreWithBoundedWait(
              updateDoc(
                settingsDoc,
                new FieldPath("mappings", singleChangedKey),
                sanitized[singleChangedKey],
                "updatedAt",
                nowIso,
                "itemCount",
                Object.keys(sanitized).length
              ),
              "Mapping update"
            )
            return
          } catch (updateErr: any) {
            if (updateErr?.code !== "not-found") {
              throw updateErr
            }
          }
        }
        await runFirestoreWithBoundedWait(
          setDoc(settingsDoc, {
            mappings: sanitized,
            updatedAt: nowIso,
            itemCount: Object.keys(sanitized).length
          }),
          "Mappings save"
        )
      })
    } catch (err: any) {
      console.error("Failed to sync mappings to Firestore:", err)
      if (!silent) {
        toast({
          title: "Cloud Sync Warning",
          description: `Mapping saved locally, but Firestore sync failed: ${err?.message || "Unknown error"}`,
          variant: "destructive"
        })
      }
    } finally {
      setIsSavingMappings(false)
    }
  }

  // ─── Re-run Auto-Matcher across All Items ───────────────────────────────
  const handleRunAutoMatcher = async () => {
    const updated = { ...mappings }
    let matchedCount = 0
    const nowIso = new Date().toISOString()

    sheetItems.forEach((sheetItem) => {
      if (updated[sheetItem.id]?.matchedBy === "manual" || updated[sheetItem.id]?.applied) {
        return
      }

      const match = findBestMatch(sheetItem, ingredients, (m) => getMasterSupplierName(m))
      if (match) {
        matchedCount++
        updated[sheetItem.id] = sanitizeMappingEntry({
          ...updated[sheetItem.id],
          status: "MATCHED",
          masterId: match.master.id,
          masterName: match.master.name,
          sheetItemName: sheetItem.itemName,
          matchedBy: "auto",
          updatedAt: nowIso
        })
      }
    })

    setMappings(updated)
    await saveMappingsToStorage(updated)
    toast({
      title: "Auto-Matcher Finished",
      description: `Matched ${matchedCount} items automatically with high confidence.`,
    })
  }

  // ─── Mark Item as "No Match Found" ──────────────────────────────────────
  const handleToggleNoMatch = async (sheetItem: SheetRateItem) => {
    const current = mappings[sheetItem.id]
    const nextStatus: "UNMATCHED" | "NO_MATCH" =
      current?.status === "NO_MATCH" ? "UNMATCHED" : "NO_MATCH"

    const updated: Record<string, SheetItemMapping> = {
      ...mappings,
      [sheetItem.id]: {
        status: nextStatus,
        sheetItemName: sheetItem.itemName,
        applied: false,
        updatedAt: new Date().toISOString()
      }
    }
    setMappings(updated)
    await saveMappingsToStorage(updated, false, sheetItem.id)

    toast({
      title: nextStatus === "NO_MATCH" ? "Marked as No Match Found" : "Status Reset to Pending",
      description: `Sheet item "${sheetItem.itemName}" has been ${
        nextStatus === "NO_MATCH" ? "moved to No Match Found list" : "reset to pending match"
      }.`,
    })
  }

  // ─── Open Manual Mapping Modal ──────────────────────────────────────────
  const openManualMappingModal = (item: SheetRateItem) => {
    setMappingModalItem(item)
    const currentMapping = mappings[item.id]

    const initialQuery = item.itemName
      .replace(/[^\w\s]/g, " ")
      .split(/\s+/)
      .slice(0, 2)
      .join(" ")
    setModalCatalogSearch(initialQuery)

    if (currentMapping?.masterId) {
      const existingMaster = ingredients.find((i) => i.id === currentMapping.masterId)
      setSelectedMasterForModal(existingMaster || null)
    } else {
      setSelectedMasterForModal(null)
    }
  }

  // ─── Confirm Manual Match Only ──────────────────────────────────────────
  const handleConfirmManualMatch = async () => {
    if (!mappingModalItem || !selectedMasterForModal) return

    const updated: Record<string, SheetItemMapping> = {
      ...mappings,
      [mappingModalItem.id]: sanitizeMappingEntry({
        status: "MATCHED" as const,
        masterId: selectedMasterForModal.id,
        masterName: selectedMasterForModal.name,
        sheetItemName: mappingModalItem.itemName,
        matchedBy: "manual" as const,
        applied: Boolean(mappings[mappingModalItem.id]?.applied),
        updatedAt: new Date().toISOString()
      })
    }

    setMappings(updated)
    setMappingModalItem(null)
    setSelectedMasterForModal(null)
    await saveMappingsToStorage(updated, false, mappingModalItem.id)

    toast({
      title: "Item Mapped Successfully",
      description: `"${mappingModalItem.itemName}" moved from Pending to Matched.`,
    })
  }

  // ─── Modal Action: Apply Final (Save Rate to DB & Move to Matched) ───────
  const handleModalApplyFinal = async () => {
    if (!mappingModalItem || !selectedMasterForModal) return

    setIsModalApplying(true)
    try {
      const effectiveDateStr = effectiveDateInput || "2026-11-01"
      const sessionStr = sessionInput || "01 Nov 2026 Revision"
      const existingHistory = Array.isArray(selectedMasterForModal.priceHistory)
        ? [...selectedMasterForModal.priceHistory]
        : []

      const newRecord: IngredientPriceRecord = {
        id: `pr_nov26_${mappingModalItem.id}`,
        effectiveDate: effectiveDateStr,
        price: Number(mappingModalItem.rate),
        unit: mappingModalItem.unit || selectedMasterForModal.priceUnit || selectedMasterForModal.u1 || "Kg",
        session: sessionStr,
        notes: `01 Nov Rate Sheet (${mappingModalItem.supplier || ""}, Cat: ${mappingModalItem.category || ""})`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }

      const existingIdx = existingHistory.findIndex(
        (h) => h.effectiveDate === effectiveDateStr && (h.session || "Regular") === sessionStr
      )

      let updatedHistory: IngredientPriceRecord[]
      if (existingIdx >= 0) {
        updatedHistory = [...existingHistory]
        updatedHistory[existingIdx] = newRecord
      } else {
        updatedHistory = [...existingHistory, newRecord]
      }

      updatedHistory.sort((a, b) => (a.effectiveDate || "").localeCompare(b.effectiveDate || ""))

      const todayStr = new Date().toISOString().split("T")[0]
      const latestActive = getEffectiveIngredientPrice(
        { ...selectedMasterForModal, priceHistory: updatedHistory },
        todayStr >= effectiveDateStr ? todayStr : effectiveDateStr
      )

      // Strictly DO NOT update name! Only price fields
      const updatePayload: Partial<Ingredient> = {
        price: latestActive.price,
        rate: latestActive.price,
        cost: latestActive.price,
        priceUnit: latestActive.unit,
        priceEffectiveDate: latestActive.effectiveDate,
        priceSession: latestActive.session || sessionStr,
        priceHistory: updatedHistory,
      }

      await ingredientsService.update(selectedMasterForModal.id, updatePayload)
      await cleanupOldSheetRateFromIngredients(mappingModalItem.id, selectedMasterForModal.id)

      const updatedIng = { ...selectedMasterForModal, ...updatePayload }
      setIngredients((prev) => prev.map((ing) => (ing.id === updatedIng.id ? updatedIng : ing)))

      const nowIso = new Date().toISOString()
      const newMappings: Record<string, SheetItemMapping> = {
        ...mappings,
        [mappingModalItem.id]: sanitizeMappingEntry({
          status: "MATCHED" as const,
          masterId: selectedMasterForModal.id,
          masterName: selectedMasterForModal.name,
          sheetItemName: mappingModalItem.itemName,
          matchedBy: "manual" as const,
          applied: true,
          appliedAt: nowIso,
          appliedRate: Number(mappingModalItem.rate),
          updatedAt: nowIso
        })
      }

      setMappings(newMappings)
      setMappingModalItem(null)
      setSelectedMasterForModal(null)
      await saveMappingsToStorage(newMappings, false, mappingModalItem.id)

      toast({
        title: "1 Nov Rate Applied & Matched! 🎉",
        description: `"${mappingModalItem.itemName}" applied as 1 Nov rate (₹${mappingModalItem.rate}) to "${selectedMasterForModal.name}". Moved from Pending to Matched.`,
      })
    } catch (err: any) {
      console.error("Failed to apply final rate:", err)
      toast({
        title: "Error Applying Rate",
        description: err.message || "Failed to update master ingredient rate.",
        variant: "destructive"
      })
    } finally {
      setIsModalApplying(false)
    }
  }

  // ─── Apply Single November Rate to Firestore from Row ────────────────────
  const handleApplyRateForItem = async (item: SheetRateItem) => {
    const mapping = mappings[item.id]
    if (!mapping || !mapping.masterId) {
      toast({
        title: "Cannot Apply",
        description: "This item is not matched to a master ingredient yet.",
        variant: "destructive"
      })
      return
    }

    const masterIng = ingredients.find((ing) => ing.id === mapping.masterId)
    if (!masterIng) {
      toast({
        title: "Master Ingredient Not Found",
        description: `Ingredient ID ${mapping.masterId} was not found in the database.`,
        variant: "destructive"
      })
      return
    }

    try {
      const existingHistory = Array.isArray(masterIng.priceHistory) ? [...masterIng.priceHistory] : []
      const effectiveDateStr = effectiveDateInput || "2026-11-01"
      const sessionStr = sessionInput || "01 Nov 2026 Revision"

      const newRecord: IngredientPriceRecord = {
        id: `pr_nov26_${item.id}`,
        effectiveDate: effectiveDateStr,
        price: Number(item.rate),
        unit: item.unit || masterIng.priceUnit || masterIng.u1 || "Kg",
        session: sessionStr,
        notes: `01 Nov Rate Sheet (${item.supplier || ""}, Cat: ${item.category || ""})`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }

      const existingIdx = existingHistory.findIndex(
        (h) => h.effectiveDate === effectiveDateStr && (h.session || "Regular") === sessionStr
      )

      let updatedHistory: IngredientPriceRecord[]
      if (existingIdx >= 0) {
        updatedHistory = [...existingHistory]
        updatedHistory[existingIdx] = newRecord
      } else {
        updatedHistory = [...existingHistory, newRecord]
      }

      updatedHistory.sort((a, b) => (a.effectiveDate || "").localeCompare(b.effectiveDate || ""))

      const todayStr = new Date().toISOString().split("T")[0]
      const latestActive = getEffectiveIngredientPrice(
        { ...masterIng, priceHistory: updatedHistory },
        todayStr >= effectiveDateStr ? todayStr : effectiveDateStr
      )

      // Strictly DO NOT update name! Only price fields
      const updatePayload: Partial<Ingredient> = {
        price: latestActive.price,
        rate: latestActive.price,
        cost: latestActive.price,
        priceUnit: latestActive.unit,
        priceEffectiveDate: latestActive.effectiveDate,
        priceSession: latestActive.session || sessionStr,
        priceHistory: updatedHistory,
      }

      await ingredientsService.update(masterIng.id, updatePayload)

      const updatedIng = { ...masterIng, ...updatePayload }
      setIngredients((prev) => prev.map((ing) => (ing.id === updatedIng.id ? updatedIng : ing)))

      const nowIso = new Date().toISOString()
      const newMappings: Record<string, SheetItemMapping> = {
        ...mappings,
        [item.id]: sanitizeMappingEntry({
          status: "MATCHED",
          masterId: masterIng.id,
          masterName: masterIng.name,
          sheetItemName: item.itemName,
          matchedBy: mapping.matchedBy || "manual",
          applied: true,
          appliedAt: nowIso,
          appliedRate: Number(item.rate),
          updatedAt: nowIso
        })
      }
      setMappings(newMappings)
      await saveMappingsToStorage(newMappings)

      toast({
        title: "1 Nov Rate Applied! ✨",
        description: `Updated rate ₹${item.rate}/${item.unit} for "${masterIng.name}". Moved from Pending to Matched.`,
      })
    } catch (err: any) {
      console.error("Failed to apply rate:", err)
      toast({
        title: "Error Applying Rate",
        description: err.message || "Failed to update ingredient rate.",
        variant: "destructive"
      })
    }
  }

  // ─── Bulk Apply All Matched Rates to Firestore ──────────────────────────
  const handleApplyAllMatchedRates = async () => {
    const readyItems = sheetItems.filter((item) => {
      const m = mappings[item.id]
      return m && (m.status === "MATCHED" || !!m.masterId) && m.masterId
    })

    if (readyItems.length === 0) {
      toast({
        title: "No Matched Items",
        description: "There are no matched items ready to apply.",
        variant: "destructive"
      })
      return
    }

    const confirmMsg = `Apply 1 Nov 2026 rates for ${readyItems.length} matched ingredients?\n\n• Effective Date: ${effectiveDateInput || "2026-11-01"}\n• Main admin ingredient names will NOT be modified.\n• Date-wise price history will be permanently updated.`
    if (!confirm(confirmMsg)) return

    setIsApplyingBulk(true)
    setBulkProgress({ current: 0, total: readyItems.length })

    try {
      const effectiveDateStr = effectiveDateInput || "2026-11-01"
      const sessionStr = sessionInput || "01 Nov 2026 Revision"
      const updatedIngredientsMap = new Map(ingredients.map((ing) => [ing.id, { ...ing }]))
      const newMappings = { ...mappings }

      const BATCH_SIZE = 40
      for (let i = 0; i < readyItems.length; i += BATCH_SIZE) {
        const chunk = readyItems.slice(i, i + BATCH_SIZE)
        const sqlUpdates: Array<{ id: string; data: Record<string, any> }> = []
        const batch = writeBatch(db)

        for (const item of chunk) {
          const mapping = newMappings[item.id]
          if (!mapping || !mapping.masterId) continue

          const masterIng = updatedIngredientsMap.get(mapping.masterId)
          if (!masterIng) continue

          const existingHistory = Array.isArray(masterIng.priceHistory) ? [...masterIng.priceHistory] : []
          const newRecord: IngredientPriceRecord = {
            id: `pr_nov26_${item.id}`,
            effectiveDate: effectiveDateStr,
            price: Number(item.rate),
            unit: item.unit || masterIng.priceUnit || masterIng.u1 || "Kg",
            session: sessionStr,
            notes: `01 Nov Rate Sheet (${item.supplier || ""}, Cat: ${item.category || ""})`,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          }

          const existingIdx = existingHistory.findIndex(
            (h) => h.effectiveDate === effectiveDateStr && (h.session || "Regular") === sessionStr
          )

          let updatedHistory: IngredientPriceRecord[]
          if (existingIdx >= 0) {
            updatedHistory = [...existingHistory]
            updatedHistory[existingIdx] = newRecord
          } else {
            updatedHistory = [...existingHistory, newRecord]
          }

          updatedHistory.sort((a, b) => (a.effectiveDate || "").localeCompare(b.effectiveDate || ""))

          const todayStr = new Date().toISOString().split("T")[0]
          const latestActive = getEffectiveIngredientPrice(
            { ...masterIng, priceHistory: updatedHistory },
            todayStr >= effectiveDateStr ? todayStr : effectiveDateStr
          )

          const updatePayload: Record<string, any> = {
            price: latestActive.price,
            rate: latestActive.price,
            cost: latestActive.price,
            priceUnit: latestActive.unit,
            priceEffectiveDate: latestActive.effectiveDate,
            priceSession: latestActive.session || sessionStr,
            priceHistory: updatedHistory,
            updatedAt: new Date().toISOString()
          }

          sqlUpdates.push({ id: masterIng.id, data: updatePayload })
          const docRef = doc(db, "ingredients", masterIng.id)
          batch.update(docRef, updatePayload)

          updatedIngredientsMap.set(masterIng.id, {
            ...masterIng,
            ...updatePayload
          })

          const nowIso = new Date().toISOString()
          newMappings[item.id] = sanitizeMappingEntry({
            ...mapping,
            status: "MATCHED",
            sheetItemName: item.itemName,
            applied: true,
            appliedAt: nowIso,
            appliedRate: Number(item.rate),
            updatedAt: nowIso
          })
        }

        if (sqlUpdates.length > 0) {
          await legacyIamFetch("/api/v1/erp/legacy/ingredients", {
            method: "PATCH",
            body: JSON.stringify({ updates: sqlUpdates }),
          })
        }
        await bestEffortMirror(() => batch.commit())
        setBulkProgress({
          current: Math.min(i + BATCH_SIZE, readyItems.length),
          total: readyItems.length
        })
      }

      setIngredients(Array.from(updatedIngredientsMap.values()))
      setMappings(newMappings)
      await saveMappingsToStorage(newMappings)

      toast({
        title: "Batch Migration Complete! 🎉",
        description: `Successfully applied 1 Nov rates to ${readyItems.length} master ingredients. Moved from Pending to Matched.`,
      })
    } catch (err: any) {
      console.error("Batch apply failed:", err)
      toast({
        title: "Batch Migration Error",
        description: err.message || "Failed to complete batch migration.",
        variant: "destructive"
      })
    } finally {
      setIsApplyingBulk(false)
    }
  }

  // ─── Cleanup stale pr_nov26_<sheetItemId> records on previous master ─────
  const cleanupOldSheetRateFromIngredients = async (sheetItemId: string, keepMasterId?: string) => {
    const targetRecId = `pr_nov26_${sheetItemId}`
    const staleOwners = ingredients.filter(
      (ing) =>
        ing.id !== keepMasterId &&
        Array.isArray(ing.priceHistory) &&
        ing.priceHistory.some((rec) => rec.id === targetRecId)
    )
    if (staleOwners.length === 0) return

    const todayStr = new Date().toISOString().split("T")[0]
    const updatedMap = new Map<string, Ingredient>()

    for (const oldIng of staleOwners) {
      const filteredHistory = (oldIng.priceHistory || []).filter((rec) => rec.id !== targetRecId)
      let updatePayload: Partial<Ingredient>
      if (filteredHistory.length > 0) {
        const latestActive = getEffectiveIngredientPrice(
          { ...oldIng, priceHistory: filteredHistory },
          todayStr
        )
        updatePayload = {
          price: latestActive.price,
          rate: latestActive.price,
          cost: latestActive.price,
          priceUnit: latestActive.unit,
          priceEffectiveDate: latestActive.effectiveDate,
          priceSession: latestActive.session || "",
          priceHistory: filteredHistory,
        }
      } else {
        updatePayload = {
          priceHistory: [],
          priceEffectiveDate: "",
          priceSession: "",
        }
      }
      try {
        await runFirestoreWithBoundedWait(
          ingredientsService.update(oldIng.id, updatePayload),
          `Previous link cleanup (${oldIng.name})`
        )
        updatedMap.set(oldIng.id, { ...oldIng, ...updatePayload })
      } catch (cleanupErr) {
        console.warn("Skipping stale cleanup on ingredient:", oldIng.id, cleanupErr)
      }
    }

    if (updatedMap.size > 0) {
      setIngredients((prev) => prev.map((ing) => updatedMap.get(ing.id) || ing))
    }
  }

  // ─── Reusable Store Rate -> Master Linker (for 3-Way Tab) ───────────────
  const handleLinkStoreItemToMaster = async (
    sheetItem: SheetRateItem,
    master: Ingredient,
    applyRateNow: boolean
  ) => {
    const nowIso = new Date().toISOString()
    await cleanupOldSheetRateFromIngredients(sheetItem.id, master.id)

    if (applyRateNow) {
      const effectiveDateStr = effectiveDateInput || "2026-11-01"
      const sessionStr = sessionInput || "01 Nov 2026 Revision"
      const existingHistory = Array.isArray(master.priceHistory) ? [...master.priceHistory] : []

      const newRecord: IngredientPriceRecord = {
        id: `pr_nov26_${sheetItem.id}`,
        effectiveDate: effectiveDateStr,
        price: Number(sheetItem.rate),
        unit: sheetItem.unit || master.priceUnit || master.u1 || "Kg",
        session: sessionStr,
        notes: `01 Nov Rate Sheet (${sheetItem.supplier || ""}, Cat: ${sheetItem.category || ""})`,
        createdAt: nowIso,
        updatedAt: nowIso
      }

      const existingIdx = existingHistory.findIndex(
        (h) => h.effectiveDate === effectiveDateStr && (h.session || "Regular") === sessionStr
      )
      const updatedHistory = [...existingHistory]
      if (existingIdx >= 0) updatedHistory[existingIdx] = newRecord
      else updatedHistory.push(newRecord)
      updatedHistory.sort((a, b) => (a.effectiveDate || "").localeCompare(b.effectiveDate || ""))

      const todayStr = new Date().toISOString().split("T")[0]
      const latestActive = getEffectiveIngredientPrice(
        { ...master, priceHistory: updatedHistory },
        todayStr >= effectiveDateStr ? todayStr : effectiveDateStr
      )

      const updatePayload: Partial<Ingredient> = {
        price: latestActive.price,
        rate: latestActive.price,
        cost: latestActive.price,
        priceUnit: latestActive.unit,
        priceEffectiveDate: latestActive.effectiveDate,
        priceSession: latestActive.session || sessionStr,
        priceHistory: updatedHistory,
      }

      await runFirestoreWithBoundedWait(
        ingredientsService.update(master.id, updatePayload),
        `Rate update (${master.name})`
      )
      const updatedIng = { ...master, ...updatePayload }
      setIngredients((prev) => prev.map((ing) => (ing.id === updatedIng.id ? updatedIng : ing)))
    }

    const prevMapping = mappings[sheetItem.id]
    const isSameMaster = prevMapping?.masterId === master.id
    const newMappings: Record<string, SheetItemMapping> = {
      ...mappings,
      [sheetItem.id]: sanitizeMappingEntry({
        status: "MATCHED",
        masterId: master.id,
        masterName: master.name,
        sheetItemName: sheetItem.itemName,
        matchedBy: "manual",
        applied: applyRateNow || (isSameMaster && Boolean(prevMapping?.applied)),
        appliedAt: applyRateNow ? nowIso : isSameMaster ? prevMapping?.appliedAt : undefined,
        appliedRate: applyRateNow ? Number(sheetItem.rate) : isSameMaster ? prevMapping?.appliedRate : undefined,
        updatedAt: nowIso
      })
    }
    await saveMappingsToStorage(newMappings, false, sheetItem.id)
    setMappings(newMappings)

    toast({
      title: applyRateNow ? "Store Rate Applied & Linked!" : "Store Item Linked!",
      description: `"${sheetItem.itemName}" linked to "${master.name}".`,
    })
  }

  const handleUnlinkStoreItemFromMaster = async (sheetItem: SheetRateItem) => {
    const nowIso = new Date().toISOString()
    await cleanupOldSheetRateFromIngredients(sheetItem.id)
    const newMappings: Record<string, SheetItemMapping> = {
      ...mappings,
      [sheetItem.id]: sanitizeMappingEntry({
        status: "UNMATCHED",
        sheetItemName: sheetItem.itemName,
        applied: false,
        updatedAt: nowIso,
      }),
    }
    await saveMappingsToStorage(newMappings, false, sheetItem.id)
    setMappings(newMappings)
    toast({
      title: "Store Item Unlinked",
      description: `"${sheetItem.itemName}" moved back to Unmatched.`,
    })
  }

  // ─── Filter & Categorization Helpers ─────────────────────────────────────
  const categoriesList = useMemo(() => {
    const set = new Set<string>()
    sheetItems.forEach((item) => {
      if (item.category) set.add(item.category)
    })
    return Array.from(set).sort()
  }, [sheetItems])

  const suppliersList = useMemo(() => {
    const set = new Set<string>()
    sheetItems.forEach((item) => {
      if (item.supplier) set.add(item.supplier)
    })
    return Array.from(set).sort()
  }, [sheetItems])

  // Summary Metrics Counts
  const metrics = useMemo(() => {
    let matched = 0
    let unmatched = 0
    let noMatch = 0
    let applied = 0

    sheetItems.forEach((item) => {
      const m = mappings[item.id]
      const isApplied = m?.applied || false
      const status = m?.status || "UNMATCHED"

      if (status === "NO_MATCH") {
        noMatch++
      } else if (status === "MATCHED" || isApplied || !!m?.masterId) {
        matched++
      } else {
        unmatched++
      }

      if (isApplied) {
        applied++
      }
    })

    return {
      total: sheetItems.length,
      matched,
      unmatched,
      noMatch,
      applied
    }
  }, [sheetItems, mappings])

  // Filtered Sheet Items for Table Display
  const filteredMigrationItems = useMemo(() => {
    return sheetItems.filter((item) => {
      const mapping = mappings[item.id]
      const status = mapping?.status || "UNMATCHED"
      const isApplied = mapping?.applied || false
      const hasMaster = !!mapping?.masterId

      // Strict Filter logic:
      // If UNMATCHED (Pending): do NOT show matched, applied, or no-match items!
      if (statusFilter === "UNMATCHED") {
        if (status === "MATCHED" || isApplied || hasMaster || status === "NO_MATCH") {
          return false
        }
      } else if (statusFilter === "MATCHED") {
        if (status !== "MATCHED" && !isApplied && !hasMaster) {
          return false
        }
      } else if (statusFilter === "NO_MATCH") {
        if (status !== "NO_MATCH") return false
      } else if (statusFilter === "APPLIED") {
        if (!isApplied) return false
      }

      // Category Filter
      if (categoryFilter !== "ALL" && item.category !== categoryFilter) return false

      // Supplier Filter
      if (supplierFilter !== "ALL" && item.supplier !== supplierFilter) return false

      // Search Query
      if (migrationSearch.trim()) {
        const q = migrationSearch.toLowerCase().trim()
        const matchName = item.itemName.toLowerCase().includes(q)
        const matchCat = (item.category || "").toLowerCase().includes(q)
        const matchSupp = (item.supplier || "").toLowerCase().includes(q)
        const matchSno = item.sNo ? String(item.sNo).includes(q) : false
        const matchMaster = (mapping?.masterName || "").toLowerCase().includes(q)
        const masterIng = mapping?.masterId ? ingredients.find((i) => i.id === mapping.masterId) : null
        const matchMasterSupplier = masterIng ? getMasterSupplierName(masterIng).toLowerCase().includes(q) : false

        if (!matchName && !matchCat && !matchSupp && !matchSno && !matchMaster && !matchMasterSupplier) {
          return false
        }
      }

      return true
    })
  }, [sheetItems, mappings, statusFilter, categoryFilter, supplierFilter, migrationSearch, ingredients, getMasterSupplierName])

  // Pagination for Migration View
  const migrationTotalPages = Math.ceil(filteredMigrationItems.length / migrationPageSize) || 1
  const paginatedMigrationItems = useMemo(() => {
    const start = (migrationPage - 1) * migrationPageSize
    return filteredMigrationItems.slice(start, start + migrationPageSize)
  }, [filteredMigrationItems, migrationPage, migrationPageSize])

  useEffect(() => {
    setMigrationPage(1)
  }, [migrationSearch, statusFilter, categoryFilter, supplierFilter, migrationPageSize])

  // Filtered Master Catalog for Manual Modal Picker (searches Name, HSN, Packing, AND System Supplier)
  const modalFilteredMasterIngredients = useMemo(() => {
    if (!modalCatalogSearch.trim()) {
      if (mappingModalItem?.supplier) {
        const sheetSuppNorm = mappingModalItem.supplier.toLowerCase().trim()
        const supplierMatches = ingredients.filter((ing) => {
          const s = getMasterSupplierName(ing).toLowerCase()
          return s && s !== "no supplier" && (s.includes(sheetSuppNorm) || sheetSuppNorm.includes(s))
        })
        if (supplierMatches.length > 0) {
          return supplierMatches.slice(0, 50)
        }
      }
      return ingredients.slice(0, 30)
    }

    const q = modalCatalogSearch.toLowerCase().trim()
    return ingredients
      .filter((ing) => {
        const nameMatch = ing.name.toLowerCase().includes(q)
        const hsnMatch = (ing.hsn || "").toLowerCase().includes(q)
        const packingMatch = (ing.packing || "").toLowerCase().includes(q)
        const supplierMatch = getMasterSupplierName(ing).toLowerCase().includes(q)
        return nameMatch || hsnMatch || packingMatch || supplierMatch
      })
      .slice(0, 60)
  }, [ingredients, modalCatalogSearch, mappingModalItem, getMasterSupplierName])

  // ─── Existing Master CRUD Operations ─────────────────────────────────────
  const handleAdd = async (data: Omit<Ingredient, "id">) => {
    setLoading(true)
    try {
      await ingredientsService.add(data)
      await loadData()
      setIsFormOpen(false)
    } finally {
      setLoading(false)
    }
  }

  const handleEdit = async (data: Omit<Ingredient, "id">) => {
    if (!editingItem) return
    setLoading(true)
    try {
      await ingredientsService.update(editingItem.id, data)
      await loadData()
      setIsFormOpen(false)
      setEditingItem(null)
    } finally {
      setLoading(false)
    }
  }

  const handleDelete = async (id: string) => {
    if (confirm("Are you sure you want to delete this ingredient?")) {
      setLoading(true)
      try {
        await ingredientsService.delete(id)
        await loadData()
      } finally {
        setLoading(false)
      }
    }
  }

  const openAddForm = () => {
    setEditingItem(null)
    setIsFormOpen(true)
  }

  const openEditForm = (item: Ingredient) => {
    setEditingItem(item)
    setIsFormOpen(true)
  }

  // ─── Default Static Rate Quick-Edit ──────────────────────────────────────
  const openDefaultRateEdit = (ingredient: Ingredient) => {
    setSelectedIngredientForDefaultRate(ingredient)
    const eff = getEffectiveIngredientPrice(ingredient)
    const detected = parsePackSizeFromText(ingredient.packing) || parsePackSizeFromText(ingredient.name)
    setDefaultRateInput(eff.defaultPrice > 0 ? eff.defaultPrice : "")
    setDefaultUnitInput(ingredient.priceUnit || ingredient.u1 || "Kg")
    setDefaultPackQtyInput(ingredient.packNetQty ?? detected?.qty ?? "")
    setDefaultPackUnitInput(ingredient.packNetUnit || detected?.unit || "Gm")
    setIsDefaultRateModalOpen(true)
  }

  const handleSaveDefaultRate = async () => {
    if (!selectedIngredientForDefaultRate) return
    const numRate = parseFloat(String(defaultRateInput))
    if (isNaN(numRate) || numRate < 0) {
      alert("Please enter a valid numeric default rate (e.g. 40.00).")
      return
    }

    setIsSavingDefaultRate(true)
    try {
      const unitToSave = defaultUnitInput || selectedIngredientForDefaultRate.u1 || "Kg"
      const parsedPackQty = Number(defaultPackQtyInput)
      const updatePayload: Partial<Ingredient> = {
        price: numRate,
        rate: numRate,
        cost: numRate,
        priceUnit: unitToSave,
        u1: unitToSave,
        ...(Number.isFinite(parsedPackQty) && parsedPackQty > 0
          ? { packNetQty: parsedPackQty, packNetUnit: defaultPackUnitInput }
          : {}),
      }

      await ingredientsService.update(selectedIngredientForDefaultRate.id, updatePayload)

      const updatedIng = { ...selectedIngredientForDefaultRate, ...updatePayload }
      setIngredients((prev) => prev.map((ing) => (ing.id === updatedIng.id ? updatedIng : ing)))
      if (selectedIngredientForPrice?.id === updatedIng.id) {
        setSelectedIngredientForPrice(updatedIng)
      }
      setIsDefaultRateModalOpen(false)
    } catch (err) {
      console.error("Failed to update default rate:", err)
      alert("Error updating default rate.")
    } finally {
      setIsSavingDefaultRate(false)
    }
  }

  // ─── Date-Wise Price Master Modal Operations ─────────────────────────────
  const openPriceModal = (ingredient: Ingredient) => {
    setSelectedIngredientForPrice(ingredient)
    const eff = getEffectiveIngredientPrice(ingredient)
    const detected = parsePackSizeFromText(ingredient.packing) || parsePackSizeFromText(ingredient.name)
    setPriceFormData({
      effectiveDate: new Date().toISOString().split("T")[0],
      price: eff.price > 0 ? eff.price : "",
      unit: eff.unit || ingredient.priceUnit || ingredient.u1 || "Kg",
      packNetQty: eff.packNetQty ?? ingredient.packNetQty ?? detected?.qty ?? "",
      packNetUnit: eff.packNetUnit || ingredient.packNetUnit || detected?.unit || "Gm",
      session: "Regular",
      notes: ""
    })
    setSimTestDate(new Date().toISOString().split("T")[0])
    setIsPriceModalOpen(true)
  }

  const handleSavePriceRevision = async () => {
    if (!selectedIngredientForPrice) return
    const numericPrice = parseFloat(String(priceFormData.price))
    if (isNaN(numericPrice) || numericPrice < 0) {
      alert("Please enter a valid numeric price (e.g. 20, 40).")
      return
    }
    if (!priceFormData.effectiveDate) {
      alert("Please specify the effective date.")
      return
    }

    setIsSavingPrice(true)
    try {
      const unitToSave = priceFormData.unit || selectedIngredientForPrice.u1 || "Kg"
      const parsedPackQty = Number(priceFormData.packNetQty)
      const hasPack = isPackContainerUnit(unitToSave) && Number.isFinite(parsedPackQty) && parsedPackQty > 0

      const newRecord: IngredientPriceRecord = {
        id: `pr_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        effectiveDate: priceFormData.effectiveDate,
        price: numericPrice,
        unit: unitToSave,
        ...(hasPack ? { packNetQty: parsedPackQty, packNetUnit: priceFormData.packNetUnit } : {}),
        session: priceFormData.session?.trim() || "Regular",
        notes: priceFormData.notes?.trim() || "",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }

      const existingHistory = Array.isArray(selectedIngredientForPrice.priceHistory)
        ? [...selectedIngredientForPrice.priceHistory]
        : []

      const existingIdx = existingHistory.findIndex(
        (h) =>
          h.effectiveDate === newRecord.effectiveDate &&
          (h.session || "Regular") === (newRecord.session || "Regular")
      )

      let updatedHistory: IngredientPriceRecord[]
      if (existingIdx >= 0) {
        updatedHistory = [...existingHistory]
        updatedHistory[existingIdx] = newRecord
      } else {
        updatedHistory = [...existingHistory, newRecord]
      }

      updatedHistory.sort((a, b) => (a.effectiveDate || "").localeCompare(b.effectiveDate || ""))

      const todayStr = new Date().toISOString().split("T")[0]
      const latestActive = getEffectiveIngredientPrice(
        {
          ...selectedIngredientForPrice,
          ...(hasPack ? { packNetQty: parsedPackQty, packNetUnit: priceFormData.packNetUnit } : {}),
          priceHistory: updatedHistory
        },
        todayStr
      )

      const updatePayload: Partial<Ingredient> = {
        price: latestActive.price,
        rate: latestActive.price,
        cost: latestActive.price,
        priceUnit: latestActive.unit,
        priceEffectiveDate: latestActive.effectiveDate,
        priceSession: latestActive.session || "Regular",
        priceHistory: updatedHistory,
        ...(latestActive.packNetQty && latestActive.packNetUnit
          ? { packNetQty: latestActive.packNetQty, packNetUnit: latestActive.packNetUnit }
          : {}),
      }

      await ingredientsService.update(selectedIngredientForPrice.id, updatePayload)

      const updatedIng = { ...selectedIngredientForPrice, ...updatePayload }
      setSelectedIngredientForPrice(updatedIng)
      setIngredients((prev) => prev.map((ing) => (ing.id === updatedIng.id ? updatedIng : ing)))

      setPriceFormData((prev) => ({
        ...prev,
        price: "",
        notes: "",
        session: "Regular"
      }))
    } catch (err) {
      console.error("Failed to save price revision:", err)
      alert("Error saving date-wise price record.")
    } finally {
      setIsSavingPrice(false)
    }
  }

  const handleDeletePriceRevision = async (recordToDelete: IngredientPriceRecord) => {
    if (!selectedIngredientForPrice) return
    if (
      !confirm(
        `Delete rate revision for ${recordToDelete.effectiveDate} (₹${recordToDelete.price}/${recordToDelete.unit})?`
      )
    )
      return

    setIsSavingPrice(true)
    try {
      const existingHistory = Array.isArray(selectedIngredientForPrice.priceHistory)
        ? [...selectedIngredientForPrice.priceHistory]
        : []

      const updatedHistory = existingHistory.filter(
        (h) =>
          !(
            h.effectiveDate === recordToDelete.effectiveDate &&
            h.price === recordToDelete.price &&
            (h.session || "Regular") === (recordToDelete.session || "Regular")
          )
      )

      const todayStr = new Date().toISOString().split("T")[0]
      const latestActive = getEffectiveIngredientPrice(
        { ...selectedIngredientForPrice, priceHistory: updatedHistory },
        todayStr
      )

      const updatePayload: Partial<Ingredient> = {
        price: latestActive.price,
        rate: latestActive.price,
        cost: latestActive.price,
        priceUnit: latestActive.unit,
        priceEffectiveDate: latestActive.effectiveDate,
        priceSession: latestActive.session || "Regular",
        priceHistory: updatedHistory
      }

      await ingredientsService.update(selectedIngredientForPrice.id, updatePayload)

      const updatedIng = { ...selectedIngredientForPrice, ...updatePayload }
      setSelectedIngredientForPrice(updatedIng)
      setIngredients((prev) => prev.map((ing) => (ing.id === updatedIng.id ? updatedIng : ing)))
    } catch (err) {
      console.error("Failed to delete price revision:", err)
      alert("Error removing price record.")
    } finally {
      setIsSavingPrice(false)
    }
  }

  const filteredIngredients = ingredients.filter((ingredient) =>
    Object.values(ingredient).some((value) =>
      String(value).toLowerCase().includes(searchTerm.toLowerCase())
    )
  )

  const simulatedPriceResult = useMemo(() => {
    if (!selectedIngredientForPrice) return null
    return getEffectiveIngredientPrice(selectedIngredientForPrice, simTestDate)
  }, [selectedIngredientForPrice, simTestDate])

  return (
    <div className="space-y-6">
      {/* ─── Top Level Tab Navigation ────────────────────────────────────────── */}
      <Tabs
        value={activeTab}
        onValueChange={(val) => setActiveTab(val as "master" | "migration" | "linkup3way" | "stocknames")}
        className="space-y-6"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b pb-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 flex items-center gap-2.5">
              <span>Ingredients & Pricing Engine</span>
              <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 font-bold">
                Live
              </Badge>
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Manage core master ingredients, historical day-wise pricing, and synchronize monthly vendor rate sheets.
            </p>
          </div>

          <TabsList className="grid w-full sm:w-auto grid-cols-2 sm:grid-cols-4 h-auto sm:h-11 p-1 bg-slate-100 rounded-lg">
            <TabsTrigger
              value="master"
              className="text-xs sm:text-sm font-semibold flex items-center gap-2 data-[state=active]:bg-white data-[state=active]:text-slate-900 shadow-2xs"
            >
              <Layers className="h-4 w-4" />
              <span>Ingredients Master</span>
              <Badge variant="secondary" className="text-[11px] px-2 py-0.5 ml-1">
                {ingredients.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger
              value="migration"
              className="text-xs sm:text-sm font-semibold flex items-center gap-2 data-[state=active]:bg-white data-[state=active]:text-emerald-800 shadow-2xs"
            >
              <Sparkles className="h-4 w-4 text-emerald-600" />
              <span>1 Nov Rate Migration</span>
              {metrics.unmatched > 0 ? (
                <Badge className="bg-amber-500 hover:bg-amber-600 text-white text-[11px] px-2 py-0.5 ml-1">
                  {metrics.unmatched} Pending
                </Badge>
              ) : (
                <Badge className="bg-emerald-600 text-white text-[11px] px-2 py-0.5 ml-1">
                  All Matched ({metrics.matched})
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="linkup3way"
              className="text-xs sm:text-sm font-semibold flex items-center gap-2 data-[state=active]:bg-white data-[state=active]:text-indigo-800 shadow-2xs"
            >
              <Link2 className="h-4 w-4 text-indigo-600" />
              <span>3-Way Data Linkup</span>
            </TabsTrigger>
            <TabsTrigger
              value="stocknames"
              className="text-xs sm:text-sm font-semibold flex items-center gap-2 data-[state=active]:bg-white data-[state=active]:text-indigo-800 shadow-2xs"
            >
              <Link2 className="h-4 w-4 text-amber-600" />
              <span>Stock Sheet Names</span>
              {pendingStockNames ? (
                <Badge className="bg-amber-500 hover:bg-amber-600 text-white text-[11px] px-2 py-0.5 ml-1">{pendingStockNames} to link</Badge>
              ) : null}
            </TabsTrigger>
          </TabsList>
        </div>

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 1: INGREDIENTS MASTER DIRECTORY
        ═══════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="master" className="space-y-6 mt-0">
          <Card>
            <CardHeader>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <span>Master Ingredients Catalog</span>
                    <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">
                      Date-Wise Engine Active
                    </Badge>
                  </CardTitle>
                  <CardDescription>
                    All items retain protected names. Each ingredient tracks its default static rate plus full historical day revisions.
                  </CardDescription>
                </div>
                <Button onClick={openAddForm} className="bg-slate-900 hover:bg-slate-800 text-white">
                  <Plus className="mr-2 h-4 w-4" />
                  Add Ingredient
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="flex items-center space-x-2 mb-4">
                <Search className="h-4 w-4 text-gray-400" />
                <Input
                  placeholder="Search master ingredients by name, HSN, brand, type, supplier..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="max-w-sm"
                />
              </div>

              <div className="rounded-md border overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-slate-50/70">
                      <TableHead>HSN</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead className="min-w-[200px]">Rate / Price (₹)</TableHead>
                      <TableHead>Template</TableHead>
                      <TableHead>Brand</TableHead>
                      <TableHead>Sub Brand</TableHead>
                      <TableHead>GP</TableHead>
                      <TableHead>Sub GP</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Default</TableHead>
                      <TableHead>Packing</TableHead>
                      <TableHead>Default Supplier</TableHead>
                      <TableHead>Frequency</TableHead>
                      <TableHead className="w-[120px]">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredIngredients.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={14} className="text-center py-8 text-muted-foreground">
                          {loading ? "Loading ingredients..." : "No ingredients found."}
                        </TableCell>
                      </TableRow>
                    ) : (
                      filteredIngredients.map((ingredient) => {
                        const historyCount = Array.isArray(ingredient.priceHistory)
                          ? ingredient.priceHistory.length
                          : 0

                        return (
                          <TableRow key={ingredient.id} className="hover:bg-slate-50/50">
                            <TableCell className="font-mono text-xs">{ingredient.hsn || "—"}</TableCell>
                            <TableCell className="font-medium text-foreground">
                              <div>
                                <span>{ingredient.name}</span>
                                {ingredient.variantName && (
                                  <span className="block text-xs text-muted-foreground">{ingredient.variantName}</span>
                                )}
                              </div>
                            </TableCell>

                            {/* Rate Display Column */}
                            <TableCell className="min-w-[200px]">
                              {(() => {
                                const eff = getEffectiveIngredientPrice(ingredient)
                                const defaultPrice = eff.defaultPrice || 0
                                const activePrice = eff.price || defaultPrice || 0
                                const unit =
                                  eff.unit || ingredient.priceUnit || ingredient.rateUnit || ingredient.u1 || "Kg"
                                const hasDynamic = eff.hasDynamicDateRate && historyCount > 0

                                return (
                                  <div className="space-y-1.5 py-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <button
                                        type="button"
                                        onClick={() => openDefaultRateEdit(ingredient)}
                                        className="group inline-flex items-center gap-1.5 bg-emerald-50 hover:bg-emerald-100 border-2 border-emerald-300 hover:border-emerald-500 rounded-md px-2.5 py-1 transition-all cursor-pointer shadow-2xs"
                                        title="Click to edit default rate"
                                      >
                                        <span className="text-base font-black text-emerald-800">
                                          ₹{activePrice.toFixed(2)}
                                        </span>
                                        <span className="text-xs font-bold text-emerald-950">
                                          / {unit}
                                        </span>
                                        <Edit className="h-3 w-3 text-emerald-600 group-hover:text-emerald-800 ml-0.5" />
                                      </button>

                                      {hasDynamic ? (
                                        <Badge className="text-[10px] px-1.5 py-0.5 bg-blue-600 hover:bg-blue-700 text-white font-bold">
                                          Dynamic Active
                                        </Badge>
                                      ) : (
                                        <Badge
                                          variant="outline"
                                          className="text-[10px] px-1.5 py-0.5 bg-slate-100 text-slate-700 border-slate-300 font-semibold"
                                        >
                                          Default Rate
                                        </Badge>
                                      )}
                                    </div>

                                    <div className="text-[11px] text-slate-600 space-y-0.5">
                                      {hasDynamic ? (
                                        <>
                                          <div className="flex items-center gap-1">
                                            <span className="text-muted-foreground">Default Rate:</span>
                                            <button
                                              type="button"
                                              onClick={() => openDefaultRateEdit(ingredient)}
                                              className="font-bold text-slate-800 hover:text-emerald-700 underline cursor-pointer"
                                            >
                                              ₹{defaultPrice.toFixed(2)}
                                            </button>
                                          </div>
                                          <div className="flex items-center gap-1 text-blue-700 font-medium">
                                            <span>Date-Wise Rate:</span>
                                            <strong className="font-bold">₹{eff.price.toFixed(2)}</strong>
                                            <span className="text-[10px] text-slate-400">({eff.effectiveDate})</span>
                                          </div>
                                        </>
                                      ) : (
                                        <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                                          <span>Rate applied in dispatch calculations</span>
                                        </div>
                                      )}
                                    </div>

                                    <div className="flex items-center gap-2 pt-0.5 text-[11px]">
                                      <button
                                        type="button"
                                        onClick={() => openDefaultRateEdit(ingredient)}
                                        className="text-emerald-700 hover:text-emerald-900 hover:underline font-semibold flex items-center gap-0.5 cursor-pointer"
                                      >
                                        <Edit className="h-2.5 w-2.5" />
                                        Edit Rate
                                      </button>
                                      <span className="text-slate-300">&bull;</span>
                                      <button
                                        type="button"
                                        onClick={() => openPriceModal(ingredient)}
                                        className="text-blue-600 hover:text-blue-800 hover:underline font-medium flex items-center gap-0.5 cursor-pointer"
                                      >
                                        <History className="h-2.5 w-2.5" />
                                        {hasDynamic ? `${historyCount} Date Revisions` : "+ Date Revision"}
                                      </button>
                                    </div>
                                  </div>
                                )
                              })()}
                            </TableCell>

                            <TableCell>{getNameById(ingredient.templateId, templates)}</TableCell>
                            <TableCell>{getNameById(ingredient.brandId, brands)}</TableCell>
                            <TableCell>{getNameById(ingredient.subBrandId, subBrands)}</TableCell>
                            <TableCell>{getNameById(ingredient.gpId, gps)}</TableCell>
                            <TableCell>{getNameById(ingredient.subGpId, subGps)}</TableCell>
                            <TableCell>{getNameById(ingredient.typeId, types)}</TableCell>
                            <TableCell>{getNameById(ingredient.defaultId, defaults)}</TableCell>
                            <TableCell>{ingredient.packing || "—"}</TableCell>
                            <TableCell>
                              <div className="flex items-center gap-1 text-xs">
                                <Building2 className="h-3.5 w-3.5 text-slate-400" />
                                <span>{getNameById(ingredient.supplier1Id, suppliers)}</span>
                              </div>
                            </TableCell>
                            <TableCell>
                              <span
                                className={`px-2 py-1 rounded-full text-xs ${
                                  ingredient.frequency === "daily"
                                    ? "bg-green-100 text-green-800"
                                    : "bg-blue-100 text-blue-800"
                                }`}
                              >
                                {ingredient.frequency}
                              </span>
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center space-x-1">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openPriceModal(ingredient)}
                                  title="Manage Date-Wise Price History"
                                  className="h-8 w-8 p-0 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
                                >
                                  <IndianRupee className="h-4 w-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openEditForm(ingredient)}
                                  className="h-8 w-8 p-0"
                                >
                                  <Edit className="h-4 w-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleDelete(ingredient.id)}
                                  className="h-8 w-8 p-0 text-red-500 hover:text-red-700"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        )
                      })
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 2: 1 NOV RATE MIGRATION & MATCHING ENGINE
        ═══════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="migration" className="space-y-6 mt-0">
          {/* Safety & Identity Guarantee Banner */}
          <div className="bg-gradient-to-r from-emerald-50 via-teal-50 to-blue-50 border-2 border-emerald-300 rounded-xl p-4 shadow-2xs">
            <div className="flex items-start gap-3">
              <div className="bg-emerald-600 text-white rounded-lg p-2 shrink-0">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div className="flex-1">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <h3 className="text-base font-bold text-emerald-950 flex items-center gap-2">
                    <span>1 Nov Rate Migration & Matching Tool</span>
                    <Badge className="bg-emerald-600 text-white text-xs">01 Nov Sheet Active</Badge>
                  </h3>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRunAutoMatcher}
                      disabled={mappingsLoading || isApplyingBulk}
                      className="h-8 text-xs font-semibold bg-white border-emerald-300 hover:bg-emerald-100/60 text-emerald-800"
                    >
                      <Sparkles className="h-3.5 w-3.5 mr-1 text-emerald-600" />
                      Auto-Match All
                    </Button>
                    <Button
                      size="sm"
                      onClick={handleApplyAllMatchedRates}
                      disabled={isApplyingBulk || metrics.matched === 0}
                      className="h-8 text-xs font-bold bg-emerald-700 hover:bg-emerald-800 text-white shadow-xs"
                    >
                      {isApplyingBulk ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                          Applying ({bulkProgress.current}/{bulkProgress.total})
                        </>
                      ) : (
                        <>
                          <CheckCheck className="h-3.5 w-3.5 mr-1" />
                          Apply All Matched Rates ({metrics.matched})
                        </>
                      )}
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-slate-700 mt-1 leading-relaxed">
                  <strong className="text-emerald-900 font-semibold">Master Name Protection Active: </strong>
                  Your main admin ingredient names are 100% protected and will <u>never</u> be modified or renamed. Matching an item only registers the vendor's November rate as a date-wise price revision effective <strong>01 Nov 2026 (2026-11-01)</strong>. Once applied, items automatically move from <strong>Pending</strong> to <strong>Matched</strong>.
                </p>
              </div>
            </div>

            {/* Bulk progress indicator if running */}
            {isApplyingBulk && (
              <div className="mt-3 pt-3 border-t border-emerald-200 space-y-1.5">
                <div className="flex justify-between text-xs font-semibold text-emerald-900">
                  <span>Updating master ingredient rates in Firestore...</span>
                  <span>{Math.round((bulkProgress.current / (bulkProgress.total || 1)) * 100)}%</span>
                </div>
                <Progress
                  value={Math.round((bulkProgress.current / (bulkProgress.total || 1)) * 100)}
                  className="h-2 bg-emerald-100"
                />
              </div>
            )}
          </div>

          {/* Metric KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <Card
              className={`cursor-pointer transition-all border-2 ${
                statusFilter === "ALL" ? "border-slate-800 bg-slate-50" : "hover:border-slate-300"
              }`}
              onClick={() => setStatusFilter("ALL")}
            >
              <CardContent className="p-3.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                  Total Sheet Items
                </span>
                <div className="text-2xl font-black text-slate-900 mt-1">{metrics.total}</div>
                <span className="text-[11px] text-slate-500">01 Nov sheet items</span>
              </CardContent>
            </Card>

            <Card
              className={`cursor-pointer transition-all border-2 ${
                statusFilter === "UNMATCHED" ? "border-amber-500 bg-amber-50/50" : "hover:border-amber-300"
              }`}
              onClick={() => setStatusFilter("UNMATCHED")}
            >
              <CardContent className="p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700 block">
                    Pending Review
                  </span>
                  <Badge variant="outline" className="bg-amber-100 text-amber-800 border-amber-300 text-[10px] px-1.5 font-bold">
                    Needs Action
                  </Badge>
                </div>
                <div className="text-2xl font-black text-amber-700 mt-1">{metrics.unmatched}</div>
                <span className="text-[11px] text-amber-600 font-medium">Pending match or apply</span>
              </CardContent>
            </Card>

            <Card
              className={`cursor-pointer transition-all border-2 ${
                statusFilter === "MATCHED" ? "border-emerald-600 bg-emerald-50/50" : "hover:border-emerald-300"
              }`}
              onClick={() => setStatusFilter("MATCHED")}
            >
              <CardContent className="p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 block">
                    Matched Items
                  </span>
                  <Badge className="bg-emerald-600 text-white text-[10px] px-1.5 font-bold">
                    Completed
                  </Badge>
                </div>
                <div className="text-2xl font-black text-emerald-700 mt-1">{metrics.matched}</div>
                <span className="text-[11px] text-emerald-700">Matched to master</span>
              </CardContent>
            </Card>

            <Card
              className={`cursor-pointer transition-all border-2 ${
                statusFilter === "NO_MATCH" ? "border-rose-400 bg-rose-50/50" : "hover:border-rose-300"
              }`}
              onClick={() => setStatusFilter("NO_MATCH")}
            >
              <CardContent className="p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-rose-700 block">
                    No Match Found
                  </span>
                  <Badge variant="outline" className="bg-rose-100 text-rose-800 border-rose-300 text-[10px] px-1.5">
                    New Items
                  </Badge>
                </div>
                <div className="text-2xl font-black text-rose-700 mt-1">{metrics.noMatch}</div>
                <span className="text-[11px] text-rose-600">Not in master database</span>
              </CardContent>
            </Card>

            <Card
              className={`cursor-pointer transition-all border-2 ${
                statusFilter === "APPLIED" ? "border-blue-600 bg-blue-50/50" : "hover:border-blue-300"
              }`}
              onClick={() => setStatusFilter("APPLIED")}
            >
              <CardContent className="p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 block">
                    Applied to Master
                  </span>
                  <CheckCircle2 className="h-4 w-4 text-blue-600" />
                </div>
                <div className="text-2xl font-black text-blue-700 mt-1">{metrics.applied}</div>
                <span className="text-[11px] text-blue-600">Active in price history</span>
              </CardContent>
            </Card>
          </div>

          {/* Search, Filter & Configuration Toolbar */}
          <Card>
            <CardContent className="p-4 space-y-3">
              <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
                {/* Search Bar */}
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <Input
                    placeholder="Search sheet item, vendor, category, S.No, master ingredient, or system supplier..."
                    value={migrationSearch}
                    onChange={(e) => setMigrationSearch(e.target.value)}
                    className="pl-9 h-9 text-xs"
                  />
                  {migrationSearch && (
                    <button
                      onClick={() => setMigrationSearch("")}
                      className="absolute right-2.5 top-2.5 text-xs text-slate-400 hover:text-slate-700"
                    >
                      &times;
                    </button>
                  )}
                </div>

                {/* Category Dropdown Filter */}
                <div className="w-full sm:w-48">
                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    className="w-full h-9 rounded-md border border-input bg-white px-3 py-1 text-xs shadow-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="ALL">All Categories ({categoriesList.length})</option>
                    {categoriesList.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Supplier Dropdown Filter */}
                <div className="w-full sm:w-48">
                  <select
                    value={supplierFilter}
                    onChange={(e) => setSupplierFilter(e.target.value)}
                    className="w-full h-9 rounded-md border border-input bg-white px-3 py-1 text-xs shadow-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="ALL">All Suppliers ({suppliersList.length})</option>
                    {suppliersList.map((supp) => (
                      <option key={supp} value={supp}>
                        {supp}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Effective Date Config */}
                <div className="flex items-center gap-1.5 shrink-0 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1">
                  <Calendar className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                  <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">Effective:</span>
                  <Input
                    type="date"
                    value={effectiveDateInput}
                    onChange={(e) => setEffectiveDateInput(e.target.value)}
                    className="h-7 text-xs w-32 border-0 bg-transparent p-0 font-bold focus-visible:ring-0"
                  />
                </div>
              </div>

              {/* Status Filter Tabs / Pills */}
              <div className="flex items-center justify-between border-t pt-3 flex-wrap gap-2 text-xs">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-slate-500 font-medium mr-1 flex items-center gap-1">
                    <Filter className="h-3.5 w-3.5" /> Filter view:
                  </span>
                  <Button
                    variant={statusFilter === "UNMATCHED" ? "default" : "outline"}
                    size="sm"
                    onClick={() => setStatusFilter("UNMATCHED")}
                    className={`h-7 text-xs px-2.5 rounded-full ${
                      statusFilter === "UNMATCHED"
                        ? "bg-amber-600 hover:bg-amber-700 text-white font-bold"
                        : "border-amber-300 text-amber-800 hover:bg-amber-50"
                    }`}
                  >
                    Pending ({metrics.unmatched})
                  </Button>
                  <Button
                    variant={statusFilter === "MATCHED" ? "default" : "outline"}
                    size="sm"
                    onClick={() => setStatusFilter("MATCHED")}
                    className={`h-7 text-xs px-2.5 rounded-full ${
                      statusFilter === "MATCHED"
                        ? "bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                        : "border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                    }`}
                  >
                    Matched ({metrics.matched})
                  </Button>
                  <Button
                    variant={statusFilter === "NO_MATCH" ? "default" : "outline"}
                    size="sm"
                    onClick={() => setStatusFilter("NO_MATCH")}
                    className={`h-7 text-xs px-2.5 rounded-full ${
                      statusFilter === "NO_MATCH"
                        ? "bg-rose-600 hover:bg-rose-700 text-white"
                        : "border-rose-300 text-rose-800 hover:bg-rose-50"
                    }`}
                  >
                    No Match Found ({metrics.noMatch})
                  </Button>
                  <Button
                    variant={statusFilter === "APPLIED" ? "default" : "outline"}
                    size="sm"
                    onClick={() => setStatusFilter("APPLIED")}
                    className={`h-7 text-xs px-2.5 rounded-full ${
                      statusFilter === "APPLIED"
                        ? "bg-blue-600 hover:bg-blue-700 text-white"
                        : "border-blue-300 text-blue-800 hover:bg-blue-50"
                    }`}
                  >
                    Applied ({metrics.applied})
                  </Button>
                  <Button
                    variant={statusFilter === "ALL" ? "default" : "outline"}
                    size="sm"
                    onClick={() => setStatusFilter("ALL")}
                    className={`h-7 text-xs px-2.5 rounded-full ${statusFilter === "ALL" ? "bg-slate-900" : ""}`}
                  >
                    All ({metrics.total})
                  </Button>
                </div>

                <div className="flex items-center gap-2 text-slate-500">
                  <span>Page size:</span>
                  <select
                    value={migrationPageSize}
                    onChange={(e) => setMigrationPageSize(Number(e.target.value))}
                    className="h-7 text-xs rounded border border-slate-200 bg-white px-2"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                    <option value={500}>500</option>
                  </select>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Migration Items Table */}
          <Card>
            <CardHeader className="py-3 px-4 border-b bg-slate-50/70">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700">
                  Showing {paginatedMigrationItems.length > 0 ? (migrationPage - 1) * migrationPageSize + 1 : 0} to{" "}
                  {Math.min(migrationPage * migrationPageSize, filteredMigrationItems.length)} of{" "}
                  {filteredMigrationItems.length} items
                </span>
                <span className="text-slate-500">
                  Price effective date for migration: <strong>{effectiveDateInput}</strong>
                </span>
              </div>
            </CardHeader>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-slate-100/70 text-xs">
                    <TableHead className="w-14">S.No</TableHead>
                    <TableHead className="w-40">Category & Supplier</TableHead>
                    <TableHead className="min-w-[220px]">01 Nov Sheet Item Name</TableHead>
                    <TableHead className="w-28 text-right">01 Nov Rate</TableHead>
                    <TableHead className="min-w-[280px]">Matched Master & System Supplier</TableHead>
                    <TableHead className="w-32 text-center">Status</TableHead>
                    <TableHead className="w-48 text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedMigrationItems.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center py-10 text-slate-500">
                        <AlertCircle className="h-6 w-6 mx-auto mb-2 text-slate-400" />
                        {statusFilter === "UNMATCHED"
                          ? "Great job! There are no pending items left in this filter."
                          : "No sheet items match your current filter criteria."}
                      </TableCell>
                    </TableRow>
                  ) : (
                    paginatedMigrationItems.map((item) => {
                      const mapping = mappings[item.id]
                      const isApplied = mapping?.applied || false
                      const hasMaster = !!mapping?.masterId
                      const status = mapping?.status || (hasMaster ? "MATCHED" : "UNMATCHED")
                      const masterIng = mapping?.masterId
                        ? ingredients.find((i) => i.id === mapping.masterId)
                        : null

                      return (
                        <TableRow key={item.id} className="hover:bg-slate-50/70 text-xs">
                          {/* S.No */}
                          <TableCell className="font-mono text-slate-500 font-semibold">
                            {item.sNo || "—"}
                          </TableCell>

                          {/* Category & Sheet Supplier */}
                          <TableCell>
                            <div>
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0 bg-slate-50 font-medium">
                                {item.category || "General"}
                              </Badge>
                              <div className="flex items-center gap-1 text-[11px] text-slate-600 mt-1" title={`Sheet Supplier: ${item.supplier}`}>
                                <Building2 className="h-3 w-3 text-emerald-600 shrink-0" />
                                <span className="font-semibold truncate">{item.supplier || "—"}</span>
                              </div>
                            </div>
                          </TableCell>

                          {/* Sheet Item Name & Unit */}
                          <TableCell>
                            <div className="font-semibold text-slate-900 leading-tight">
                              {item.itemName}
                            </div>
                            <span className="text-[10px] text-slate-400 font-mono">
                              Unit: {item.unit || "—"}
                            </span>
                          </TableCell>

                          {/* 01 Nov Rate */}
                          <TableCell className="text-right">
                            <span className="text-sm font-black text-emerald-700">
                              ₹{Number(item.rate).toFixed(2)}
                            </span>
                            <span className="text-[10px] text-slate-500 block">
                              / {item.unit}
                            </span>
                          </TableCell>

                          {/* Matched Master Ingredient & System Supplier */}
                          <TableCell>
                            {(status === "MATCHED" || hasMaster) && masterIng ? (
                              <div className="space-y-1">
                                <div className="font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
                                  <span>{masterIng.name}</span>
                                  {mapping?.matchedBy === "auto" ? (
                                    <Badge
                                      variant="outline"
                                      className="text-[9px] px-1 py-0 bg-blue-50 text-blue-700 border-blue-200"
                                      title="Auto-matched via name normalization"
                                    >
                                      Auto
                                    </Badge>
                                  ) : (
                                    <Badge
                                      variant="outline"
                                      className="text-[9px] px-1 py-0 bg-purple-50 text-purple-700 border-purple-200"
                                      title="Manually mapped by admin"
                                    >
                                      Manual
                                    </Badge>
                                  )}
                                </div>

                                {/* System Supplier Pill Display */}
                                {(() => {
                                  const sysSupp = getMasterSupplierName(masterIng)
                                  const sheetSupp = (item.supplier || "").toLowerCase().trim()
                                  const isSupplierMatch =
                                    sheetSupp &&
                                    sysSupp !== "No Supplier" &&
                                    sysSupp !== "—" &&
                                    (sysSupp.toLowerCase().includes(sheetSupp) ||
                                      sheetSupp.includes(sysSupp.toLowerCase()))

                                  return (
                                    <div className="flex items-center gap-1.5 text-[11px] flex-wrap">
                                      <span className="text-slate-500 font-medium flex items-center gap-1">
                                        <Building2 className="h-3 w-3 text-slate-400" />
                                        System Supplier:
                                      </span>
                                      <span
                                        className={`font-semibold px-1.5 py-0.5 rounded text-[10px] ${
                                          isSupplierMatch
                                            ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                                            : sysSupp !== "No Supplier" && sysSupp !== "—"
                                            ? "bg-slate-100 text-slate-800 border border-slate-200"
                                            : "text-slate-400 italic"
                                        }`}
                                      >
                                        {sysSupp}
                                        {isSupplierMatch && (
                                          <span className="ml-1 text-[9px] text-emerald-700 font-bold">✓ (Sheet Match)</span>
                                        )}
                                      </span>
                                    </div>
                                  )
                                })()}

                                {/* Rates & Delta */}
                                <div className="flex items-center gap-2 text-[11px] text-slate-500 flex-wrap">
                                  {(() => {
                                    const eff = getEffectiveIngredientPrice(masterIng)
                                    const diff = Number(item.rate) - eff.price
                                    return (
                                      <>
                                        <span>Current: ₹{eff.price.toFixed(2)}/{eff.unit}</span>
                                        <ArrowRight className="h-2.5 w-2.5 text-slate-400" />
                                        <span className="font-bold text-emerald-700">
                                          1 Nov: ₹{Number(item.rate).toFixed(2)}/{item.unit}
                                        </span>
                                        {diff !== 0 && (
                                          <span
                                            className={`font-semibold ${
                                              diff > 0 ? "text-amber-600" : "text-emerald-600"
                                            }`}
                                          >
                                            ({diff > 0 ? `+₹${diff.toFixed(2)}` : `-₹${Math.abs(diff).toFixed(2)}`})
                                          </span>
                                        )}
                                      </>
                                    )
                                  })()}
                                </div>
                              </div>
                            ) : status === "NO_MATCH" ? (
                              <div className="flex items-center gap-1.5 text-rose-600 font-medium">
                                <XCircle className="h-4 w-4 shrink-0" />
                                <span>No match in master database (New item)</span>
                              </div>
                            ) : (
                              <div className="text-amber-700 flex items-center gap-1.5 font-medium">
                                <HelpCircle className="h-4 w-4 text-amber-500 shrink-0" />
                                <span>Pending match review</span>
                              </div>
                            )}
                          </TableCell>

                          {/* Status Badge */}
                          <TableCell className="text-center">
                            {isApplied ? (
                              <Badge className="bg-blue-600 text-white font-bold text-[10px] gap-1 px-2 py-0.5">
                                <Check className="h-3 w-3" />
                                Applied (1 Nov)
                              </Badge>
                            ) : (status === "MATCHED" || hasMaster) ? (
                              <Badge className="bg-emerald-600 text-white font-bold text-[10px] gap-1 px-2 py-0.5">
                                <Check className="h-3 w-3" />
                                Matched
                              </Badge>
                            ) : status === "NO_MATCH" ? (
                              <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-300 text-[10px] px-2 py-0.5">
                                No Match Found
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-300 text-[10px] px-2 py-0.5">
                                Pending
                              </Badge>
                            )}
                          </TableCell>

                          {/* Actions */}
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {/* 1. Map / Change Master */}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => openManualMappingModal(item)}
                                className="h-7 text-xs px-2 border-slate-300 hover:bg-slate-100"
                                title="Map or change linked master ingredient"
                              >
                                <Edit className="h-3 w-3 mr-1 text-slate-600" />
                                {(status === "MATCHED" || hasMaster) ? "Change" : "Match"}
                              </Button>

                              {/* 2. Toggle No Match Found */}
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleToggleNoMatch(item)}
                                className={`h-7 text-xs px-2 ${
                                  status === "NO_MATCH"
                                    ? "text-slate-600 hover:bg-slate-100"
                                    : "text-rose-600 hover:bg-rose-50"
                                }`}
                                title={
                                  status === "NO_MATCH"
                                    ? "Reset status back to Pending"
                                    : "Flag that this item does not exist in master ingredients"
                                }
                              >
                                {status === "NO_MATCH" ? "Unmark" : "No Match"}
                              </Button>

                              {/* 3. Apply Rate to DB (if matched) */}
                              {(status === "MATCHED" || hasMaster) && (
                                <Button
                                  size="sm"
                                  onClick={() => handleApplyRateForItem(item)}
                                  className="h-7 text-xs px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-2xs"
                                  title="Apply this rate for 1 Nov in Firestore without changing master name"
                                >
                                  <Save className="h-3 w-3 mr-1" />
                                  Apply
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })
                  )}
                </TableBody>
              </Table>
            </div>

            {/* Pagination Footer */}
            {migrationTotalPages > 1 && (
              <div className="p-3 border-t flex items-center justify-between text-xs bg-slate-50/50">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setMigrationPage((p) => Math.max(1, p - 1))}
                  disabled={migrationPage === 1}
                  className="h-8 text-xs"
                >
                  <ChevronLeft className="h-3.5 w-3.5 mr-1" />
                  Previous
                </Button>

                <div className="flex items-center gap-1 font-medium text-slate-700">
                  <span>Page</span>
                  <strong className="font-bold text-slate-900">{migrationPage}</strong>
                  <span>of</span>
                  <strong className="font-bold text-slate-900">{migrationTotalPages}</strong>
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setMigrationPage((p) => Math.min(migrationTotalPages, p + 1))}
                  disabled={migrationPage === migrationTotalPages}
                  className="h-8 text-xs"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5 ml-1" />
                </Button>
              </div>
            )}
          </Card>
        </TabsContent>

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 3: 3-WAY DATA LINKUP HUB (OLD SQL <-> MAIN INGREDIENT <-> STORE RATE)
        ═══════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="linkup3way" className="space-y-6 mt-0">
          <IngredientsThreeWayLinkup
            isActiveTab={activeTab === "linkup3way"}
            ingredients={ingredients}
            templates={templates}
            suppliers={suppliers}
            sheetItems={sheetItems}
            mappings={mappings}
            getMasterSupplierName={getMasterSupplierName}
            onLinkStoreItemToMaster={handleLinkStoreItemToMaster}
            onUnlinkStoreItem={handleUnlinkStoreItemFromMaster}
            stockNameLinks={stockNameLinks}
          />
        </TabsContent>

        {/* Stock sheet names not yet linked to a main ingredient (ENG-0023) */}
        <TabsContent value="stocknames" className="space-y-6 mt-0" forceMount hidden={activeTab !== "stocknames"}>
          <StockSheetNamesTab
            isActive={activeTab === "stocknames"}
            ingredients={ingredients}
            onPendingCount={setPendingStockNames}
          />
        </TabsContent>
      </Tabs>

      {/* ─── Modal: Manual Master Ingredient Search & Match ──────────────────── */}
      <Dialog
        open={!!mappingModalItem}
        onOpenChange={(open) => {
          if (!open) {
            setMappingModalItem(null)
            setSelectedMasterForModal(null)
          }
        }}
      >
        <DialogContent className="w-[94vw] sm:max-w-[700px] max-h-[90vh] flex flex-col p-6 overflow-hidden">
          <DialogHeader className="border-b pb-3 shrink-0">
            <DialogTitle className="text-lg font-bold flex items-center gap-2 text-slate-900">
              <Sparkles className="h-5 w-5 text-emerald-600" />
              Match Sheet Item to Master Ingredient
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Select the master ingredient to link. Its official name will <strong>never</strong> be modified; clicking <strong>Apply Final</strong> records the 1 Nov rate and immediately moves it out of Pending into Matched.
            </DialogDescription>

            {/* Target Sheet Item Summary Box with Supplier */}
            {mappingModalItem && (
              <div className="mt-3 bg-emerald-50/70 border border-emerald-200 rounded-lg p-3 text-xs">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <span className="text-[10px] uppercase font-bold text-emerald-800 tracking-wider">
                      Sheet Item #{mappingModalItem.sNo}
                    </span>
                    <div className="text-sm font-bold text-slate-900 mt-0.5">
                      {mappingModalItem.itemName}
                    </div>
                    <div className="flex items-center gap-2 text-slate-600 mt-1 flex-wrap">
                      <Badge variant="outline" className="text-[10px] bg-white font-medium">
                        Category: {mappingModalItem.category}
                      </Badge>
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-950 bg-emerald-100/90 px-2 py-0.5 rounded text-[11px] border border-emerald-300">
                        <Building2 className="h-3 w-3 text-emerald-700" />
                        Sheet Vendor: <strong>{mappingModalItem.supplier}</strong>
                      </span>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] uppercase font-bold text-emerald-800 tracking-wider block">
                      01 Nov Rate
                    </span>
                    <strong className="text-base font-black text-emerald-700">
                      ₹{Number(mappingModalItem.rate).toFixed(2)}
                    </strong>
                    <span className="text-slate-500 ml-1">/ {mappingModalItem.unit}</span>
                  </div>
                </div>
              </div>
            )}
          </DialogHeader>

          {/* Search Bar for Master Ingredients & Quick Supplier Filter */}
          <div className="pt-3 pb-2 shrink-0 space-y-2">
            <div className="flex items-center justify-between flex-wrap gap-1">
              <Label className="text-xs font-semibold text-slate-700">
                Search Master Ingredients:
              </Label>
              {mappingModalItem?.supplier && (
                <button
                  type="button"
                  onClick={() => setModalCatalogSearch(mappingModalItem.supplier)}
                  className="text-[11px] text-emerald-700 hover:text-emerald-900 hover:underline flex items-center gap-1 font-semibold cursor-pointer"
                  title="Filter master list by sheet vendor"
                >
                  <Building2 className="h-3 w-3 text-emerald-600" />
                  Filter by Sheet Supplier: <u>"{mappingModalItem.supplier}"</u>
                </button>
              )}
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search by ingredient name, system supplier, brand, or HSN code..."
                value={modalCatalogSearch}
                onChange={(e) => setModalCatalogSearch(e.target.value)}
                className="pl-9 pr-8 h-9 text-xs"
                autoFocus
              />
              {modalCatalogSearch && (
                <button
                  type="button"
                  onClick={() => setModalCatalogSearch("")}
                  className="absolute right-2.5 top-2.5 text-xs text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  &times;
                </button>
              )}
            </div>
          </div>

          {/* Master Ingredients Selection List */}
          <div className="flex-1 overflow-y-auto border rounded-lg divide-y pr-1">
            {modalFilteredMasterIngredients.length === 0 ? (
              <div className="text-center py-8 text-xs text-slate-500">
                No matching master ingredients found.
              </div>
            ) : (
              modalFilteredMasterIngredients.map((master) => {
                const isSelected = selectedMasterForModal?.id === master.id
                const eff = getEffectiveIngredientPrice(master)

                return (
                  <div
                    key={master.id}
                    onClick={() => setSelectedMasterForModal(master)}
                    className={`p-2.5 text-xs flex items-center justify-between cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-emerald-50 border-l-4 border-l-emerald-600"
                        : "hover:bg-slate-50"
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
                        <span>{master.name}</span>
                        {master.packing && (
                          <Badge variant="outline" className="text-[9px] px-1 py-0">
                            {master.packing}
                          </Badge>
                        )}
                      </div>

                      {/* System Supplier & Template Details */}
                      <div className="text-[11px] flex items-center gap-2 flex-wrap">
                        {(() => {
                          const sysSupplier = getMasterSupplierName(master)
                          const sheetSupp = (mappingModalItem?.supplier || "").toLowerCase().trim()
                          const isSupplierMatch =
                            sheetSupp &&
                            sysSupplier !== "No Supplier" &&
                            sysSupplier !== "—" &&
                            (sysSupplier.toLowerCase().includes(sheetSupp) ||
                              sheetSupp.includes(sysSupplier.toLowerCase()))

                          return (
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                isSupplierMatch
                                  ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                                  : sysSupplier !== "No Supplier" && sysSupplier !== "—"
                                  ? "bg-slate-100 text-slate-800 border border-slate-200"
                                  : "bg-slate-50 text-slate-400 italic"
                              }`}
                            >
                              <Building2 className="h-3 w-3" />
                              <span>System Supplier: {sysSupplier}</span>
                              {isSupplierMatch && (
                                <Badge className="bg-emerald-600 text-white text-[9px] px-1 py-0 ml-0.5 font-bold">
                                  Supplier Match
                                </Badge>
                              )}
                            </span>
                          )
                        })()}
                        <span className="text-slate-300">&bull;</span>
                        <span className="text-slate-500">Template: {getNameById(master.templateId, templates)}</span>
                        <span className="text-slate-300">&bull;</span>
                        <span className="text-slate-500">Unit: {master.u1 || "Kg"}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0 ml-2">
                      <div className="text-right">
                        <span className="text-[10px] text-slate-400 block">Current Rate</span>
                        <strong className="text-slate-700 font-bold">
                          ₹{eff.price.toFixed(2)}
                        </strong>
                      </div>
                      <Button
                        size="sm"
                        variant={isSelected ? "default" : "outline"}
                        className={`h-7 text-xs px-2.5 ${
                          isSelected ? "bg-emerald-600 hover:bg-emerald-700 text-white font-bold" : ""
                        }`}
                      >
                        {isSelected ? <Check className="h-3.5 w-3.5 mr-1" /> : null}
                        {isSelected ? "Selected" : "Select"}
                      </Button>
                    </div>
                  </div>
                )
              })
            )}
          </div>

          {/* Selected Confirmation Preview Box */}
          {selectedMasterForModal && mappingModalItem && (
            <div className="mt-3 p-3 rounded-lg border border-emerald-300 bg-emerald-50/70 text-xs shrink-0 flex items-center justify-between">
              <div className="space-y-1">
                <span className="text-[10px] uppercase font-bold text-emerald-800 tracking-wider block">
                  Target Master Ingredient Selected
                </span>
                <span className="font-bold text-slate-900 text-sm">
                  {selectedMasterForModal.name}
                </span>
                <div className="flex items-center gap-2 text-[11px] text-slate-700 flex-wrap">
                  <span className="font-semibold text-emerald-950 inline-flex items-center gap-1">
                    <Building2 className="h-3 w-3 text-emerald-700" />
                    System Supplier: <strong>{getMasterSupplierName(selectedMasterForModal)}</strong>
                  </span>
                  <span className="text-slate-300">&bull;</span>
                  <span className="text-slate-600">
                    Sheet Vendor: <strong>{mappingModalItem.supplier}</strong>
                  </span>
                </div>
                <span className="text-[10px] text-emerald-700 block">
                  🔒 Official name will remain protected &bull; November rate will be recorded as ₹{Number(mappingModalItem.rate).toFixed(2)}/{mappingModalItem.unit}
                </span>
              </div>
              <Badge className="bg-emerald-600 text-white text-[10px] px-2 py-0.5">Ready to Link</Badge>
            </div>
          )}

          <DialogFooter className="border-t pt-3 shrink-0 flex items-center justify-between sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                if (mappingModalItem) {
                  handleToggleNoMatch(mappingModalItem)
                  setMappingModalItem(null)
                  setSelectedMasterForModal(null)
                }
              }}
              className="text-xs text-rose-600 hover:bg-rose-50"
            >
              Mark as "No Match Found"
            </Button>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setMappingModalItem(null)
                  setSelectedMasterForModal(null)
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!selectedMasterForModal || isModalApplying}
                onClick={handleConfirmManualMatch}
                className="text-xs font-semibold border-slate-300 hover:bg-slate-100"
                title="Match item without immediately writing rate"
              >
                Match Only
              </Button>
              <Button
                size="sm"
                disabled={!selectedMasterForModal || isModalApplying}
                onClick={handleModalApplyFinal}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-1.5 shadow-2xs"
                title="Apply 1 Nov rate immediately in database and move from Pending to Matched"
              >
                {isModalApplying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCheck className="h-3.5 w-3.5" />
                )}
                {isModalApplying ? "Applying Rate..." : "Apply Final & Match"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Modal: Date-Wise Price Master & Session History ───────────────── */}
      <Dialog open={isPriceModalOpen} onOpenChange={setIsPriceModalOpen}>
        <DialogContent
          className="w-[94vw] sm:max-w-[760px] max-h-[90vh] flex flex-col p-6 overflow-hidden"
          style={{ maxWidth: "min(94vw, 760px)", width: "94vw" }}
        >
          <DialogHeader className="border-b pb-3 shrink-0">
            <div className="flex items-start justify-between">
              <div>
                <DialogTitle className="text-xl font-bold flex items-center gap-2 text-foreground">
                  <IndianRupee className="h-5 w-5 text-emerald-600" />
                  Date-Wise Price Master: {selectedIngredientForPrice?.name}
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-1">
                  Record day-wise and seasonal pricing fluctuations. The dispatch cost engine automatically applies the rate active on each specific date.
                </DialogDescription>
              </div>
            </div>

            {/* Quick Metrics Header */}
            {selectedIngredientForPrice && (() => {
              const effToday = getEffectiveIngredientPrice(selectedIngredientForPrice)
              const defaultRate = effToday.defaultPrice
              const unit = selectedIngredientForPrice.priceUnit || selectedIngredientForPrice.u1 || "Kg"

              return (
                <div className="grid grid-cols-3 gap-3 pt-3">
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] uppercase font-bold text-slate-700 tracking-wider block">
                        Default Static Rate
                      </span>
                      <button
                        type="button"
                        onClick={() => openDefaultRateEdit(selectedIngredientForPrice)}
                        className="text-[10px] text-blue-600 hover:underline flex items-center gap-0.5 font-medium"
                      >
                        <Edit className="h-2.5 w-2.5" /> Edit
                      </button>
                    </div>
                    <div className="text-lg font-bold text-slate-800 mt-0.5">
                      ₹{defaultRate.toFixed(2)}
                      <span className="text-xs font-normal text-muted-foreground ml-1">/ {unit}</span>
                    </div>
                    <span className="text-[10px] text-muted-foreground">Baseline fallback</span>
                  </div>

                  <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
                    <span className="text-[10px] uppercase font-bold text-emerald-800 tracking-wider block">
                      Active Rate Today
                    </span>
                    <div className="text-lg font-bold text-emerald-700 mt-0.5">
                      ₹{effToday.price.toFixed(2)}
                      <span className="text-xs font-normal text-emerald-900 ml-1">/ {effToday.unit}</span>
                    </div>
                    {(() => {
                      const norm = normalizePackRateToStandard(effToday.price, effToday.unit, effToday.packNetQty, effToday.packNetUnit)
                      return (
                        <span className="text-[10px] font-medium text-emerald-700 block">
                          {norm
                            ? `${effToday.packNetQty} ${effToday.packNetUnit} ≈ ₹${norm.perKgOrLtrPrice.toFixed(2)} / ${norm.standardUnit}`
                            : effToday.rateType === "dynamic"
                              ? `Dynamic (${effToday.effectiveDate})`
                              : "Default rate active"}
                        </span>
                      )
                    })()}
                  </div>

                  <div className="bg-purple-50 border border-purple-200 rounded-lg p-2.5">
                    <span className="text-[10px] uppercase font-bold text-purple-800 tracking-wider block">
                      Date Revisions
                    </span>
                    <div className="text-lg font-bold text-purple-900 mt-0.5">
                      {selectedIngredientForPrice.priceHistory?.length || 0} records
                    </div>
                    <span className="text-[10px] text-purple-700">Day-wise variations</span>
                  </div>
                </div>
              )
            })()}
          </DialogHeader>

          <div className="flex-1 overflow-y-auto space-y-5 pr-1 py-2">
            {/* 1. Add / Record New Price Revision */}
            <div className="border border-slate-200 bg-slate-50/70 rounded-xl p-4 space-y-3">
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                <Plus className="h-4 w-4 text-emerald-600" />
                Record New Date-Wise Price Revision
              </h4>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="effectiveDate" className="text-xs font-medium">
                    Effective Date *
                  </Label>
                  <Input
                    id="effectiveDate"
                    type="date"
                    value={priceFormData.effectiveDate}
                    onChange={(e) => setPriceFormData({ ...priceFormData, effectiveDate: e.target.value })}
                    className="h-9 text-xs bg-white"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="priceVal" className="text-xs font-medium">
                    Rate (₹) *
                  </Label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-2 text-xs font-semibold text-muted-foreground">₹</span>
                    <Input
                      id="priceVal"
                      type="number"
                      step="0.01"
                      placeholder="e.g. 20.00"
                      value={priceFormData.price}
                      onChange={(e) => setPriceFormData({ ...priceFormData, price: e.target.value })}
                      className="h-9 text-xs pl-6 bg-white font-bold"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="priceUnit" className="text-xs font-medium">
                    Unit
                  </Label>
                    <select
                    id="priceUnit"
                    value={priceFormData.unit}
                    onChange={(e) => setPriceFormData({ ...priceFormData, unit: e.target.value })}
                    className="w-full h-9 rounded-md border border-input bg-white px-3 py-1 text-xs shadow-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {ALL_RATE_UNITS.map((u) => (
                      <option key={u} value={u}>{u}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="sessionName" className="text-xs font-medium">
                    Session / Period
                  </Label>
                  <Input
                    id="sessionName"
                    placeholder="e.g. 01 Nov 2026 Revision, Summer"
                    value={priceFormData.session}
                    onChange={(e) => setPriceFormData({ ...priceFormData, session: e.target.value })}
                    className="h-9 text-xs bg-white"
                  />
                </div>
              </div>

              {(isPackContainerUnit(priceFormData.unit) || Number(priceFormData.packNetQty) > 0) && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-center rounded-lg border border-emerald-200 bg-emerald-50/60 p-2.5">
                  <div className="flex items-center gap-1.5">
                    <Label className="text-[11px] font-semibold text-emerald-900 whitespace-nowrap">Pack Net Qty *</Label>
                    <Input
                      type="number"
                      step="0.01"
                      placeholder="e.g. 230"
                      value={priceFormData.packNetQty}
                      onChange={(e) => setPriceFormData({ ...priceFormData, packNetQty: e.target.value })}
                      className="h-8 text-xs bg-white"
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Label className="text-[11px] font-semibold text-emerald-900 whitespace-nowrap">Net Unit</Label>
                    <select
                      value={priceFormData.packNetUnit}
                      onChange={(e) => setPriceFormData({ ...priceFormData, packNetUnit: e.target.value as PackNetUnit })}
                      className="w-full h-8 rounded-md border border-input bg-white px-2 text-xs"
                    >
                      <option value="Gm">Gm</option>
                      <option value="Kg">Kg</option>
                      <option value="Ml">Ml</option>
                      <option value="Ltr">Ltr</option>
                      <option value="Pcs">Pcs</option>
                    </select>
                  </div>
                  <div className="text-[11px] text-emerald-800 font-medium">
                    {(() => {
                      const norm = normalizePackRateToStandard(
                        Number(priceFormData.price || 0),
                        priceFormData.unit,
                        Number(priceFormData.packNetQty || 0),
                        priceFormData.packNetUnit
                      )
                      return norm
                        ? `Dispatch Normalized: ₹${norm.perKgOrLtrPrice.toFixed(2)} / ${norm.standardUnit} (₹${norm.perBasePrice.toFixed(3)}/${norm.baseUnit})`
                        : `Enter pack weight (e.g. 230 Gm) for auto-conversion`
                    })()}
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-center gap-3 pt-1">
                <Input
                  placeholder="Optional remarks (e.g. Mandi rate revision, vendor contract)..."
                  value={priceFormData.notes}
                  onChange={(e) => setPriceFormData({ ...priceFormData, notes: e.target.value })}
                  className="h-9 text-xs bg-white flex-1"
                />
                <Button
                  size="sm"
                  onClick={handleSavePriceRevision}
                  disabled={isSavingPrice}
                  className="h-9 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold gap-1.5 px-4 shrink-0 shadow-2xs"
                >
                  {isSavingPrice ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  {isSavingPrice ? "Saving..." : "Save Rate Revision"}
                </Button>
              </div>
            </div>

            {/* 2. Historical Price Revisions Timeline */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                  <History className="h-4 w-4 text-blue-600" />
                  Price Revision History Timeline
                </h4>
                <span className="text-[11px] text-muted-foreground">
                  Sorted chronologically (Newest first)
                </span>
              </div>

              {!selectedIngredientForPrice?.priceHistory ||
              selectedIngredientForPrice.priceHistory.length === 0 ? (
                <div className="text-center py-6 border border-dashed rounded-lg bg-slate-50/50 text-xs text-muted-foreground">
                  <Clock className="h-6 w-6 mx-auto mb-1 text-slate-400 opacity-60" />
                  No date-wise history recorded yet. Enter a rate above or run the 1 Nov Migration to populate.
                </div>
              ) : (
                <div className="rounded-lg border overflow-hidden">
                  <Table>
                    <TableHeader className="bg-slate-100/70">
                      <TableRow className="text-[11px]">
                        <TableHead className="py-2">Effective Date</TableHead>
                        <TableHead className="py-2">Price / Rate</TableHead>
                        <TableHead className="py-2">Session / Period</TableHead>
                        <TableHead className="py-2">Notes</TableHead>
                        <TableHead className="py-2 text-right">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {[...(selectedIngredientForPrice.priceHistory || [])]
                        .reverse()
                        .map((rec, rIdx) => {
                          const isTodayActive =
                            selectedIngredientForPrice.priceEffectiveDate === rec.effectiveDate &&
                            selectedIngredientForPrice.price === rec.price

                          return (
                            <TableRow
                              key={rec.id || `rec_${rIdx}`}
                              className={isTodayActive ? "bg-emerald-50/40" : ""}
                            >
                              <TableCell className="font-mono text-xs font-medium py-2.5">
                                <div className="flex items-center gap-1.5">
                                  <span>{rec.effectiveDate}</span>
                                  {isTodayActive && (
                                    <Badge
                                      variant="outline"
                                      className="text-[9px] px-1 py-0 bg-emerald-100 text-emerald-800 border-emerald-300"
                                    >
                                      Active Today
                                    </Badge>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="py-2.5">
                                <strong className="text-emerald-700 font-bold text-xs">
                                  ₹{Number(rec.price).toFixed(2)}
                                </strong>
                                <span className="text-[11px] text-muted-foreground ml-1">
                                  / {rec.unit}
                                </span>
                                {(() => {
                                  const pQty = rec.packNetQty ?? selectedIngredientForPrice?.packNetQty
                                  const pUnit = rec.packNetUnit || selectedIngredientForPrice?.packNetUnit
                                  const norm = normalizePackRateToStandard(Number(rec.price), rec.unit, pQty, pUnit)
                                  if (!norm) return null
                                  return (
                                    <span className="block text-[10px] text-slate-500">
                                      ({pQty} {pUnit} ≈ ₹{norm.perKgOrLtrPrice.toFixed(2)}/{norm.standardUnit})
                                    </span>
                                  )
                                })()}
                              </TableCell>
                              <TableCell className="py-2.5 text-xs text-slate-700">
                                <span className="font-medium bg-slate-100 px-2 py-0.5 rounded text-[11px]">
                                  {rec.session || "Regular"}
                                </span>
                              </TableCell>
                              <TableCell className="py-2.5 text-xs text-muted-foreground">
                                {rec.notes || "—"}
                              </TableCell>
                              <TableCell className="py-2.5 text-right">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleDeletePriceRevision(rec)}
                                  className="h-7 w-7 p-0 text-slate-400 hover:text-red-600 hover:bg-red-50"
                                  title="Delete this revision"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>

            {/* 3. Historical Date Price Simulator / Inspector */}
            <div className="bg-gradient-to-r from-blue-50/70 via-indigo-50/40 to-slate-50 border border-blue-200 rounded-xl p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-blue-900 flex items-center gap-1.5 uppercase tracking-wider">
                  <Sparkles className="h-3.5 w-3.5 text-blue-600" />
                  Date-Wise Rate Inspector (Dispatch Cost Simulation)
                </span>
                <span className="text-[11px] text-blue-700">
                  Verify how Dispatch extracts rates on any historical or future date
                </span>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-3 pt-1">
                <div className="flex items-center gap-2">
                  <Label htmlFor="simDate" className="text-xs font-medium text-slate-700 whitespace-nowrap">
                    Test Date:
                  </Label>
                  <Input
                    id="simDate"
                    type="date"
                    value={simTestDate}
                    onChange={(e) => setSimTestDate(e.target.value)}
                    className="h-8 text-xs w-36 bg-white"
                  />
                </div>

                {simulatedPriceResult && (
                  <div className="flex-1 flex items-center gap-2 bg-white px-3 py-1.5 rounded-md border border-blue-200 shadow-2xs flex-wrap">
                    <ArrowRight className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                    <span className="text-xs text-slate-700">
                      Rate on <strong>{simTestDate}</strong>:
                    </span>
                    <strong className="text-sm font-bold text-emerald-700">
                      ₹{simulatedPriceResult.price.toFixed(2)} / {simulatedPriceResult.unit}
                    </strong>
                    {(() => {
                      const norm = normalizePackRateToStandard(
                        simulatedPriceResult.price,
                        simulatedPriceResult.unit,
                        simulatedPriceResult.packNetQty,
                        simulatedPriceResult.packNetUnit
                      )
                      if (!norm) return null
                      return (
                        <span className="text-[11px] font-medium text-emerald-800">
                          ({simulatedPriceResult.packNetQty} {simulatedPriceResult.packNetUnit} ≈ ₹{norm.perKgOrLtrPrice.toFixed(2)}/{norm.standardUnit})
                        </span>
                      )
                    })()}
                    <Badge
                      variant="outline"
                      className={`text-[10px] px-1.5 py-0 ${
                        simulatedPriceResult.rateType === "dynamic"
                          ? "bg-emerald-100 text-emerald-800 border-emerald-300 font-semibold"
                          : "bg-slate-100 text-slate-700 border-slate-300 font-normal"
                      }`}
                    >
                      {simulatedPriceResult.rateType === "dynamic"
                        ? "Dynamic Date Rate Active"
                        : "Default Rate Considered"}
                    </Badge>
                    {simulatedPriceResult.effectiveDate && (
                      <span className="text-[11px] text-muted-foreground ml-auto">
                        (Effective since: {simulatedPriceResult.effectiveDate} &bull;{" "}
                        {simulatedPriceResult.session || "Regular"})
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          <DialogFooter className="border-t pt-3 shrink-0">
            <Button variant="outline" size="sm" onClick={() => setIsPriceModalOpen(false)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Modal: Quick Edit Default Static Rate ──────────────────────────── */}
      <Dialog open={isDefaultRateModalOpen} onOpenChange={setIsDefaultRateModalOpen}>
        <DialogContent className="max-w-[420px] p-5">
          <DialogHeader className="border-b pb-2.5">
            <DialogTitle className="text-base font-bold flex items-center gap-2 text-foreground">
              <IndianRupee className="h-4 w-4 text-emerald-600" />
              Edit Default Rate: {selectedIngredientForDefaultRate?.name}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              This is the static baseline rate. If no dynamic date revision exists for a day, dispatch calculations consider this default rate.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-3">
            <div className="space-y-1.5">
              <Label htmlFor="defaultRateInputVal" className="text-xs font-semibold">
                Default Rate (₹) *
              </Label>
              <div className="relative">
                <span className="absolute left-2.5 top-2 text-xs font-semibold text-muted-foreground">₹</span>
                <Input
                  id="defaultRateInputVal"
                  type="number"
                  step="0.01"
                  placeholder="e.g. 40.00"
                  value={defaultRateInput}
                  onChange={(e) => setDefaultRateInput(e.target.value)}
                  className="h-9 text-xs pl-6 font-bold"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="defaultUnitInputVal" className="text-xs font-semibold">
                Rate Unit
              </Label>
              <select
                id="defaultUnitInputVal"
                value={defaultUnitInput}
                onChange={(e) => setDefaultUnitInput(e.target.value)}
                className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-xs shadow-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {ALL_RATE_UNITS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>

            {(isPackContainerUnit(defaultUnitInput) || Number(defaultPackQtyInput) > 0) && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5 space-y-2">
                <Label className="text-[11px] font-semibold text-emerald-900">
                  Pack Net Weight / Volume (per {defaultUnitInput})
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    type="number"
                    step="0.01"
                    placeholder="e.g. 230"
                    value={defaultPackQtyInput}
                    onChange={(e) => setDefaultPackQtyInput(e.target.value)}
                    className="h-8 text-xs bg-white"
                  />
                  <select
                    value={defaultPackUnitInput}
                    onChange={(e) => setDefaultPackUnitInput(e.target.value as PackNetUnit)}
                    className="w-full h-8 rounded-md border border-input bg-white px-2 text-xs"
                  >
                    <option value="Gm">Gm</option>
                    <option value="Kg">Kg</option>
                    <option value="Ml">Ml</option>
                    <option value="Ltr">Ltr</option>
                    <option value="Pcs">Pcs</option>
                  </select>
                </div>
                {(() => {
                  const norm = normalizePackRateToStandard(
                    Number(defaultRateInput || 0),
                    defaultUnitInput,
                    Number(defaultPackQtyInput || 0),
                    defaultPackUnitInput
                  )
                  return norm ? (
                    <p className="text-[11px] font-medium text-emerald-800">
                      Auto Dispatch Rate: <strong>₹{norm.perKgOrLtrPrice.toFixed(2)} / {norm.standardUnit}</strong>
                    </p>
                  ) : null
                })()}
              </div>
            )}
          </div>

          <DialogFooter className="border-t pt-3 flex items-center justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setIsDefaultRateModalOpen(false)
                if (selectedIngredientForDefaultRate) {
                  openPriceModal(selectedIngredientForDefaultRate)
                }
              }}
              className="text-xs text-blue-600 hover:text-blue-800 p-0 h-auto"
            >
              Manage Date Rates &rarr;
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setIsDefaultRateModalOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleSaveDefaultRate}
                disabled={isSavingDefaultRate}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold gap-1 text-xs"
              >
                {isSavingDefaultRate ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {isSavingDefaultRate ? "Saving..." : "Save Default Rate"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <IngredientsForm
        isOpen={isFormOpen}
        onClose={() => {
          setIsFormOpen(false)
          setEditingItem(null)
        }}
        onSubmit={editingItem ? handleEdit : handleAdd}
        editingItem={editingItem}
        loading={loading}
      />
    </div>
  )
}
