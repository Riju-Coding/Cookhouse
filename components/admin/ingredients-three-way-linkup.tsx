"use client"

import React, { useState, useEffect, useMemo, useCallback } from "react"
import {
  collection,
  getDocs,
  doc,
  writeBatch,
  serverTimestamp,
} from "firebase/firestore"
import { db } from "@/lib/firebase"
import { bestEffortMirror, legacyIamFetch } from "@/lib/legacy-iam-client"
import type { Ingredient, Supplier, Template } from "@/lib/firestore"
import type { SheetRateItem } from "@/lib/novRatesData"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Search,
  RefreshCw,
  Loader2,
  Link2,
  CheckCircle2,
  AlertCircle,
  ChefHat,
  FileSpreadsheet,
  Layers,
  Building2,
  ChevronLeft,
  ChevronRight,
  Plus,
  CheckCheck,
  Sparkles,
  ArrowRightLeft,
  Unlink,
  Eye,
  FileDown,
} from "lucide-react"
import { toast } from "@/hooks/use-toast"

export interface ThreeWaySheetMapping {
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

const THREE_WAY_EXPORT_COLUMNS = [
  { key: "sno", label: "S.No", group: "main", wch: 6 },
  { key: "mainName", label: "Main Software Ingredient", group: "main", wch: 30 },
  { key: "mainId", label: "Main Ingredient ID", group: "main", wch: 22 },
  { key: "mainTemplate", label: "Main Template", group: "main", wch: 18 },
  { key: "mainSupplier", label: "Main Supplier", group: "main", wch: 24 },
  { key: "mainRate", label: "Main Current Rate (INR)", group: "main", wch: 18 },
  { key: "mainUnit", label: "Main Unit", group: "main", wch: 10 },
  { key: "sqlNames", label: "Old SQL Item(s)", group: "sql", wch: 28 },
  { key: "sqlIds", label: "Old SQL ID(s)", group: "sql", wch: 14 },
  { key: "sqlUnits", label: "Old SQL Unit(s)", group: "sql", wch: 12 },
  { key: "sqlRecipeCount", label: "Old SQL Recipes Count", group: "sql", wch: 16 },
  { key: "sqlRecipeNames", label: "Old SQL Recipe Names", group: "sql", wch: 45 },
  { key: "storeNames", label: "Store Rate Item(s)", group: "store", wch: 30 },
  { key: "storeVendors", label: "Store Vendor(s)", group: "store", wch: 24 },
  { key: "storeRates", label: "Store Rate(s)", group: "store", wch: 18 },
  { key: "storeApplied", label: "Store 1 Nov Applied", group: "store", wch: 14 },
  { key: "linkStatus", label: "3-Way Status", group: "store", wch: 24 },
] as const

type ExportColKey = (typeof THREE_WAY_EXPORT_COLUMNS)[number]["key"]

interface SqlRecipeUsage {
  recipeId: string
  recipeName: string
  quantity: number
  unit: string
}

interface SqlItemGroup {
  key: string
  oldItemId: number
  oldItemName: string
  unit: string
  recipeIds: string[]
  sampleRecipes: string[]
  recipeUsages: SqlRecipeUsage[]
  ingredientId: string | null
  ingredientName: string | null
  templateId: string | null
  templateName: string | null
  isLinked: boolean
}

interface RecipeDocLite {
  id: string
  name: string
  ingredients: Array<{
    oldItemId: number
    oldItemName: string
    templateId: string | null
    templateName: string | null
    ingredientId: string | null
    ingredientName: string | null
    quantity: number
    unit: string
    confidence?: string
  }>
}

interface IngredientsThreeWayLinkupProps {
  isActiveTab: boolean
  ingredients: Ingredient[]
  templates: Template[]
  suppliers: Supplier[]
  sheetItems: SheetRateItem[]
  mappings: Record<string, ThreeWaySheetMapping>
  getMasterSupplierName: (master: Ingredient | null | undefined) => string
  onLinkStoreItemToMaster: (sheetItem: SheetRateItem, master: Ingredient, applyRateNow: boolean) => Promise<void>
  onUnlinkStoreItem?: (sheetItem: SheetRateItem) => Promise<void>
  /** Stock Excel names linked to a main ingredient (rate-mapping rows keyed stock__*). Read-only here. */
  stockNameLinks?: Array<{ key: string; name: string; masterId: string }>
}

const normTxt = (s: string) =>
  (s || "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\b(kg|pkt|pcs|pc|gm|g|box|bag|ltr|ml|fresh)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()

const scoreTextSimilarity = (a: string, b: string): number => {
  const na = normTxt(a)
  const nb = normTxt(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  if (na.includes(nb) || nb.includes(na)) return 0.85
  const ta = na.split(" ").filter((t) => t.length > 1)
  const tb = nb.split(" ").filter((t) => t.length > 1)
  if (ta.length === 0 || tb.length === 0) return 0
  const overlap = ta.filter((t) => tb.includes(t)).length
  return (2 * overlap) / (ta.length + tb.length)
}

export function IngredientsThreeWayLinkup({
  isActiveTab,
  ingredients,
  templates,
  suppliers,
  sheetItems,
  mappings,
  getMasterSupplierName,
  onLinkStoreItemToMaster,
  onUnlinkStoreItem,
  stockNameLinks = [],
}: IngredientsThreeWayLinkupProps) {
  const stockNamesByMasterId = useMemo(() => {
    const out = new Map<string, string[]>()
    for (const link of stockNameLinks) {
      const list = out.get(link.masterId) || []
      list.push(link.name)
      out.set(link.masterId, list)
    }
    return out
  }, [stockNameLinks])
  const [recipes, setRecipes] = useState<RecipeDocLite[]>([])
  const [loadingSql, setLoadingSql] = useState(false)
  const [hasLoadedSql, setHasLoadedSql] = useState(false)

  // Sub-views & filters
  const [viewMode, setViewMode] = useState<"unified" | "unlinked_sql">("unified")
  const [statusFilter, setStatusFilter] = useState<
    "ALL" | "ALL_THREE" | "MISSING_SQL" | "MISSING_STORE" | "UNLINKED_BOTH"
  >("ALL")
  const [searchQuery, setSearchQuery] = useState("")
  const [page, setPage] = useState(1)
  const pageSize = 25

  // Modal: Link Old SQL Item <-> Main Ingredient
  const [sqlModalOpen, setSqlModalOpen] = useState(false)
  const [sqlModalMode, setSqlModalMode] = useState<"pick_sql_for_master" | "pick_master_for_sql">("pick_sql_for_master")
  const [targetMasterForSql, setTargetMasterForSql] = useState<Ingredient | null>(null)
  const [targetSqlGroup, setTargetSqlGroup] = useState<SqlItemGroup | null>(null)
  const [sqlModalSearch, setSqlModalSearch] = useState("")
  const [savingSqlLink, setSavingSqlLink] = useState(false)

  // Modal: Link Store Rate Item <-> Main Ingredient
  const [storeModalOpen, setStoreModalOpen] = useState(false)
  const [storeModalMode, setStoreModalMode] = useState<"pick_store_for_master" | "pick_master_for_store">("pick_store_for_master")
  const [targetMasterForStore, setTargetMasterForStore] = useState<Ingredient | null>(null)
  const [targetSheetItemForStore, setTargetSheetItemForStore] = useState<SheetRateItem | null>(null)
  const [selectedStoreItem, setSelectedStoreItem] = useState<SheetRateItem | null>(null)
  const [selectedMasterForStore, setSelectedMasterForStore] = useState<Ingredient | null>(null)
  const [storeModalSearch, setStoreModalSearch] = useState("")
  const [savingStoreAction, setSavingStoreAction] = useState<"match" | "apply" | "unlink" | null>(null)
  const savingStoreLink = savingStoreAction !== null

  // Modal: View All Recipes Using an Old SQL Item
  const [recipeListModalGroup, setRecipeListModalGroup] = useState<SqlItemGroup | null>(null)
  const [recipeListSearch, setRecipeListSearch] = useState("")
  const [exportModalOpen, setExportModalOpen] = useState(false)
  const [selectedExportCols, setSelectedExportCols] = useState<ExportColKey[]>(() =>
    THREE_WAY_EXPORT_COLUMNS.map((c) => c.key)
  )
  const [includeExtraExportSheets, setIncludeExtraExportSheets] = useState(true)
  const [exportFilteredOnly, setExportFilteredOnly] = useState(false)
  const [exportingXlsx, setExportingXlsx] = useState(false)

  const openRecipeListModal = (group: SqlItemGroup) => {
    setRecipeListSearch("")
    setRecipeListModalGroup(group)
  }

  const toggleExportColumn = (key: ExportColKey) => {
    setSelectedExportCols((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    )
  }

  const toggleExportGroup = (group: "main" | "sql" | "store") => {
    const groupKeys = THREE_WAY_EXPORT_COLUMNS.filter((c) => c.group === group).map((c) => c.key)
    const allSelected = groupKeys.every((k) => selectedExportCols.includes(k))
    setSelectedExportCols((prev) =>
      allSelected
        ? prev.filter((k) => !groupKeys.includes(k))
        : Array.from(new Set([...prev, ...groupKeys]))
    )
  }

  const truncateExcelCell = (val: string, maxLen = 32000) =>
    val.length > maxLen ? `${val.slice(0, maxLen - 3)}...` : val

  const handleDownloadThreeWayXlsx = async () => {
    const activeCols = THREE_WAY_EXPORT_COLUMNS.filter((c) => selectedExportCols.includes(c.key))
    if (activeCols.length === 0) {
      toast({
        title: "Select At Least One Column",
        description: "Please select one or more columns before downloading.",
        variant: "destructive",
      })
      return
    }

    setExportingXlsx(true)
    try {
      const XLSX = await import("xlsx")
      const templateNameMap = new Map(templates.map((t) => [t.id, t.name]))

      const hasActiveFilter = viewMode === "unified" && (statusFilter !== "ALL" || Boolean(searchQuery.trim()))
      const rowsToExport = hasActiveFilter && exportFilteredOnly ? filteredUnifiedRows : unifiedRows

      const linkupRows = rowsToExport.map((row, idx) => {
        const templateName = row.master.templateId ? templateNameMap.get(row.master.templateId) || "" : ""
        const uniqueRecipes = new Map<string, string>()
        for (const sq of row.sqlLinks) {
          for (const usage of sq.recipeUsages) {
            if (!uniqueRecipes.has(usage.recipeId)) {
              uniqueRecipes.set(usage.recipeId, usage.recipeName)
            }
          }
        }
        const statusLabel = row.isAllThree
          ? "3/3 Fully Linked"
          : row.hasStore && !row.hasSql
          ? "2/3 Has Rate, No SQL"
          : row.hasSql && !row.hasStore
          ? "2/3 Has SQL, No Rate"
          : "1/3 Main Only (Unlinked)"

        const valueMap: Record<ExportColKey, string | number> = {
          sno: idx + 1,
          mainName: row.master.name,
          mainId: row.master.id,
          mainTemplate: templateName,
          mainSupplier: row.supplierName,
          mainRate: Number(row.master.price ?? row.master.rate ?? 0),
          mainUnit: row.master.priceUnit || row.master.u1 || "Kg",
          sqlNames: row.sqlLinks.map((s) => s.oldItemName).join(" | "),
          sqlIds: row.sqlLinks.map((s) => (s.oldItemId > 0 ? `#${s.oldItemId}` : "N/A")).join(" | "),
          sqlUnits: row.sqlLinks.map((s) => s.unit).join(" | "),
          sqlRecipeCount: uniqueRecipes.size,
          sqlRecipeNames: truncateExcelCell(Array.from(uniqueRecipes.values()).join(", ")),
          storeNames: row.storeLinks.map((st) => st.sheetItem.itemName).join(" | "),
          storeVendors: row.storeLinks
            .map((st) => st.sheetItem.supplier || "")
            .filter(Boolean)
            .join(" | "),
          storeRates: row.storeLinks
            .map((st) => `₹${st.sheetItem.rate}/${st.sheetItem.unit || "Kg"}`)
            .join(" | "),
          storeApplied:
            row.storeLinks.length === 0
              ? "N/A"
              : row.storeLinks.some((st) => st.mapping.applied)
              ? "Yes"
              : "No",
          linkStatus: statusLabel,
        }

        const outRow: Record<string, string | number> = {}
        for (const col of activeCols) {
          outRow[col.label] = valueMap[col.key]
        }
        return outRow
      })

      const wb = XLSX.utils.book_new()
      const wsLinkup = XLSX.utils.json_to_sheet(
        linkupRows.length > 0 ? linkupRows : [{ Info: "No 3-Way Linkup rows matched selection." }]
      )
      wsLinkup["!cols"] = activeCols.map((c) => ({ wch: c.wch }))
      XLSX.utils.book_append_sheet(wb, wsLinkup, "3-Way Linkup")

      let extraSummaryMsg = ""
      if (includeExtraExportSheets) {
        const unlinkedSqlRows = unlinkedSqlGroups.map((g, idx) => ({
          "S.No": idx + 1,
          "Old SQL Item": g.oldItemName,
          "SQL Item ID": g.oldItemId > 0 ? g.oldItemId : "N/A",
          "Unit": g.unit,
          "Used In Recipes Count": g.recipeIds.length,
          "Recipe Names": truncateExcelCell(g.recipeUsages.map((u) => u.recipeName).join(", ")),
        }))

        const unlinkedStoreRows = sheetItems
          .filter((item) => {
            const m = mappings[item.id]
            return !m || !m.masterId || m.status === "UNMATCHED" || m.status === "NO_MATCH"
          })
          .map((item, idx) => {
            const m = mappings[item.id]
            return {
              "S.No": idx + 1,
              "Sheet S.No": item.sNo,
              "Store Item Name": item.itemName,
              "Category": item.category || "",
              "Vendor / Supplier": item.supplier || "",
              "Rate (INR)": Number(item.rate || 0),
              "Unit": item.unit || "Kg",
              "Mapping Status": m?.status || "UNMATCHED",
            }
          })

        const summaryRows = [
          { Metric: "Total Main Software Ingredients", Count: kpis.totalMasters },
          { Metric: "3/3 Fully Linked", Count: kpis.allThree },
          { Metric: "2/3 Has Rate, No SQL", Count: kpis.missingSql },
          { Metric: "2/3 Has SQL, No Rate", Count: kpis.missingStore },
          { Metric: "1/3 Main Only (Unlinked Both)", Count: kpis.unlinkedBoth },
          { Metric: "Unlinked Old SQL Items", Count: unlinkedSqlRows.length },
          { Metric: "Unlinked Store Rate Items", Count: unlinkedStoreRows.length },
          { Metric: "Selected Columns Exported", Count: activeCols.map((c) => c.label).join(", ") },
          { Metric: "Rows Exported in 3-Way Sheet", Count: linkupRows.length },
          { Metric: "Exported At", Count: new Date().toISOString() },
        ]

        const wsUnlinkedSql = XLSX.utils.json_to_sheet(
          unlinkedSqlRows.length > 0 ? unlinkedSqlRows : [{ Info: "All Old SQL items are linked." }]
        )
        wsUnlinkedSql["!cols"] = [
          { wch: 6 },
          { wch: 30 },
          { wch: 12 },
          { wch: 10 },
          { wch: 16 },
          { wch: 50 },
        ]
        XLSX.utils.book_append_sheet(wb, wsUnlinkedSql, "Unlinked Old SQL")

        const wsUnlinkedStore = XLSX.utils.json_to_sheet(
          unlinkedStoreRows.length > 0 ? unlinkedStoreRows : [{ Info: "All Store Rate items are linked." }]
        )
        wsUnlinkedStore["!cols"] = [
          { wch: 6 },
          { wch: 10 },
          { wch: 32 },
          { wch: 18 },
          { wch: 24 },
          { wch: 12 },
          { wch: 10 },
          { wch: 16 },
        ]
        XLSX.utils.book_append_sheet(wb, wsUnlinkedStore, "Unlinked Store Items")

        const wsSummary = XLSX.utils.json_to_sheet(summaryRows)
        wsSummary["!cols"] = [{ wch: 34 }, { wch: 40 }]
        XLSX.utils.book_append_sheet(wb, wsSummary, "Summary")

        extraSummaryMsg = ` + ${unlinkedSqlRows.length} Unlinked SQL + ${unlinkedStoreRows.length} Unlinked Store`
      }

      const dateSuffix = new Date().toISOString().split("T")[0]
      const filename = `3Way_Ingredient_Linkup_${dateSuffix}.xlsx`
      XLSX.writeFile(wb, filename)

      setExportModalOpen(false)
      toast({
        title: "3-Way Linkup XLSX Downloaded",
        description: `Exported ${linkupRows.length} rows (${activeCols.length} selected columns${extraSummaryMsg}) to ${filename}.`,
      })
    } catch (err: any) {
      console.error("Failed exporting 3-way linkup XLSX:", err)
      toast({
        title: "Export Failed",
        description: err?.message || "Could not generate 3-Way Linkup Excel file.",
        variant: "destructive",
      })
    } finally {
      setExportingXlsx(false)
    }
  }

  const loadSqlRecipes = useCallback(async () => {
    try {
      setLoadingSql(true)
      let list: RecipeDocLite[] = []
      try {
        const res = await legacyIamFetch<{ items: any[] }>("/api/v1/erp/legacy/recipes?source=recipeMaster")
        list = (res?.items || []).map((data) => ({
          id: data.id,
          name: data.name || "",
          ingredients: Array.isArray(data.ingredients) ? data.ingredients : [],
        }))
      } catch {
        const snap = await getDocs(collection(db, "recipeMaster"))
        list = snap.docs.map((d) => {
          const data = d.data()
          return {
            id: d.id,
            name: data.name || "",
            ingredients: Array.isArray(data.ingredients) ? data.ingredients : [],
          }
        })
      }
      setRecipes(list)
      setHasLoadedSql(true)
    } catch (err: any) {
      console.error("Failed loading recipeMaster:", err)
      toast({
        title: "Error Loading SQL Items",
        description: err?.message || "Could not load recipeMaster collection.",
        variant: "destructive",
      })
    } finally {
      setLoadingSql(false)
    }
  }, [])

  useEffect(() => {
    if (isActiveTab && !hasLoadedSql && !loadingSql) {
      loadSqlRecipes()
    }
  }, [isActiveTab, hasLoadedSql, loadingSql, loadSqlRecipes])

  // Build Old SQL item groups from recipeMaster
  const { sqlGroups, sqlByMasterId, unlinkedSqlGroups } = useMemo(() => {
    const groupMap = new Map<string, SqlItemGroup>()

    for (const r of recipes) {
      for (const ing of r.ingredients) {
        const rawName = (ing.oldItemName || "").trim()
        const oldId = Number(ing.oldItemId || 0)
        if (!rawName && !oldId) continue

        const key = oldId > 0 ? `id_${oldId}` : `name_${rawName.toLowerCase()}`
        let g = groupMap.get(key)
        if (!g) {
          g = {
            key,
            oldItemId: oldId,
            oldItemName: rawName || `Item #${oldId}`,
            unit: ing.unit || "Kg",
            recipeIds: [],
            sampleRecipes: [],
            recipeUsages: [],
            ingredientId: ing.ingredientId || null,
            ingredientName: ing.ingredientName || null,
            templateId: ing.templateId || null,
            templateName: ing.templateName || null,
            isLinked: Boolean(ing.ingredientId),
          }
          groupMap.set(key, g)
        }
        if (!g.recipeIds.includes(r.id)) {
          g.recipeIds.push(r.id)
          if (g.sampleRecipes.length < 4 && r.name) {
            g.sampleRecipes.push(r.name)
          }
          g.recipeUsages.push({
            recipeId: r.id,
            recipeName: r.name || r.id,
            quantity: Number(ing.quantity || 0),
            unit: ing.unit || g.unit || "Kg",
          })
        }
        if (ing.ingredientId && !g.ingredientId) {
          g.ingredientId = ing.ingredientId
          g.ingredientName = ing.ingredientName || null
          g.templateId = ing.templateId || null
          g.templateName = ing.templateName || null
          g.isLinked = true
        }
      }
    }

    const allGroups = Array.from(groupMap.values())
      .map((g) => ({
        ...g,
        recipeUsages: [...g.recipeUsages].sort((a, b) => a.recipeName.localeCompare(b.recipeName)),
      }))
      .sort((a, b) => b.recipeIds.length - a.recipeIds.length)
    const byMaster = new Map<string, SqlItemGroup[]>()
    const unlinked: SqlItemGroup[] = []

    for (const g of allGroups) {
      if (g.isLinked && g.ingredientId) {
        const arr = byMaster.get(g.ingredientId) || []
        arr.push(g)
        byMaster.set(g.ingredientId, arr)
      } else {
        unlinked.push(g)
      }
    }

    return { sqlGroups: allGroups, sqlByMasterId: byMaster, unlinkedSqlGroups: unlinked }
  }, [recipes])

  // Build Store Rate items lookup by masterId
  const storeByMasterId = useMemo(() => {
    const map = new Map<string, Array<{ sheetItem: SheetRateItem; mapping: ThreeWaySheetMapping }>>()
    for (const sItem of sheetItems) {
      const m = mappings[sItem.id]
      if (m && m.masterId && m.status !== "NO_MATCH") {
        const arr = map.get(m.masterId) || []
        arr.push({ sheetItem: sItem, mapping: m })
        map.set(m.masterId, arr)
      }
    }
    return map
  }, [sheetItems, mappings])

  // Unified 3-way rows (one per Main Software Ingredient)
  const unifiedRows = useMemo(() => {
    return ingredients.map((master) => {
      const sqlLinks = sqlByMasterId.get(master.id) || []
      const storeLinks = storeByMasterId.get(master.id) || []
      const hasSql = sqlLinks.length > 0
      const hasStore = storeLinks.length > 0
      return {
        master,
        supplierName: getMasterSupplierName(master),
        sqlLinks,
        storeLinks,
        hasSql,
        hasStore,
        isAllThree: hasSql && hasStore,
      }
    })
  }, [ingredients, sqlByMasterId, storeByMasterId, getMasterSupplierName])

  // KPI metrics
  const kpis = useMemo(() => {
    let allThree = 0
    let missingSql = 0
    let missingStore = 0
    let unlinkedBoth = 0
    for (const row of unifiedRows) {
      if (row.isAllThree) allThree++
      else if (row.hasStore && !row.hasSql) missingSql++
      else if (row.hasSql && !row.hasStore) missingStore++
      else unlinkedBoth++
    }
    return {
      totalMasters: unifiedRows.length,
      allThree,
      missingSql,
      missingStore,
      unlinkedBoth,
      totalSqlUnique: sqlGroups.length,
      unlinkedSqlCount: unlinkedSqlGroups.length,
    }
  }, [unifiedRows, sqlGroups.length, unlinkedSqlGroups.length])

  // Filtered Unified Rows
  const filteredUnifiedRows = useMemo(() => {
    const q = searchQuery.toLowerCase().trim()
    return unifiedRows.filter((row) => {
      if (statusFilter === "ALL_THREE" && !row.isAllThree) return false
      if (statusFilter === "MISSING_SQL" && !(row.hasStore && !row.hasSql)) return false
      if (statusFilter === "MISSING_STORE" && !(row.hasSql && !row.hasStore)) return false
      if (statusFilter === "UNLINKED_BOTH" && (row.hasSql || row.hasStore)) return false

      if (q) {
        const matchMain = row.master.name.toLowerCase().includes(q)
        const matchSupp = row.supplierName.toLowerCase().includes(q)
        const matchSql = row.sqlLinks.some((s) => s.oldItemName.toLowerCase().includes(q))
        const matchStore = row.storeLinks.some(
          (st) =>
            st.sheetItem.itemName.toLowerCase().includes(q) ||
            (st.sheetItem.supplier || "").toLowerCase().includes(q)
        )
        return matchMain || matchSupp || matchSql || matchStore
      }
      return true
    })
  }, [unifiedRows, statusFilter, searchQuery])

  // Filtered Unlinked SQL Rows
  const filteredUnlinkedSql = useMemo(() => {
    const q = searchQuery.toLowerCase().trim()
    if (!q) return unlinkedSqlGroups
    return unlinkedSqlGroups.filter(
      (g) =>
        g.oldItemName.toLowerCase().includes(q) ||
        g.sampleRecipes.some((r) => r.toLowerCase().includes(q))
    )
  }, [unlinkedSqlGroups, searchQuery])

  useEffect(() => {
    setPage(1)
  }, [viewMode, statusFilter, searchQuery])

  const activeListLength = viewMode === "unified" ? filteredUnifiedRows.length : filteredUnlinkedSql.length
  const totalPages = Math.ceil(activeListLength / pageSize) || 1
  const paginatedUnified = filteredUnifiedRows.slice((page - 1) * pageSize, page * pageSize)
  const paginatedUnlinkedSql = filteredUnlinkedSql.slice((page - 1) * pageSize, page * pageSize)

  const matchesSqlGroup = (ing: RecipeDocLite["ingredients"][0], sqlGroup: SqlItemGroup) => {
    const targetOldId = Number(sqlGroup.oldItemId || 0)
    const targetOldNameLower = sqlGroup.oldItemName.trim().toLowerCase()
    if (targetOldId > 0 && Number(ing.oldItemId || 0) === targetOldId) return true
    if (ing.oldItemName && ing.oldItemName.trim().toLowerCase() === targetOldNameLower) return true
    return false
  }

  const stripUndefinedFields = <T extends Record<string, any>>(obj: T): T => {
    const out: Record<string, any> = {}
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) out[k] = v
    }
    return out as T
  }

  const commitRecipeBatchesWithBoundedWait = async (
    matchingRecipes: RecipeDocLite[],
    mapIng: (ing: RecipeDocLite["ingredients"][0]) => RecipeDocLite["ingredients"][0],
    label: string,
    _timeoutMs = 2500
  ): Promise<"synced" | "background"> => {
    const updates = matchingRecipes.map((r) => ({
      id: r.id,
      sourceCollection: "recipeMaster" as const,
      data: {
        ingredients: r.ingredients.map((ing) => stripUndefinedFields(mapIng(ing))),
      },
    }))

    await legacyIamFetch("/api/v1/erp/legacy/recipes", {
      method: "PATCH",
      body: JSON.stringify({ updates }),
    })

    const CHUNK_SIZE = 400
    void bestEffortMirror(async () => {
      for (let i = 0; i < matchingRecipes.length; i += CHUNK_SIZE) {
        const chunk = matchingRecipes.slice(i, i + CHUNK_SIZE)
        const batch = writeBatch(db)
        chunk.forEach((r) => {
          const updatedIngs = r.ingredients.map((ing) => stripUndefinedFields(mapIng(ing)))
          batch.update(doc(db, "recipeMaster", r.id), {
            ingredients: updatedIngs,
            updatedAt: serverTimestamp(),
          })
        })
        await batch.commit()
      }
    }).catch((bgErr: any) => {
      console.warn(`Background recipeMaster Firestore mirror notice (${label}):`, bgErr)
    })

    return "synced"
  }

  // Save Link: Old SQL Item -> Main Ingredient across all recipes in recipeMaster
  const handleSaveSqlToMasterLink = async (sqlGroup: SqlItemGroup, master: Ingredient) => {
    setSavingSqlLink(true)
    try {
      const tpl = templates.find((t) => t.id === master.templateId)
      const templateName = tpl?.name || ""

      const isMatch = (ing: RecipeDocLite["ingredients"][0]) => matchesSqlGroup(ing, sqlGroup)

      const matchingRecipes = recipes.filter((r) => r.ingredients.some(isMatch))
      if (matchingRecipes.length === 0) {
        toast({ title: "Notice", description: "No recipes matched this SQL item." })
        setSavingSqlLink(false)
        setSqlModalOpen(false)
        setTargetMasterForSql(null)
        setTargetSqlGroup(null)
        return
      }

      const mapLinkedIng = (ing: RecipeDocLite["ingredients"][0]) =>
        isMatch(ing)
          ? {
              ...ing,
              templateId: master.templateId || "",
              templateName,
              ingredientId: master.id,
              ingredientName: master.name,
              unit: master.priceUnit || master.u1 || ing.unit || "Kg",
              confidence: "high",
            }
          : ing

      const syncMode = await commitRecipeBatchesWithBoundedWait(
        matchingRecipes,
        mapLinkedIng,
        `Link "${sqlGroup.oldItemName}"`
      )

      // Update local state
      setRecipes((prev) =>
        prev.map((r) => {
          if (!r.ingredients.some(isMatch)) return r
          return {
            ...r,
            ingredients: r.ingredients.map(mapLinkedIng),
          }
        })
      )

      setSavingSqlLink(false)
      setSqlModalOpen(false)
      setTargetMasterForSql(null)
      setTargetSqlGroup(null)
      toast({
        title: "Old SQL Item Linked!",
        description:
          syncMode === "background"
            ? `"${sqlGroup.oldItemName}" moved to "${master.name}" (${matchingRecipes.length} recipes — syncing to cloud in background).`
            : `"${sqlGroup.oldItemName}" linked to "${master.name}" across ${matchingRecipes.length} recipe(s).`,
      })
    } catch (err: any) {
      console.error("Failed linking SQL item:", err)
      toast({
        title: "Link Error",
        description: err?.message || "Failed to update recipeMaster.",
        variant: "destructive",
      })
    } finally {
      setSavingSqlLink(false)
    }
  }

  const executeStoreModalLink = async (
    sheetItem: SheetRateItem,
    master: Ingredient,
    applyRateNow: boolean
  ) => {
    setSavingStoreAction(applyRateNow ? "apply" : "match")
    try {
      await onLinkStoreItemToMaster(sheetItem, master, applyRateNow)
      setSavingStoreAction(null)
      setStoreModalOpen(false)
      setSelectedMasterForStore(null)
      setSelectedStoreItem(null)
      setTargetMasterForStore(null)
      setTargetSheetItemForStore(null)
    } catch (err: any) {
      console.error("Failed linking Store item:", err)
      toast({
        title: "Store Link Error",
        description: err?.message || "Failed to link store rate item.",
        variant: "destructive",
      })
    } finally {
      setSavingStoreAction(null)
    }
  }

  const handleUnlinkStoreClick = async (sheetItem: SheetRateItem) => {
    if (!onUnlinkStoreItem) return
    setSavingStoreAction("unlink")
    try {
      await onUnlinkStoreItem(sheetItem)
    } catch (err: any) {
      console.error("Failed unlinking Store item:", err)
      toast({
        title: "Unlink Error",
        description: err?.message || "Failed to unlink store rate item.",
        variant: "destructive",
      })
    } finally {
      setSavingStoreAction(null)
    }
  }

  // Unlink Old SQL Item from its assigned Main Ingredient across recipes
  const handleUnlinkSqlFromMaster = async (sqlGroup: SqlItemGroup) => {
    setSavingSqlLink(true)
    try {
      const isMatch = (ing: RecipeDocLite["ingredients"][0]) => matchesSqlGroup(ing, sqlGroup)
      const matchingRecipes = recipes.filter((r) => r.ingredients.some(isMatch))
      const mapUnlinkedIng = (ing: RecipeDocLite["ingredients"][0]) =>
        isMatch(ing)
          ? {
              ...ing,
              templateId: null,
              templateName: null,
              ingredientId: null,
              ingredientName: null,
            }
          : ing

      const syncMode = await commitRecipeBatchesWithBoundedWait(
        matchingRecipes,
        mapUnlinkedIng,
        `Unlink "${sqlGroup.oldItemName}"`
      )

      setRecipes((prev) =>
        prev.map((r) => {
          if (!r.ingredients.some(isMatch)) return r
          return {
            ...r,
            ingredients: r.ingredients.map(mapUnlinkedIng),
          }
        })
      )
      setSavingSqlLink(false)
      toast({
        title: "Old SQL Item Unlinked",
        description:
          syncMode === "background"
            ? `"${sqlGroup.oldItemName}" unlinked locally (${matchingRecipes.length} recipes — syncing to cloud in background).`
            : `"${sqlGroup.oldItemName}" unlinked across ${matchingRecipes.length} recipe(s).`,
      })
    } catch (err: any) {
      toast({
        title: "Unlink Error",
        description: err?.message || "Failed to unlink SQL item.",
        variant: "destructive",
      })
    } finally {
      setSavingSqlLink(false)
    }
  }

  // Modal candidate lists
  const sqlCandidatesForMaster = useMemo(() => {
    if (!sqlModalOpen || sqlModalMode !== "pick_sql_for_master" || !targetMasterForSql) return []
    const q = sqlModalSearch.toLowerCase().trim()
    return sqlGroups
      .filter((g) => {
        if (q) {
          return (
            g.oldItemName.toLowerCase().includes(q) ||
            g.sampleRecipes.some((r) => r.toLowerCase().includes(q))
          )
        }
        return true
      })
      .map((g) => ({
        group: g,
        score: scoreTextSimilarity(targetMasterForSql.name, g.oldItemName) + (g.isLinked ? -0.1 : 0.2),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 60)
  }, [sqlModalOpen, sqlModalMode, targetMasterForSql, sqlGroups, sqlModalSearch])

  const masterCandidatesForSql = useMemo(() => {
    if (!sqlModalOpen || sqlModalMode !== "pick_master_for_sql" || !targetSqlGroup) return []
    const q = sqlModalSearch.toLowerCase().trim()
    return ingredients
      .filter((m) => {
        if (!q) return true
        const supp = getMasterSupplierName(m).toLowerCase()
        const storeNames = (storeByMasterId.get(m.id) || [])
          .map((s) => s.sheetItem.itemName.toLowerCase())
          .join(" ")
        return m.name.toLowerCase().includes(q) || supp.includes(q) || storeNames.includes(q)
      })
      .map((m) => ({
        master: m,
        score: scoreTextSimilarity(targetSqlGroup.oldItemName, m.name),
        storeLinks: storeByMasterId.get(m.id) || [],
        supplierName: getMasterSupplierName(m),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 60)
  }, [sqlModalOpen, sqlModalMode, targetSqlGroup, ingredients, sqlModalSearch, storeByMasterId, getMasterSupplierName])

  const storeCandidatesForMaster = useMemo(() => {
    if (!storeModalOpen || storeModalMode !== "pick_store_for_master" || !targetMasterForStore) return []
    const q = storeModalSearch.toLowerCase().trim()
    const sqlNames = (sqlByMasterId.get(targetMasterForStore.id) || []).map((s) => s.oldItemName)
    return sheetItems
      .filter((s) => {
        if (!q) return true
        return (
          s.itemName.toLowerCase().includes(q) ||
          (s.supplier || "").toLowerCase().includes(q) ||
          (s.category || "").toLowerCase().includes(q)
        )
      })
      .map((s) => {
        const m = mappings[s.id]
        const simMain = scoreTextSimilarity(targetMasterForStore.name, s.itemName)
        const simSql = sqlNames.reduce((mx, sn) => Math.max(mx, scoreTextSimilarity(sn, s.itemName)), 0)
        const bestSim = Math.max(simMain, simSql) + (m?.status === "UNMATCHED" ? 0.15 : 0)
        return { item: s, mapping: m, score: bestSim }
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 60)
  }, [storeModalOpen, storeModalMode, targetMasterForStore, sheetItems, storeModalSearch, mappings, sqlByMasterId])

  const masterCandidatesForStore = useMemo(() => {
    if (!storeModalOpen || storeModalMode !== "pick_master_for_store" || !targetSheetItemForStore) return []
    const q = storeModalSearch.toLowerCase().trim()
    return ingredients
      .filter((m) => {
        if (!q) return true
        const supp = getMasterSupplierName(m).toLowerCase()
        const sqlNames = (sqlByMasterId.get(m.id) || []).map((s) => s.oldItemName.toLowerCase()).join(" ")
        return m.name.toLowerCase().includes(q) || supp.includes(q) || sqlNames.includes(q)
      })
      .map((m) => ({
        master: m,
        score: scoreTextSimilarity(targetSheetItemForStore.itemName, m.name),
        sqlLinks: sqlByMasterId.get(m.id) || [],
        supplierName: getMasterSupplierName(m),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 60)
  }, [storeModalOpen, storeModalMode, targetSheetItemForStore, ingredients, storeModalSearch, sqlByMasterId, getMasterSupplierName])

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-indigo-50 via-purple-50 to-emerald-50 border-2 border-indigo-200 rounded-xl p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Link2 className="h-5 w-5 text-indigo-600" />
              <span>3-Way Data Linkup Hub (Old SQL &harr; Main Ingredients &harr; Store Rate List)</span>
            </h3>
            <p className="text-xs text-slate-600 mt-1">
              View all 3 copies of your data side by side and bridge any missing link between Old SQL Recipe Items, Main Software Ingredients, and Store Rate List Items.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setExportFilteredOnly(viewMode === "unified" && (statusFilter !== "ALL" || Boolean(searchQuery.trim())))
                setExportModalOpen(true)
              }}
              disabled={exportingXlsx || ingredients.length === 0}
              className="h-8 text-xs font-semibold bg-white border-emerald-300 text-emerald-800 hover:bg-emerald-50 shrink-0"
              title="Select columns and download Main Software Ingredients, Old SQL, and Store Rate List data in XLSX"
            >
              {exportingXlsx ? (
                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
              ) : (
                <FileDown className="h-3.5 w-3.5 mr-1.5" />
              )}
              Download XLSX
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={loadSqlRecipes}
              disabled={loadingSql}
              className="h-8 text-xs font-semibold bg-white border-indigo-300 text-indigo-800 hover:bg-indigo-50 shrink-0"
            >
              {loadingSql ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />}
              Refresh SQL Recipes ({recipes.length})
            </Button>
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Card
          onClick={() => { setViewMode("unified"); setStatusFilter("ALL") }}
          className={`cursor-pointer transition-all hover:shadow-md ${viewMode === "unified" && statusFilter === "ALL" ? "ring-2 ring-slate-800" : ""}`}
        >
          <CardContent className="p-3.5">
            <div className="text-[11px] font-bold uppercase text-slate-500">Main Hub Items</div>
            <div className="text-2xl font-black text-slate-900 mt-0.5">{kpis.totalMasters}</div>
            <div className="text-[11px] text-slate-500">ERP / Main Ingredients</div>
          </CardContent>
        </Card>

        <Card
          onClick={() => { setViewMode("unified"); setStatusFilter("ALL_THREE") }}
          className={`cursor-pointer transition-all hover:shadow-md ${viewMode === "unified" && statusFilter === "ALL_THREE" ? "ring-2 ring-emerald-600 bg-emerald-50/40" : ""}`}
        >
          <CardContent className="p-3.5">
            <div className="text-[11px] font-bold uppercase text-emerald-700">All 3 Linked</div>
            <div className="text-2xl font-black text-emerald-700 mt-0.5">{kpis.allThree}</div>
            <div className="text-[11px] text-emerald-600">Ready for Toggled Report</div>
          </CardContent>
        </Card>

        <Card
          onClick={() => { setViewMode("unified"); setStatusFilter("MISSING_SQL") }}
          className={`cursor-pointer transition-all hover:shadow-md ${viewMode === "unified" && statusFilter === "MISSING_SQL" ? "ring-2 ring-purple-600 bg-purple-50/40" : ""}`}
        >
          <CardContent className="p-3.5">
            <div className="text-[11px] font-bold uppercase text-purple-700">Has Rate, No SQL</div>
            <div className="text-2xl font-black text-purple-700 mt-0.5">{kpis.missingSql}</div>
            <div className="text-[11px] text-purple-600">Needs Old SQL Link</div>
          </CardContent>
        </Card>

        <Card
          onClick={() => { setViewMode("unified"); setStatusFilter("MISSING_STORE") }}
          className={`cursor-pointer transition-all hover:shadow-md ${viewMode === "unified" && statusFilter === "MISSING_STORE" ? "ring-2 ring-amber-600 bg-amber-50/40" : ""}`}
        >
          <CardContent className="p-3.5">
            <div className="text-[11px] font-bold uppercase text-amber-700">Has SQL, No Rate</div>
            <div className="text-2xl font-black text-amber-700 mt-0.5">{kpis.missingStore}</div>
            <div className="text-[11px] text-amber-600">Needs Store Rate Link</div>
          </CardContent>
        </Card>

        <Card
          onClick={() => setViewMode("unlinked_sql")}
          className={`cursor-pointer transition-all hover:shadow-md ${viewMode === "unlinked_sql" ? "ring-2 ring-rose-600 bg-rose-50/40" : ""}`}
        >
          <CardContent className="p-3.5">
            <div className="text-[11px] font-bold uppercase text-rose-700">Unlinked Old SQL</div>
            <div className="text-2xl font-black text-rose-700 mt-0.5">{loadingSql ? "..." : kpis.unlinkedSqlCount}</div>
            <div className="text-[11px] text-rose-600">Out of {kpis.totalSqlUnique} SQL items</div>
          </CardContent>
        </Card>
      </div>

      {/* Controls & View Switcher */}
      <Card>
        <CardHeader className="pb-3 border-b bg-slate-50/50">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                size="sm"
                variant={viewMode === "unified" ? "default" : "outline"}
                onClick={() => setViewMode("unified")}
                className="h-8 text-xs font-bold gap-1.5"
              >
                <Layers className="h-3.5 w-3.5" />
                Side-by-Side 3-Way Table ({filteredUnifiedRows.length})
              </Button>
              <Button
                size="sm"
                variant={viewMode === "unlinked_sql" ? "default" : "outline"}
                onClick={() => setViewMode("unlinked_sql")}
                className={`h-8 text-xs font-bold gap-1.5 ${viewMode === "unlinked_sql" ? "bg-rose-600 hover:bg-rose-700" : "border-rose-200 text-rose-700 hover:bg-rose-50"}`}
              >
                <ChefHat className="h-3.5 w-3.5" />
                Unlinked Old SQL Items ({unlinkedSqlGroups.length})
              </Button>
            </div>

            <div className="relative w-full md:w-80">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search Main, Old SQL, Store Item, or Supplier..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8 h-9 text-xs bg-white"
              />
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {loadingSql && !hasLoadedSql ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-500">
              <Loader2 className="h-7 w-7 animate-spin text-indigo-600" />
              <p className="text-xs font-medium">Loading RecipeMaster SQL items to build 3-way linkups...</p>
            </div>
          ) : viewMode === "unified" ? (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-slate-50">
                    <TableHead className="w-[28%] font-bold text-xs text-slate-800">
                      3. Main Software Ingredient (Hub)
                    </TableHead>
                    <TableHead className="w-[33%] font-bold text-xs text-purple-900">
                      1. Old SQL Recipe Item(s) (Bheem / Billing)
                    </TableHead>
                    <TableHead className="w-[33%] font-bold text-xs text-emerald-900">
                      2. Company Store Rate List (01 Nov Sheet)
                    </TableHead>
                    <TableHead className="w-[6%] text-center font-bold text-xs">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedUnified.map((row) => (
                    <TableRow key={row.master.id} className="hover:bg-slate-50/70">
                      {/* Copy 3: Main Software Ingredient */}
                      <TableCell className="align-top">
                        <div className="font-bold text-sm text-slate-900">{row.master.name}</div>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-1 flex-wrap">
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="h-3 w-3 text-slate-400" />
                            {row.supplierName}
                          </span>
                          <span>&bull;</span>
                          <span className="font-semibold text-emerald-700">
                            ₹{Number(row.master.price ?? row.master.rate ?? 0).toFixed(2)}/{row.master.priceUnit || row.master.u1 || "Kg"}
                          </span>
                        </div>
                      </TableCell>

                      {/* Copy 1: Old SQL Recipe Items */}
                      <TableCell className="align-top">
                        <div className="space-y-1.5">
                          {row.sqlLinks.length > 0 ? (
                            row.sqlLinks.map((sq) => (
                              <div
                                key={sq.key}
                                className="flex items-center justify-between gap-1.5 bg-purple-50 border border-purple-200 text-purple-900 px-2 py-1 rounded-md text-xs font-semibold"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <ChefHat className="h-3 w-3 text-purple-600 shrink-0" />
                                  <span className="truncate">{sq.oldItemName}</span>
                                  <button
                                    type="button"
                                    onClick={() => openRecipeListModal(sq)}
                                    className="inline-flex items-center gap-1 rounded-full bg-purple-100/80 hover:bg-purple-200 px-1.5 py-0.5 text-[10px] text-purple-800 font-semibold shrink-0 cursor-pointer transition-colors"
                                    title={`View all ${sq.recipeIds.length} recipes using "${sq.oldItemName}"`}
                                  >
                                    <Eye className="h-2.5 w-2.5" />
                                    {sq.recipeIds.length} recipes
                                  </button>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    disabled={savingSqlLink}
                                    onClick={() => {
                                      setSqlModalMode("pick_master_for_sql")
                                      setTargetSqlGroup(sq)
                                      setTargetMasterForSql(row.master)
                                      setSqlModalSearch(sq.oldItemName.split(/[\s\-]/)[0] || "")
                                      setSqlModalOpen(true)
                                    }}
                                    className="inline-flex items-center gap-0.5 rounded bg-white border border-purple-300 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 hover:bg-indigo-50 cursor-pointer"
                                    title="Re-assign this Old SQL item to a different Main Ingredient"
                                  >
                                    <ArrowRightLeft className="h-2.5 w-2.5" /> Change Main
                                  </button>
                                  <button
                                    type="button"
                                    disabled={savingSqlLink}
                                    onClick={() => handleUnlinkSqlFromMaster(sq)}
                                    className="rounded p-0.5 text-purple-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                    title="Unlink Old SQL item from this Main Ingredient"
                                  >
                                    <Unlink className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            ))
                          ) : (
                            <span className="text-[11px] text-slate-400 italic block">No Old SQL item linked</span>
                          )}
                          <div>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setSqlModalMode("pick_sql_for_master")
                                setTargetMasterForSql(row.master)
                                setTargetSqlGroup(null)
                                setSqlModalSearch(row.master.name.split(/[\s\-]/)[0] || "")
                                setSqlModalOpen(true)
                              }}
                              className="h-6 px-2 text-[11px] text-purple-700 hover:bg-purple-50"
                            >
                              <Plus className="h-3 w-3 mr-1" />
                              {row.sqlLinks.length > 0 ? "Link Another SQL Item" : "Link Old SQL Item"}
                            </Button>
                          </div>
                        </div>
                      </TableCell>

                      {/* Copy 2: Store Rate List Items */}
                      <TableCell className="align-top">
                        <div className="space-y-1.5">
                          {row.storeLinks.length > 0 ? (
                            row.storeLinks.map(({ sheetItem, mapping }) => (
                              <div
                                key={sheetItem.id}
                                className="bg-emerald-50/80 border border-emerald-200 text-emerald-950 px-2.5 py-1.5 rounded-md text-xs"
                              >
                                <div className="font-semibold flex items-center justify-between gap-1.5 flex-wrap">
                                  <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                    <FileSpreadsheet className="h-3 w-3 text-emerald-600 shrink-0" />
                                    <span>{sheetItem.itemName}</span>
                                    <Badge className="bg-emerald-600 text-white text-[9px] px-1.5 py-0">
                                      ₹{sheetItem.rate}/{sheetItem.unit || "Kg"}
                                    </Badge>
                                    {mapping.applied && (
                                      <Badge variant="outline" className="text-[9px] px-1 py-0 border-emerald-400 text-emerald-800 bg-white">
                                        1 Nov Applied
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      disabled={savingStoreLink}
                                      onClick={() => {
                                        setStoreModalMode("pick_master_for_store")
                                        setTargetSheetItemForStore(sheetItem)
                                        setTargetMasterForStore(row.master)
                                        setSelectedMasterForStore(null)
                                        setStoreModalSearch(sheetItem.itemName.split(/[\s\-]/)[0] || "")
                                        setStoreModalOpen(true)
                                      }}
                                      className="inline-flex items-center gap-0.5 rounded bg-white border border-emerald-300 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 hover:bg-indigo-50 cursor-pointer"
                                      title="Move this Store Rate item to a different Main Ingredient"
                                    >
                                      <ArrowRightLeft className="h-2.5 w-2.5" /> Change Main
                                    </button>
                                    {onUnlinkStoreItem && (
                                      <button
                                        type="button"
                                        disabled={savingStoreLink}
                                        onClick={() => handleUnlinkStoreClick(sheetItem)}
                                        className="rounded p-0.5 text-emerald-500 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                        title="Unlink Store Rate item from this Main Ingredient"
                                      >
                                        <Unlink className="h-3 w-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                                {sheetItem.supplier && (
                                  <div className="text-[10px] text-emerald-700 mt-0.5">
                                    Store Vendor: {sheetItem.supplier}
                                  </div>
                                )}
                              </div>
                            ))
                          ) : (
                            <span className="text-[11px] text-slate-400 italic block">No Store Rate item linked</span>
                          )}
                          {(stockNamesByMasterId.get(row.master.id) || []).length > 0 && (
                            <div className="text-[11px] text-slate-600" title="Names used in the stock Excel sheets that point to this ingredient">
                              <span className="font-medium text-slate-500">Stock sheet names: </span>
                              {(stockNamesByMasterId.get(row.master.id) || []).join(", ")}
                            </div>
                          )}
                          <div>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setStoreModalMode("pick_store_for_master")
                                setTargetMasterForStore(row.master)
                                setTargetSheetItemForStore(null)
                                setSelectedStoreItem(null)
                                setStoreModalSearch(row.master.name.split(/[\s\-]/)[0] || "")
                                setStoreModalOpen(true)
                              }}
                              className="h-6 px-2 text-[11px] text-emerald-700 hover:bg-emerald-50"
                            >
                              <Plus className="h-3 w-3 mr-1" />
                              {row.storeLinks.length > 0 ? "Link Another Store Item" : "Link Store Rate Item"}
                            </Button>
                          </div>
                        </div>
                      </TableCell>

                      {/* Status */}
                      <TableCell className="text-center align-top">
                        {row.isAllThree ? (
                          <Badge className="bg-emerald-600 text-white text-[10px] gap-1">
                            <CheckCircle2 className="h-3 w-3" /> 3/3
                          </Badge>
                        ) : row.hasSql || row.hasStore ? (
                          <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-300 text-[10px]">
                            2/3
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-slate-400 text-[10px]">
                            1/3
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            /* VIEW 2: UNLINKED OLD SQL ITEMS */
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-rose-50/40">
                    <TableHead className="font-bold text-xs">Old SQL Item Name</TableHead>
                    <TableHead className="font-bold text-xs">SQL ID / Unit</TableHead>
                    <TableHead className="font-bold text-xs">Used In Recipes</TableHead>
                    <TableHead className="font-bold text-xs">Sample Dishes</TableHead>
                    <TableHead className="text-right font-bold text-xs">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedUnlinkedSql.map((g) => (
                    <TableRow key={g.key} className="hover:bg-slate-50/70">
                      <TableCell className="font-bold text-sm text-slate-900">{g.oldItemName}</TableCell>
                      <TableCell className="text-xs text-slate-600">
                        #{g.oldItemId || "N/A"} &bull; {g.unit}
                      </TableCell>
                      <TableCell>
                        <button
                          type="button"
                          onClick={() => openRecipeListModal(g)}
                          className="inline-flex items-center gap-1.5 rounded-full bg-rose-100 hover:bg-rose-200 border border-rose-200 px-2.5 py-0.5 text-xs font-semibold text-rose-800 cursor-pointer transition-colors"
                          title={`Click to view all ${g.recipeIds.length} recipes using "${g.oldItemName}"`}
                        >
                          <span>{g.recipeIds.length} recipes</span>
                          <Eye className="h-3 w-3 text-rose-700" />
                        </button>
                      </TableCell>
                      <TableCell className="text-xs text-slate-500 max-w-md truncate">
                        {g.sampleRecipes.join(", ")}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          onClick={() => {
                            setSqlModalMode("pick_master_for_sql")
                            setTargetSqlGroup(g)
                            setTargetMasterForSql(null)
                            setSqlModalSearch(g.oldItemName.split(/[\s\-]/)[0] || "")
                            setSqlModalOpen(true)
                          }}
                          className="h-7 text-xs bg-indigo-600 hover:bg-indigo-700 text-white font-semibold"
                        >
                          <Link2 className="h-3 w-3 mr-1" />
                          Link to Main Ingredient
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="p-3 border-t flex items-center justify-between text-xs bg-slate-50/50">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="h-8 text-xs"
              >
                <ChevronLeft className="h-3.5 w-3.5 mr-1" /> Previous
              </Button>
              <span className="font-medium text-slate-700">
                Page <strong>{page}</strong> of <strong>{totalPages}</strong> ({activeListLength} items)
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="h-8 text-xs"
              >
                Next <ChevronRight className="h-3.5 w-3.5 ml-1" />
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ─── MODAL: Link Old SQL Item <-> Main Ingredient ────────────────────── */}
      <Dialog
        open={sqlModalOpen}
        onOpenChange={(open) => {
          setSqlModalOpen(open)
          if (!open) {
            setSavingSqlLink(false)
            setTargetMasterForSql(null)
            setTargetSqlGroup(null)
          }
        }}
      >
        <DialogContent className="w-[94vw] sm:max-w-[700px] max-h-[85vh] flex flex-col p-6 overflow-hidden">
          <DialogHeader className="border-b pb-3 shrink-0">
            <DialogTitle className="text-base font-bold flex items-center gap-2">
              <ChefHat className="h-5 w-5 text-purple-600" />
              {sqlModalMode === "pick_sql_for_master"
                ? `Link Old SQL Item to "${targetMasterForSql?.name}"`
                : `Link Old SQL Item "${targetSqlGroup?.oldItemName}" to Main Ingredient`}
            </DialogTitle>
            <DialogDescription className="text-xs flex items-center justify-between gap-2 flex-wrap">
              <span>Updates all matching recipes in recipeMaster across your database without renaming Main Ingredients.</span>
              {sqlModalMode === "pick_master_for_sql" && targetSqlGroup && (
                <button
                  type="button"
                  onClick={() => openRecipeListModal(targetSqlGroup)}
                  className="inline-flex items-center gap-1 rounded-full bg-purple-100 hover:bg-purple-200 border border-purple-200 px-2 py-0.5 text-[11px] font-semibold text-purple-900 cursor-pointer"
                >
                  <Eye className="h-3 w-3" />
                  View {targetSqlGroup.recipeIds.length} recipes
                </button>
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="py-2 shrink-0">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                placeholder={
                  sqlModalMode === "pick_sql_for_master"
                    ? "Search Old SQL item name or recipe..."
                    : "Search Main Ingredient, System Supplier, or Store Rate name..."
                }
                value={sqlModalSearch}
                onChange={(e) => setSqlModalSearch(e.target.value)}
                className="pl-8 h-9 text-xs"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto border rounded-lg divide-y">
            {sqlModalMode === "pick_sql_for_master" && targetMasterForSql ? (
              sqlCandidatesForMaster.map(({ group }) => (
                <div key={group.key} className="p-3 flex items-center justify-between gap-3 hover:bg-slate-50">
                  <div className="min-w-0">
                    <div className="font-bold text-xs text-slate-900 flex items-center gap-2">
                      <span>{group.oldItemName}</span>
                      <button
                        type="button"
                        onClick={() => openRecipeListModal(group)}
                        className="inline-flex items-center gap-1 rounded-full border border-purple-200 bg-purple-50 hover:bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-800 cursor-pointer"
                        title={`View all ${group.recipeIds.length} recipes`}
                      >
                        <Eye className="h-2.5 w-2.5" />
                        {group.recipeIds.length} recipes
                      </button>
                      {group.isLinked && (
                        <Badge className="bg-amber-100 text-amber-800 text-[10px]">
                          Currently: {group.ingredientName}
                        </Badge>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate mt-0.5">
                      Dishes: {group.sampleRecipes.join(", ")}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    disabled={savingSqlLink}
                    onClick={() => handleSaveSqlToMasterLink(group, targetMasterForSql)}
                    className="h-7 text-xs bg-purple-600 hover:bg-purple-700 text-white shrink-0"
                  >
                    {savingSqlLink ? <Loader2 className="h-3 w-3 animate-spin" /> : "Link"}
                  </Button>
                </div>
              ))
            ) : targetSqlGroup ? (
              masterCandidatesForSql.map(({ master, storeLinks, supplierName }) => {
                const isCurrent = targetMasterForSql?.id === master.id
                return (
                <div key={master.id} className={`p-3 flex items-center justify-between gap-3 ${isCurrent ? "bg-amber-50/70" : "hover:bg-slate-50"}`}>
                  <div className="min-w-0">
                    <div className="font-bold text-xs text-slate-900 flex items-center gap-2">
                      <span>{master.name}</span>
                      {isCurrent && (
                        <Badge variant="outline" className="text-[10px] border-amber-400 bg-amber-100 text-amber-900">
                          Current
                        </Badge>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-600 mt-0.5 flex items-center gap-2 flex-wrap">
                      <span>Supplier: {supplierName}</span>
                      {storeLinks.length > 0 && (
                        <span className="text-emerald-700 font-semibold">
                          &bull; Store Rate: {storeLinks.map((s) => `${s.sheetItem.itemName} (₹${s.sheetItem.rate})`).join(", ")}
                        </span>
                      )}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    disabled={savingSqlLink || isCurrent}
                    onClick={() => handleSaveSqlToMasterLink(targetSqlGroup, master)}
                    className="h-7 text-xs bg-indigo-600 hover:bg-indigo-700 text-white shrink-0"
                  >
                    {savingSqlLink ? <Loader2 className="h-3 w-3 animate-spin" /> : isCurrent ? "Linked" : targetMasterForSql ? "Move Here" : "Link All Recipes"}
                  </Button>
                </div>
                )
              })
            ) : null}
          </div>

          <DialogFooter className="pt-3 border-t shrink-0">
            <Button variant="outline" size="sm" onClick={() => setSqlModalOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── MODAL: Link Store Rate Item <-> Main Ingredient ────────────────── */}
      <Dialog
        open={storeModalOpen}
        onOpenChange={(open) => {
          setStoreModalOpen(open)
          if (!open) {
            setSavingStoreAction(null)
            setTargetMasterForStore(null)
            setTargetSheetItemForStore(null)
            setSelectedStoreItem(null)
            setSelectedMasterForStore(null)
          }
        }}
      >
        <DialogContent className="w-[94vw] sm:max-w-[700px] max-h-[85vh] flex flex-col p-6 overflow-hidden">
          <DialogHeader className="border-b pb-3 shrink-0">
            <DialogTitle className="text-base font-bold flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-emerald-600" />
              {storeModalMode === "pick_master_for_store"
                ? `Change Main Ingredient for "${targetSheetItemForStore?.itemName}"`
                : `Link Store Rate Item to "${targetMasterForStore?.name}"`}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {storeModalMode === "pick_master_for_store"
                ? `Currently linked to "${targetMasterForStore?.name}". Pick the correct Main Software Ingredient below to move this Store Rate item.`
                : "Pick an item from the 01 Nov Store Rate List to link (and optionally apply the 1 Nov rate) without changing the Main Ingredient name."}
            </DialogDescription>
          </DialogHeader>

          <div className="py-2 shrink-0">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                placeholder={
                  storeModalMode === "pick_master_for_store"
                    ? "Search correct Main Ingredient, Supplier, or SQL item name..."
                    : "Search Store Rate item name, vendor, or category..."
                }
                value={storeModalSearch}
                onChange={(e) => setStoreModalSearch(e.target.value)}
                className="pl-8 h-9 text-xs"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto border rounded-lg divide-y">
            {storeModalMode === "pick_master_for_store" ? (
              masterCandidatesForStore.map(({ master, sqlLinks, supplierName }) => {
                const isCurrent = targetMasterForStore?.id === master.id
                const isSelected = selectedMasterForStore?.id === master.id
                return (
                  <div
                    key={master.id}
                    onClick={() => !isCurrent && setSelectedMasterForStore(master)}
                    className={`p-3 transition-colors flex items-center justify-between gap-3 ${
                      isCurrent
                        ? "bg-amber-50/70 opacity-80"
                        : isSelected
                          ? "bg-emerald-50 border-l-4 border-l-emerald-600 cursor-pointer"
                          : "hover:bg-slate-50 cursor-pointer"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-xs text-slate-900 flex items-center gap-2 flex-wrap">
                        <span>{master.name}</span>
                        {isCurrent && (
                          <Badge variant="outline" className="text-[10px] border-amber-400 bg-amber-100 text-amber-900">
                            Current
                          </Badge>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2 flex-wrap">
                        <span>Supplier: {supplierName}</span>
                        {sqlLinks.length > 0 && (
                          <span className="text-purple-700 font-semibold">
                            &bull; Old SQL: {sqlLinks.map((s) => s.oldItemName).join(", ")}
                          </span>
                        )}
                      </div>
                    </div>
                    {isSelected && <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />}
                  </div>
                )
              })
            ) : (
              storeCandidatesForMaster.map(({ item, mapping }) => {
                const isSelected = selectedStoreItem?.id === item.id
                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedStoreItem(item)}
                    className={`p-3 cursor-pointer transition-colors flex items-center justify-between gap-3 ${
                      isSelected ? "bg-emerald-50 border-l-4 border-l-emerald-600" : "hover:bg-slate-50"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-xs text-slate-900 flex items-center gap-2 flex-wrap">
                        <span>{item.itemName}</span>
                        <Badge className="bg-emerald-100 text-emerald-800 text-[10px]">
                          ₹{item.rate}/{item.unit || "Kg"}
                        </Badge>
                        {mapping?.masterId && (
                          <Badge variant="outline" className="text-[10px] text-amber-800 bg-amber-50 border-amber-300">
                            Linked to: {mapping.masterName}
                          </Badge>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Vendor: {item.supplier || "—"} &bull; Cat: {item.category || "—"}
                      </div>
                    </div>
                    {isSelected && <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />}
                  </div>
                )
              })
            )}
          </div>

          <DialogFooter className="pt-3 border-t shrink-0 flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setStoreModalOpen(false)}>
              Cancel
            </Button>
            {storeModalMode === "pick_master_for_store" ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!targetSheetItemForStore || !selectedMasterForStore || savingStoreLink}
                  onClick={() =>
                    targetSheetItemForStore &&
                    selectedMasterForStore &&
                    executeStoreModalLink(targetSheetItemForStore, selectedMasterForStore, false)
                  }
                  className="text-xs font-semibold gap-1.5"
                >
                  {savingStoreAction === "match" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Move Match Only
                </Button>
                <Button
                  size="sm"
                  disabled={!targetSheetItemForStore || !selectedMasterForStore || savingStoreLink}
                  onClick={() =>
                    targetSheetItemForStore &&
                    selectedMasterForStore &&
                    executeStoreModalLink(targetSheetItemForStore, selectedMasterForStore, true)
                  }
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-1.5"
                >
                  {savingStoreAction === "apply" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="h-3.5 w-3.5" />}
                  Move &amp; Apply 1 Nov Rate
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!selectedStoreItem || !targetMasterForStore || savingStoreLink}
                  onClick={() =>
                    selectedStoreItem &&
                    targetMasterForStore &&
                    executeStoreModalLink(selectedStoreItem, targetMasterForStore, false)
                  }
                  className="text-xs font-semibold gap-1.5"
                >
                  {savingStoreAction === "match" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Match Only
                </Button>
                <Button
                  size="sm"
                  disabled={!selectedStoreItem || !targetMasterForStore || savingStoreLink}
                  onClick={() =>
                    selectedStoreItem &&
                    targetMasterForStore &&
                    executeStoreModalLink(selectedStoreItem, targetMasterForStore, true)
                  }
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-1.5"
                >
                  {savingStoreAction === "apply" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="h-3.5 w-3.5" />}
                  Apply 1 Nov Rate &amp; Link
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── MODAL: View All Recipes Using Old SQL Item ──────────────────────── */}
      <Dialog
        open={Boolean(recipeListModalGroup)}
        onOpenChange={(open) => {
          if (!open) {
            setRecipeListModalGroup(null)
            setRecipeListSearch("")
          }
        }}
      >
        <DialogContent className="w-[94vw] sm:max-w-[680px] max-h-[85vh] flex flex-col p-6 overflow-hidden">
          <DialogHeader className="border-b pb-3 shrink-0">
            <DialogTitle className="text-base font-bold flex items-center gap-2 flex-wrap">
              <ChefHat className="h-5 w-5 text-purple-600 shrink-0" />
              <span>Recipes Using &ldquo;{recipeListModalGroup?.oldItemName}&rdquo;</span>
              {recipeListModalGroup && (
                <Badge className="bg-purple-100 text-purple-900 border border-purple-200 text-xs">
                  {recipeListModalGroup.recipeIds.length} recipes
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription className="text-xs flex items-center gap-2 flex-wrap">
              <span>SQL #{recipeListModalGroup?.oldItemId || "N/A"}</span>
              <span>&bull;</span>
              <span>Default Unit: {recipeListModalGroup?.unit || "Kg"}</span>
              {recipeListModalGroup?.ingredientName ? (
                <>
                  <span>&bull;</span>
                  <span className="text-emerald-700 font-semibold">
                    Linked Main: {recipeListModalGroup.ingredientName}
                  </span>
                </>
              ) : (
                <>
                  <span>&bull;</span>
                  <span className="text-rose-600 font-semibold">Unlinked</span>
                </>
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="py-2 shrink-0">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search recipe / dish name..."
                value={recipeListSearch}
                onChange={(e) => setRecipeListSearch(e.target.value)}
                className="pl-8 h-9 text-xs"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto border rounded-lg">
            {(() => {
              const usages = recipeListModalGroup?.recipeUsages || []
              const q = recipeListSearch.trim().toLowerCase()
              const filtered = q
                ? usages.filter((u) => u.recipeName.toLowerCase().includes(q))
                : usages
              if (filtered.length === 0) {
                return (
                  <div className="py-10 text-center text-xs text-slate-500">
                    No recipes matched &ldquo;{recipeListSearch}&rdquo;.
                  </div>
                )
              }
              return (
                <Table>
                  <TableHeader>
                    <TableRow className="bg-slate-50">
                      <TableHead className="w-12 text-xs font-bold">#</TableHead>
                      <TableHead className="text-xs font-bold">Recipe / Dish Name</TableHead>
                      <TableHead className="text-right text-xs font-bold w-32">Quantity Used</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((usage, idx) => (
                      <TableRow key={usage.recipeId} className="hover:bg-slate-50/70">
                        <TableCell className="text-[11px] text-slate-400 font-mono">{idx + 1}</TableCell>
                        <TableCell className="text-xs font-semibold text-slate-900">{usage.recipeName}</TableCell>
                        <TableCell className="text-right text-xs text-slate-700 font-medium">
                          {usage.quantity > 0 ? `${usage.quantity} ${usage.unit}` : usage.unit}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )
            })()}
          </div>

          <DialogFooter className="pt-3 border-t shrink-0 flex items-center justify-between sm:justify-between">
            <span className="text-[11px] text-slate-500">
              Showing {(recipeListModalGroup?.recipeUsages || []).filter((u) => !recipeListSearch.trim() || u.recipeName.toLowerCase().includes(recipeListSearch.trim().toLowerCase())).length} of{" "}
              {recipeListModalGroup?.recipeIds.length || 0} recipe(s)
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setRecipeListModalGroup(null)
                setRecipeListSearch("")
              }}
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── MODAL: Select Columns & Download 3-Way Linkup XLSX ────────────── */}
      <Dialog open={exportModalOpen} onOpenChange={setExportModalOpen}>
        <DialogContent className="w-[94vw] sm:max-w-[700px] max-h-[88vh] flex flex-col p-6 overflow-hidden">
          <DialogHeader className="border-b pb-3 shrink-0">
            <DialogTitle className="text-base font-bold flex items-center gap-2">
              <FileDown className="h-5 w-5 text-emerald-600" />
              <span>Select Columns for 3-Way Linkup XLSX Download</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              Only checked columns will be included in the downloaded Excel file (ordered left-to-right: Main Software Ingredients &rarr; Old SQL &rarr; Store Rate List).
            </DialogDescription>
          </DialogHeader>

          {/* Presets */}
          <div className="py-2 border-b flex items-center gap-1.5 flex-wrap shrink-0">
            <span className="text-[11px] font-semibold text-slate-500 mr-1">Quick Presets:</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[11px]"
              onClick={() => setSelectedExportCols(THREE_WAY_EXPORT_COLUMNS.map((c) => c.key))}
            >
              Select All ({THREE_WAY_EXPORT_COLUMNS.length})
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[11px]"
              onClick={() => setSelectedExportCols(["sno", "mainName", "sqlNames", "storeNames", "linkStatus"])}
            >
              Names + Status Only
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[11px]"
              onClick={() =>
                setSelectedExportCols([
                  "sno",
                  "mainName",
                  "mainSupplier",
                  "mainRate",
                  "mainUnit",
                  "sqlNames",
                  "sqlRecipeCount",
                  "storeNames",
                  "storeVendors",
                  "storeRates",
                  "linkStatus",
                ])
              }
            >
              3-Way Core
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 text-[11px] text-rose-600 hover:bg-rose-50"
              onClick={() => setSelectedExportCols([])}
            >
              Clear All
            </Button>
          </div>

          {/* Column Checkboxes Grouped */}
          <div className="flex-1 overflow-y-auto py-3 space-y-4">
            {(
              [
                { group: "main", title: "1. Main Software Ingredients Columns", badgeClass: "bg-slate-100 text-slate-800 border-slate-300" },
                { group: "sql", title: "2. Old SQL Recipe Items Columns", badgeClass: "bg-purple-50 text-purple-900 border-purple-200" },
                { group: "store", title: "3. Store Rate List & Linkup Status Columns", badgeClass: "bg-emerald-50 text-emerald-900 border-emerald-200" },
              ] as const
            ).map(({ group, title, badgeClass }) => {
              const cols = THREE_WAY_EXPORT_COLUMNS.filter((c) => c.group === group)
              const allChecked = cols.every((c) => selectedExportCols.includes(c.key))
              return (
                <div key={group} className={`rounded-lg border p-3 ${badgeClass}`}>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold">{title}</span>
                    <button
                      type="button"
                      onClick={() => toggleExportGroup(group)}
                      className="text-[11px] font-semibold underline hover:opacity-80 cursor-pointer"
                    >
                      {allChecked ? "Uncheck group" : "Select all in group"}
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {cols.map((col) => {
                      const checked = selectedExportCols.includes(col.key)
                      return (
                        <label
                          key={col.key}
                          className="flex items-center gap-2 rounded bg-white/90 border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 cursor-pointer hover:bg-white"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => toggleExportColumn(col.key)}
                          />
                          <span className="font-medium truncate">{col.label}</span>
                        </label>
                      )
                    })}
                  </div>
                </div>
              )
            })}

            {/* Export Scope & Extra Tabs Options */}
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2">
              <div className="text-xs font-bold text-slate-800">Workbook Options</div>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <Checkbox
                  checked={includeExtraExportSheets}
                  onCheckedChange={(v) => setIncludeExtraExportSheets(Boolean(v))}
                />
                <span>Include extra tabs (`Unlinked Old SQL`, `Unlinked Store Items`, and `Summary`)</span>
              </label>
              {viewMode === "unified" && (statusFilter !== "ALL" || Boolean(searchQuery.trim())) && (
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <Checkbox
                    checked={exportFilteredOnly}
                    onCheckedChange={(v) => setExportFilteredOnly(Boolean(v))}
                  />
                  <span>
                    Export only currently filtered rows ({filteredUnifiedRows.length} rows instead of all {unifiedRows.length})
                  </span>
                </label>
              )}
            </div>
          </div>

          <DialogFooter className="pt-3 border-t shrink-0 flex items-center justify-between sm:justify-between gap-2">
            <span className="text-[11px] text-slate-500">
              <strong>{selectedExportCols.length}</strong> of {THREE_WAY_EXPORT_COLUMNS.length} column(s) selected
            </span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setExportModalOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={selectedExportCols.length === 0 || exportingXlsx}
                onClick={handleDownloadThreeWayXlsx}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-1.5"
              >
                {exportingXlsx ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileDown className="h-3.5 w-3.5" />
                )}
                Download XLSX ({selectedExportCols.length} cols)
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
