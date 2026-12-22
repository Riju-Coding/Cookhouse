"use client"

import React, { useCallback, useEffect, useMemo, useState } from "react"
import { useAuth } from "@/hooks/use-auth"
import { toast } from "@/hooks/use-toast"
import {
  getEffectiveIngredientPrice,
  type Ingredient,
  type Supplier,
  type Template,
} from "@/lib/firestore"
import {
  STOCK_ISSUE_CATEGORIES,
  addDaysIso,
  buildThreeWayResolver,
  computeCategoryLedgerSummary,
  computeDepartmentIssueSummary,
  computeDispatchConsumptionPreview,
  computeStockLedger,
  convertStockUnitQty,
  getCanonicalIngredientUnit,
  getIssueBucketKey,
  roundAmt,
  type DispatchPreviewRow,
  type StockDepartmentType,
  type StockIssueCategory,
  type StockIssueDepartment,
  type StockIssueTargetType,
  type StockLedgerRow,
} from "@/lib/stock-management"
import { stockService, type StockWorkspaceDataset } from "@/lib/firestore/stockService"
import {
  downloadDateWiseSheetExcel,
  downloadMultiDateTemplateExcel,
  downloadStockReportExcel,
} from "@/lib/stock-excel"
import { StockImportDialog, type StockImportMode } from "@/components/admin/stock-import-dialog"
import { StockIngredientPicker } from "@/components/admin/stock-ingredient-picker"
import { DispatchVarianceTab } from "@/components/admin/stock-dispatch-variance-tab"
import { StockItemTrailDialog } from "@/components/admin/stock-item-trail-dialog"
import { StockChangeReview } from "@/components/admin/stock-change-review"
import { StockDailyCardDialog } from "@/components/admin/stock-daily-card-dialog"
import { PageMailButton } from "@/components/mail/page-mail-button"
import { StockLedgerDrilldownRow, type DrilldownSection } from "@/components/admin/stock-ledger-drilldown"
import { StockEntryEditRow, type StockEditMode } from "@/components/admin/stock-entry-editor"
import {
  DEPT_TYPE_LABELS,
  ENTRY_UNITS,
  StockEntryRefsProvider,
  type StockEntryRefs,
} from "@/components/admin/stock-entry-form"
import { reportStockWriteError, StockReasonPromptHost } from "@/components/admin/stock-reason-prompt"
import { stockChangeApi, type StockReviewSummary } from "@/lib/stock-change-client"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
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
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  Calendar,
  ChefHat,
  Database,
  Download,
  Eye,
  FileSpreadsheet,
  FolderTree,
  History,
  IndianRupee,
  Layers,
  Loader2,
  Package,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  ShoppingCart,
  Sparkles,
  Trash2,
  Truck,
  Upload,
  Utensils,
  X,
} from "lucide-react"


function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function monthStartIso(iso: string): string {
  return `${iso.slice(0, 7)}-01`
}

function fmtInr(val: number): string {
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(val || 0)
}

function fmtQty(val: number): string {
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  }).format(val || 0)
}

export function StockManagementWorkspace() {
  const { userProfile, hasPermission } = useAuth()
  // What this user may do. The server enforces the same permissions; this only hides what would fail.
  const can = useMemo(
    () => ({
      editOpening: hasPermission("stock.opening:edit"),
      createPurchase: hasPermission("stock.purchase:create"),
      editPurchase: hasPermission("stock.purchase:edit"),
      deletePurchase: hasPermission("stock.purchase:delete"),
      createIssue: hasPermission("stock.issue:create"),
      editIssue: hasPermission("stock.issue:edit"),
      deleteIssue: hasPermission("stock.issue:delete"),
      manageDepartments: hasPermission("stock.department:manage"),
      importWorkbook: hasPermission("stock.import:run"),
      exportReports: hasPermission("stock.report:export"),
      viewLedger: hasPermission("stock.ledger:view"),
      sendStockCard: hasPermission("stock.report:export") || hasPermission("stock.change:approve"),
    }),
    [hasPermission]
  )
  const allowed = (permitted: boolean, action: string): boolean => {
    if (!permitted) {
      toast({ title: "Not allowed", description: `Your role cannot ${action}.`, variant: "destructive" })
    }
    return permitted
  }
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [cacheMeta, setCacheMeta] = useState<{
    cacheSource: "redis" | "memory" | "miss"
    latencyMs: number
  }>({ cacheSource: "miss", latencyMs: 0 })
  const [dateSyncing, setDateSyncing] = useState(false)
  const [dataset, setDataset] = useState<StockWorkspaceDataset>({
    ingredients: [],
    templates: [],
    suppliers: [],
    recipes: [],
    services: [],
    subServices: [],
    companies: [],
    buildings: [],
    departments: [],
    storeAliasesByMaster: {},
    sqlAliasesByMaster: {},
    snapshots: [],
    purchases: [],
    consumptions: [],
    issues: [],
  })
  const [liveConnected, setLiveConnected] = useState(false)

  // Global Period & Tab State
  const [activeTab, setActiveTab] = useState<"ledger" | "categories" | "issues" | "purchases" | "opening" | "variance" | "review">("ledger")
  const [reviewSummary, setReviewSummary] = useState<StockReviewSummary | null>(null)
  const [fromDate, setFromDate] = useState<string>(() => monthStartIso(todayIso()))
  const [toDate, setToDate] = useState<string>(() => todayIso())
  const [valuationMode, setValuationMode] = useState<"erp_rate" | "actual_purchase">("erp_rate")

  // Ledger View & Filter State
  const [ledgerViewMode, setLedgerViewMode] = useState<"both" | "qty" | "amount">("both")
  const [ledgerSearch, setLedgerSearch] = useState("")
  const [debouncedLedgerSearch, setDebouncedLedgerSearch] = useState("")
  const [isSearchingLedger, setIsSearchingLedger] = useState(false)
  const [categoryFilter, setCategoryFilter] = useState("ALL")
  const [activityFilter, setActivityFilter] = useState<"has_stock_or_activity" | "period_activity" | "negative_only" | "all">("has_stock_or_activity")
  const [excludeFreshProduce, setExcludeFreshProduce] = useState(false)
  const [ledgerPage, setLedgerPage] = useState(1)
  const pageSize = 50

  // Import Dialog State
  const [importOpen, setImportOpen] = useState(false)
  const [importMode, setImportMode] = useState<StockImportMode>("consumption")

  // Export & Carry Forward Loading
  const [exporting, setExporting] = useState(false)
  const [exportingTemplate, setExportingTemplate] = useState(false)
  const [exportingDateWise, setExportingDateWise] = useState(false)
  const [stockCardOpen, setStockCardOpen] = useState(false)
  const [carryingForward, setCarryingForward] = useState(false)
  const [carryForwardModalOpen, setCarryForwardModalOpen] = useState(false)
  const [carryIncludeZeros, setCarryIncludeZeros] = useState(false)

  // Item Movement History Modal
  const [historyRow, setHistoryRow] = useState<StockLedgerRow | null>(null)
  // Drill-down under a closing row, and inline edit of one entry in the list tabs (ENG-0022).
  const [drill, setDrill] = useState<{ ingredientId: string; section: DrilldownSection } | null>(null)
  const [rowEdit, setRowEdit] = useState<{ key: string; mode: StockEditMode } | null>(null)

  // Dispatch Auto-Issue Preview State (Future Engine Bridge)
  const [dispatchDate, setDispatchDate] = useState<string>(() => todayIso())
  const [loadingDispatch, setLoadingDispatch] = useState(false)
  const [dispatchPreview, setDispatchPreview] = useState<DispatchPreviewRow[] | null>(null)
  const [dispatchStatusText, setDispatchStatusText] = useState("")
  const [importingDispatch, setImportingDispatch] = useState(false)

  // Purchase Form State
  const [purchDate, setPurchDate] = useState<string>(() => todayIso())
  const [purchIngId, setPurchIngId] = useState("")
  const [purchQty, setPurchQty] = useState("")
  const [purchUnit, setPurchUnit] = useState("Kg")
  const [purchRate, setPurchRate] = useState("")
  const [purchSupplier, setPurchSupplier] = useState("")
  const [purchInvoice, setPurchInvoice] = useState("")
  const [purchNotes, setPurchNotes] = useState("")
  const [savingPurch, setSavingPurch] = useState(false)
  const [purchSearch, setPurchSearch] = useState("")

  // Issue / Consumption Form State (Collection-driven: Service/Sub-Service, Vendor Dept, or Company/Building)
  const [issueDate, setIssueDate] = useState<string>(() => todayIso())
  const [issueIngId, setIssueIngId] = useState("")
  const [issueQty, setIssueQty] = useState("")
  const [issueUnit, setIssueUnit] = useState("Kg")
  const [issueTargetType, setIssueTargetType] = useState<StockIssueTargetType>("vendor_department")
  const [issueCategory, setIssueCategory] = useState<StockIssueCategory>("Ad-hoc Kitchen")
  const [issueServiceId, setIssueServiceId] = useState<string>("")
  const [issueSubServiceId, setIssueSubServiceId] = useState<string>("NONE")
  const [issueDepartmentId, setIssueDepartmentId] = useState<string>("")
  const [issueCompanyId, setIssueCompanyId] = useState<string>("")
  const [issueBuildingId, setIssueBuildingId] = useState<string>("ALL")
  const [issueSlipNo, setIssueSlipNo] = useState("")
  const [issueReason, setIssueReason] = useState("")
  const [savingIssue, setSavingIssue] = useState(false)
  const [issueSearch, setIssueSearch] = useState("")
  const [issueDeptFilter, setIssueDeptFilter] = useState<string>("ALL")

  // Category & Department Analytics State
  const [selectedDeptInspect, setSelectedDeptInspect] = useState<string | null>("dept_sweet_kitchen")
  const [hideZeroCategories, setHideZeroCategories] = useState(true)
  const [addDeptOpen, setAddDeptOpen] = useState(false)
  const [newDeptName, setNewDeptName] = useState("")
  const [newDeptCode, setNewDeptCode] = useState("")
  const [newDeptType, setNewDeptType] = useState<StockDepartmentType>("kitchen_section")
  const [newDeptCategory, setNewDeptCategory] = useState<StockIssueCategory>("Ad-hoc Kitchen")
  const [newDeptCompanyId, setNewDeptCompanyId] = useState<string>("NONE")
  const [newDeptDesc, setNewDeptDesc] = useState("")
  const [savingDept, setSavingDept] = useState(false)

  // Opening Snapshot Form State
  const [openDate, setOpenDate] = useState<string>(() => monthStartIso(todayIso()))
  const [openIngId, setOpenIngId] = useState("")
  const [openQty, setOpenQty] = useState("")
  const [openNotes, setOpenNotes] = useState("")
  const [savingOpen, setSavingOpen] = useState(false)
  const [openSearch, setOpenSearch] = useState("")

  const loadAll = useCallback(async (silent = false) => {
    try {
      if (silent) setRefreshing(true)
      else setLoading(true)
      const { dataset: data, meta } = await stockService.loadWorkspaceDatasetCached(silent)
      setDataset(data)
      setCacheMeta(meta)
    } catch (err: any) {
      toast({
        title: "Failed to load Stock Workspace",
        description: err?.message || "Could not read Firestore stock collections.",
        variant: "destructive",
      })
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    loadAll(false)
  }, [loadAll])

  // Change-review counts for the tab badge (ENG-0022), and ?tab=review from the alert emails.
  const loadReviewSummary = useCallback(async () => {
    try {
      setReviewSummary(await stockChangeApi.summary())
    } catch {
      setReviewSummary(null)
    }
  }, [])
  useEffect(() => {
    void loadReviewSummary()
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "review") {
      setActiveTab("review")
    }
  }, [loadReviewSummary])
  const reloadAfterChange = useCallback(async () => {
    await loadAll(true)
    await loadReviewSummary()
  }, [loadAll, loadReviewSummary])

  // Warm Redis/memory cache when period or valuation mode changes and display smooth loading state
  useEffect(() => {
    if (loading) return
    let cancelled = false
    setDateSyncing(true)
    setLedgerPage(1)
    stockService
      .queryCachedLedger({
        fromDate,
        toDate,
        valuationMode,
        category: categoryFilter,
        activityFilter,
        excludeFreshProduce,
      })
      .then((res) => {
        if (!cancelled) {
          setCacheMeta({ cacheSource: res.cacheSource, latencyMs: res.latencyMs })
        }
      })
      .catch(() => {
        // Local computation remains instant if server cache endpoint is unavailable
      })
      .finally(() => {
        if (!cancelled) setDateSyncing(false)
      })
    return () => {
      cancelled = true
    }
  }, [fromDate, toDate, valuationMode, loading, categoryFilter, activityFilter, excludeFreshProduce])

  // Debounced ledger search with Redis cache query & live searching indicator
  useEffect(() => {
    const trimmed = ledgerSearch.trim()
    if (!trimmed) {
      setDebouncedLedgerSearch("")
      setIsSearchingLedger(false)
      setLedgerPage(1)
      return
    }
    let cancelled = false
    setIsSearchingLedger(true)
    const timer = setTimeout(async () => {
      try {
        const res = await stockService.queryCachedLedger({
          fromDate,
          toDate,
          valuationMode,
          q: trimmed,
          category: categoryFilter,
          activityFilter,
          excludeFreshProduce,
        })
        if (!cancelled) {
          setCacheMeta({ cacheSource: res.cacheSource, latencyMs: res.latencyMs })
        }
      } catch {
        // Keep filtering responsive client-side
      } finally {
        if (!cancelled) {
          setDebouncedLedgerSearch(ledgerSearch)
          setLedgerPage(1)
          setIsSearchingLedger(false)
        }
      }
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [ledgerSearch, fromDate, toDate, valuationMode, categoryFilter, activityFilter, excludeFreshProduce])

  // Real-time Firestore onSnapshot subscription for live stock ledgers & departments
  useEffect(() => {
    const unsubscribe = stockService.subscribeLiveLedgers({
      onSnapshots: (snapshots) => {
        setLiveConnected(true)
        setDataset((prev) => ({ ...prev, snapshots }))
      },
      onPurchases: (purchases) => {
        setLiveConnected(true)
        setDataset((prev) => ({ ...prev, purchases }))
      },
      onConsumptions: (consumptions) => {
        setLiveConnected(true)
        setDataset((prev) => ({ ...prev, consumptions }))
      },
      onIssues: (issues) => {
        setLiveConnected(true)
        setDataset((prev) => ({ ...prev, issues }))
      },
      onDepartments: (departments) => {
        setLiveConnected(true)
        setDataset((prev) => ({ ...prev, departments }))
      },
      onServices: (services) => {
        setLiveConnected(true)
        setDataset((prev) => ({ ...prev, services }))
      },
      onSubServices: (subServices) => {
        setLiveConnected(true)
        setDataset((prev) => ({ ...prev, subServices }))
      },
      onCompanies: (companies) => {
        setLiveConnected(true)
        setDataset((prev) => ({ ...prev, companies }))
      },
      onBuildings: (buildings) => {
        setLiveConnected(true)
        setDataset((prev) => ({ ...prev, buildings }))
      },
      onError: () => {
        setLiveConnected(false)
      },
    })
    return () => unsubscribe()
  }, [])

  // Initialize collection-driven defaults cleanly when datasets arrive
  const activeDepartments = useMemo(
    () => dataset.departments.filter((d) => d.isActive),
    [dataset.departments]
  )

  const subServicesForSelectedService = useMemo(
    () => dataset.subServices.filter((s) => s.serviceId === issueServiceId),
    [dataset.subServices, issueServiceId]
  )

  const buildingsForSelectedCompany = useMemo(
    () => dataset.buildings.filter((b) => b.companyId === issueCompanyId),
    [dataset.buildings, issueCompanyId]
  )

  useEffect(() => {
    if (!issueServiceId && dataset.services.length > 0) {
      setIssueServiceId(dataset.services[0].id)
      setIssueSubServiceId("NONE")
    }
  }, [dataset.services, issueServiceId])

  useEffect(() => {
    if (!issueDepartmentId && activeDepartments.length > 0) {
      setIssueDepartmentId(activeDepartments[0].id)
      setIssueCategory(activeDepartments[0].defaultIssueCategory)
    }
  }, [activeDepartments, issueDepartmentId])

  useEffect(() => {
    if (!issueCompanyId && dataset.companies.length > 0) {
      setIssueCompanyId(dataset.companies[0].id)
      setIssueBuildingId("ALL")
    }
  }, [dataset.companies, issueCompanyId])

  const ingredientsById = useMemo(
    () => new Map(dataset.ingredients.map((i) => [i.id, i])),
    [dataset.ingredients]
  )

  const resolver = useMemo(
    () =>
      buildThreeWayResolver(
        dataset.ingredients,
        dataset.storeAliasesByMaster,
        dataset.sqlAliasesByMaster
      ),
    [dataset.ingredients, dataset.storeAliasesByMaster, dataset.sqlAliasesByMaster]
  )

  // Compute full Quantity & Amount Stock Ledger
  const ledger = useMemo(
    () =>
      computeStockLedger({
        ingredients: dataset.ingredients,
        templates: dataset.templates,
        suppliers: dataset.suppliers,
        storeAliasesByMaster: dataset.storeAliasesByMaster,
        sqlAliasesByMaster: dataset.sqlAliasesByMaster,
        snapshots: dataset.snapshots,
        purchases: dataset.purchases,
        consumptions: dataset.consumptions,
        issues: dataset.issues,
        fromDate,
        toDate,
        valuationMode,
      }),
    [dataset, fromDate, toDate, valuationMode]
  )

  const categoriesList = useMemo(() => {
    const s = new Set<string>()
    ledger.rows.forEach((r) => s.add(r.categoryName))
    return Array.from(s).sort()
  }, [ledger.rows])

  const filteredLedgerRows = useMemo(() => {
    const q = debouncedLedgerSearch.trim().toLowerCase()
    return ledger.rows.filter((r) => {
      if (excludeFreshProduce && r.isFreshProduce) return false
      if (categoryFilter !== "ALL" && r.categoryName !== categoryFilter) return false

      if (activityFilter === "has_stock_or_activity") {
        if (!r.hasActivity && Math.abs(r.openingQty) <= 0.0001 && Math.abs(r.closingQty) <= 0.0001) {
          return false
        }
      } else if (activityFilter === "period_activity") {
        if (!r.hasActivity) return false
      } else if (activityFilter === "negative_only") {
        if (!r.isNegative) return false
      }

      if (!q) return true
      return (
        r.ingredientName.toLowerCase().includes(q) ||
        r.categoryName.toLowerCase().includes(q) ||
        r.supplierName.toLowerCase().includes(q) ||
        r.storeAliases.some((a) => a.toLowerCase().includes(q)) ||
        r.oldSqlAliases.some((a) => a.toLowerCase().includes(q))
      )
    })
  }, [ledger.rows, debouncedLedgerSearch, categoryFilter, activityFilter, excludeFreshProduce])

  const filteredTotals = useMemo(() => {
    return filteredLedgerRows.reduce(
      (acc, r) => {
        acc.openAmt += r.openingAmount
        acc.purchAmt += r.purchaseAmount
        acc.consAmt += r.totalConsumptionAmount
        acc.closeAmt += r.closingAmount
        return acc
      },
      { openAmt: 0, purchAmt: 0, consAmt: 0, closeAmt: 0 }
    )
  }, [filteredLedgerRows])

  const totalLedgerPages = Math.max(1, Math.ceil(filteredLedgerRows.length / pageSize))
  const pagedLedgerRows = useMemo(() => {
    const start = (ledgerPage - 1) * pageSize
    return filteredLedgerRows.slice(start, start + pageSize)
  }, [filteredLedgerRows, ledgerPage])

  useEffect(() => {
    setLedgerPage(1)
  }, [ledgerSearch, categoryFilter, activityFilter, excludeFreshProduce, fromDate, toDate])

  useEffect(() => {
    const ing = ingredientsById.get(purchIngId)
    if (ing) {
      setPurchUnit(getCanonicalIngredientUnit(ing))
      const rate = getEffectiveIngredientPrice(ing, purchDate).price
      setPurchRate(rate > 0 ? String(rate) : "")
      const sup = dataset.suppliers.find((s) => s.id === ing.supplier1Id)
      if (sup && !purchSupplier) setPurchSupplier(sup.name)
    }
  }, [purchIngId, ingredientsById, dataset.suppliers, purchDate])

  useEffect(() => {
    const ing = ingredientsById.get(issueIngId)
    if (ing) setIssueUnit(getCanonicalIngredientUnit(ing))
  }, [issueIngId, ingredientsById])

  const purchConverted = useMemo(() => {
    const ing = ingredientsById.get(purchIngId)
    const raw = Number(purchQty) || 0
    if (!ing || raw <= 0) return null
    const targetUnit = getCanonicalIngredientUnit(ing)
    const conv = convertStockUnitQty(raw, purchUnit, targetUnit, ing)
    const rate = Number(purchRate) || getEffectiveIngredientPrice(ing, purchDate).price
    return { ...conv, targetUnit, rate, amount: roundAmt(conv.qty * rate) }
  }, [purchIngId, purchQty, purchUnit, purchRate, purchDate, ingredientsById])

  const issueConverted = useMemo(() => {
    const ing = ingredientsById.get(issueIngId)
    const raw = Number(issueQty) || 0
    if (!ing || raw <= 0) return null
    const targetUnit = getCanonicalIngredientUnit(ing)
    const rate = getEffectiveIngredientPrice(ing, issueDate).price
    const conv = convertStockUnitQty(raw, issueUnit, targetUnit, ing)
    return { ...conv, targetUnit, rate, amount: roundAmt(conv.qty * rate) }
  }, [issueIngId, issueQty, issueUnit, issueDate, ingredientsById])

  // ─── Action Handlers ───────────────────────────────────────────────────────
  const handleAddPurchase = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!allowed(can.createPurchase, "record purchases")) return
    const ing = ingredientsById.get(purchIngId)
    if (!ing || !purchConverted || purchConverted.qty <= 0) {
      toast({ title: "Enter ingredient & quantity", variant: "destructive" })
      return
    }
    setSavingPurch(true)
    try {
      await stockService.addPurchase({
        date: purchDate,
        ingredientId: ing.id,
        ingredientName: ing.name,
        unit: purchConverted.targetUnit,
        qty: purchConverted.qty,
        inputQty: Number(purchQty),
        inputUnit: purchUnit,
        rate: purchConverted.rate,
        amount: purchConverted.amount,
        supplierId: ing.supplier1Id || "",
        supplierName: purchSupplier.trim(),
        invoiceNo: purchInvoice.trim(),
        source: "manual",
        notes: purchNotes.trim() || purchConverted.conversionNote || "",
        createdBy: userProfile?.email || userProfile?.name || "stock-manager",
      })
      setPurchQty("")
      setPurchInvoice("")
      setPurchNotes("")
      toast({ title: "Purchase Recorded", description: `+${purchConverted.qty} ${purchConverted.targetUnit} ${ing.name}` })
      await loadAll(true)
    } catch (err: any) {
      reportStockWriteError(err, "Save failed")
    } finally {
      setSavingPurch(false)
    }
  }

  const handleAddIssue = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!allowed(can.createIssue, "record issues")) return
    const ing = ingredientsById.get(issueIngId)
    if (!ing || !issueConverted || issueConverted.qty <= 0) {
      toast({ title: "Enter ingredient & quantity", variant: "destructive" })
      return
    }

    setSavingIssue(true)
    try {
      if (issueTargetType === "meal_service") {
        const svc = dataset.services.find((s) => s.id === issueServiceId)
        if (!svc) {
          toast({ title: "Select a Service (Meal Time) from collection", variant: "destructive" })
          return
        }
        const subSvc =
          issueSubServiceId !== "NONE"
            ? subServicesForSelectedService.find((ss) => ss.id === issueSubServiceId) || null
            : null
        const issuedToLabel = subSvc ? `${svc.name} · ${subSvc.name}` : svc.name

        await stockService.addIssue({
          date: issueDate,
          ingredientId: ing.id,
          ingredientName: ing.name,
          unit: issueConverted.targetUnit,
          qty: issueConverted.qty,
          inputQty: Number(issueQty),
          inputUnit: issueUnit,
          rate: issueConverted.rate,
          amount: issueConverted.amount,
          targetType: "meal_service",
          issueCategory: "Ad-hoc Kitchen",
          issuedTo: issuedToLabel,
          serviceId: svc.id,
          serviceName: svc.name,
          ...(subSvc ? { subServiceId: subSvc.id, subServiceName: subSvc.name } : {}),
          slipNo: issueSlipNo.trim(),
          reason: issueReason.trim() || `${issuedToLabel} meal issue`,
          createdBy: userProfile?.email || userProfile?.name || "stock-manager",
        })
        toast({
          title: "Meal Service Issue Logged",
          description: `-${issueConverted.qty} ${issueConverted.targetUnit} ${ing.name} → ${issuedToLabel}`,
        })
      } else if (issueTargetType === "client_site") {
        const company = dataset.companies.find((c) => c.id === issueCompanyId)
        if (!company) {
          toast({ title: "Select a Client Company from collection", variant: "destructive" })
          return
        }
        const building =
          issueBuildingId !== "ALL"
            ? buildingsForSelectedCompany.find((b) => b.id === issueBuildingId) || null
            : null
        const issuedToLabel = building ? `${company.name} · ${building.name}` : company.name

        await stockService.addIssue({
          date: issueDate,
          ingredientId: ing.id,
          ingredientName: ing.name,
          unit: issueConverted.targetUnit,
          qty: issueConverted.qty,
          inputQty: Number(issueQty),
          inputUnit: issueUnit,
          rate: issueConverted.rate,
          amount: issueConverted.amount,
          targetType: "client_site",
          issueCategory: "Transfer Out",
          issuedTo: issuedToLabel,
          companyId: company.id,
          companyName: company.name,
          ...(building ? { buildingId: building.id, buildingName: building.name } : {}),
          slipNo: issueSlipNo.trim(),
          reason: issueReason.trim() || `Client site issue (${issuedToLabel})`,
          createdBy: userProfile?.email || userProfile?.name || "stock-manager",
        })
        toast({
          title: "Client Site Issue Logged",
          description: `-${issueConverted.qty} ${issueConverted.targetUnit} ${ing.name} → ${issuedToLabel}`,
        })
      } else {
        const matchedDept = activeDepartments.find((d) => d.id === issueDepartmentId)
        if (!matchedDept) {
          toast({ title: "Select an InHouse Vendor Department", variant: "destructive" })
          return
        }
        await stockService.addIssue({
          date: issueDate,
          ingredientId: ing.id,
          ingredientName: ing.name,
          unit: issueConverted.targetUnit,
          qty: issueConverted.qty,
          inputQty: Number(issueQty),
          inputUnit: issueUnit,
          rate: issueConverted.rate,
          amount: issueConverted.amount,
          targetType: "vendor_department",
          issueCategory: matchedDept.defaultIssueCategory || issueCategory,
          issuedTo: matchedDept.name,
          departmentId: matchedDept.id,
          departmentName: matchedDept.name,
          slipNo: issueSlipNo.trim(),
          reason: issueReason.trim() || `${matchedDept.name} issue`,
          createdBy: userProfile?.email || userProfile?.name || "stock-manager",
        })
        toast({
          title: "Department Issue Logged",
          description: `-${issueConverted.qty} ${issueConverted.targetUnit} ${ing.name} → ${matchedDept.name}`,
        })
      }
      setIssueQty("")
      setIssueSlipNo("")
      setIssueReason("")
    } catch (err: any) {
      reportStockWriteError(err, "Save failed")
    } finally {
      setSavingIssue(false)
    }
  }

  const handleSelectIssueDepartment = (dept: StockIssueDepartment) => {
    setIssueTargetType("vendor_department")
    setIssueDepartmentId(dept.id)
    setIssueCategory(dept.defaultIssueCategory)
  }

  const handleAddDepartment = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!allowed(can.manageDepartments, "manage departments")) return
    const cleanName = newDeptName.trim()
    if (!cleanName) {
      toast({ title: "Enter a department or kitchen name", variant: "destructive" })
      return
    }
    setSavingDept(true)
    try {
      const linkedCompany =
        newDeptCompanyId !== "NONE"
          ? dataset.companies.find((c) => c.id === newDeptCompanyId)
          : undefined
      const code =
        newDeptCode.trim().toUpperCase() ||
        cleanName
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, "-")
          .slice(0, 14)
      const id = await stockService.addDepartment({
        name: cleanName,
        code,
        type: newDeptType,
        targetType: linkedCompany ? "client_site" : "vendor_department",
        defaultIssueCategory: newDeptCategory,
        ...(linkedCompany ? { companyId: linkedCompany.id, companyName: linkedCompany.name } : {}),
        description: newDeptDesc.trim() || undefined,
        color: "indigo",
        sortOrder: dataset.departments.length + 1,
        isActive: true,
      })
      setIssueTargetType("vendor_department")
      setIssueDepartmentId(id)
      setIssueCategory(newDeptCategory)
      setNewDeptName("")
      setNewDeptCode("")
      setNewDeptDesc("")
      setNewDeptCompanyId("NONE")
      setAddDeptOpen(false)
      toast({
        title: "Department Added Live",
        description: `${cleanName} saved to Firestore stock_issue_departments.`,
      })
    } catch (err: any) {
      toast({ title: "Failed to add department", description: err?.message, variant: "destructive" })
    } finally {
      setSavingDept(false)
    }
  }

  const handleSaveOpening = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!allowed(can.editOpening, "change opening stock")) return
    const ing = ingredientsById.get(openIngId)
    const qty = Number(openQty)
    if (!ing || !Number.isFinite(qty) || qty < 0) {
      toast({ title: "Select ingredient & valid opening qty", variant: "destructive" })
      return
    }
    setSavingOpen(true)
    try {
      const unit = getCanonicalIngredientUnit(ing)
      const rate = getEffectiveIngredientPrice(ing, openDate).price
      await stockService.upsertOpeningSnapshots([
        {
          effectiveDate: openDate,
          ingredientId: ing.id,
          ingredientName: ing.name,
          unit,
          openingQty: qty,
          rate,
          openingAmount: roundAmt(qty * rate),
          source: "manual",
          notes: openNotes.trim(),
          createdBy: userProfile?.email || userProfile?.name || "stock-manager",
        },
      ])
      setOpenQty("")
      setOpenNotes("")
      toast({ title: "Opening Snapshot Saved", description: `${ing.name} = ${qty} ${unit} on ${openDate}` })
      await loadAll(true)
    } catch (err: any) {
      reportStockWriteError(err, "Failed to save opening stock")
    } finally {
      setSavingOpen(false)
    }
  }

  const handleCarryForwardClosing = async () => {
    if (!allowed(can.editOpening, "change opening stock")) return
    const nextDate = addDaysIso(toDate, 1)
    const eligible = ledger.rows.filter((r) => carryIncludeZeros || Math.abs(r.closingQty) > 0.0001)
    if (eligible.length === 0) {
      toast({ title: "Nothing to carry forward", variant: "destructive" })
      return
    }
    setCarryingForward(true)
    try {
      const count = await stockService.upsertOpeningSnapshots(
        eligible.map((r) => ({
          effectiveDate: nextDate,
          ingredientId: r.ingredientId,
          ingredientName: r.ingredientName,
          unit: r.unit,
          openingQty: Math.max(0, r.closingQty),
          rate: r.rate,
          openingAmount: roundAmt(Math.max(0, r.closingQty) * r.rate),
          source: "carry_forward",
          notes: `Carried forward from closing of ${toDate}`,
          createdBy: userProfile?.email || userProfile?.name || "stock-manager",
        }))
      )
      setCarryForwardModalOpen(false)
      toast({
        title: "Opening Stock Rolled Forward",
        description: `Saved ${count} opening balances on ${nextDate} from ${toDate} closing stock.`,
      })
      await loadAll(true)
    } catch (err: any) {
      reportStockWriteError(err, "Carry forward failed")
    } finally {
      setCarryingForward(false)
    }
  }

  const handlePreviewDispatch = async () => {
    setLoadingDispatch(true)
    setDispatchPreview(null)
    setDispatchStatusText("")
    try {
      const dispatchDoc = await stockService.loadDispatchForDate(dispatchDate)
      if (!dispatchDoc || !Array.isArray(dispatchDoc.companies) || dispatchDoc.companies.length === 0) {
        setDispatchPreview([])
        setDispatchStatusText(`No Daily Dispatch saved on ${dispatchDate} yet.`)
        return
      }
      const rows = computeDispatchConsumptionPreview({
        companiesDispatch: dispatchDoc.companies,
        recipes: dataset.recipes,
        ingredients: dataset.ingredients,
        targetDate: dispatchDate,
        storeAliasesByMaster: dataset.storeAliasesByMaster,
        sqlAliasesByMaster: dataset.sqlAliasesByMaster,
      })
      setDispatchPreview(rows)
      setDispatchStatusText(
        `Calculated ${rows.length} raw ERP ingredients from Dispatch (${dispatchDoc.status || "saved"}) on ${dispatchDate}.`
      )
    } catch (err: any) {
      toast({ title: "Dispatch preview failed", description: err?.message, variant: "destructive" })
    } finally {
      setLoadingDispatch(false)
    }
  }

  const handleImportDispatchDraft = async () => {
    if (!allowed(can.createIssue, "record issues")) return
    if (!dispatchPreview || dispatchPreview.length === 0) return
    setImportingDispatch(true)
    try {
      const defaultSvc =
        dataset.services.find((s) => /lunch/i.test(s.name)) || dataset.services[0] || null
      const count = await stockService.addIssuesBatch(
        dispatchPreview.map((r) => ({
          date: dispatchDate,
          ingredientId: r.ingredientId,
          ingredientName: r.ingredientName,
          unit: r.unit,
          qty: r.qty,
          inputQty: r.qty,
          inputUnit: r.unit,
          rate: r.rate,
          amount: r.amount,
          targetType: defaultSvc ? "meal_service" : "vendor_department",
          issueCategory: "Ad-hoc Kitchen",
          issuedTo: defaultSvc?.name || "Lunch",
          ...(defaultSvc ? { serviceId: defaultSvc.id, serviceName: defaultSvc.name } : {}),
          slipNo: `DSP-${dispatchDate}`,
          reason: `Auto-calculated from Dispatch (${r.usedInDishes.slice(0, 3).join(", ")}${r.usedInDishes.length > 3 ? "…" : ""})`,
          createdBy: userProfile?.email || userProfile?.name || "stock-manager",
        }))
      )
      toast({
        title: "Dispatch Issues Imported as Consumption",
        description: `Added ${count} issue/consumption lines for ${dispatchDate}.`,
      })
    } catch (err: any) {
      reportStockWriteError(err, "Import failed")
    } finally {
      setImportingDispatch(false)
    }
  }

  const handleExportExcel = async () => {
    if (!allowed(can.exportReports, "export stock reports")) return
    setExporting(true)
    try {
      await downloadStockReportExcel({
        fromDate,
        toDate,
        ledger,
        rowsToExport: filteredLedgerRows,
        purchases: dataset.purchases,
        consumptions: dataset.consumptions,
        issues: dataset.issues,
        ingredientsById,
      })
      toast({
        title: "Stock Workbook Downloaded",
        description: "Includes Closing Stock (Qty), Closing Amount (₹), Purchases, Consumption & Random Issues.",
      })
    } catch (err: any) {
      toast({ title: "Excel Export Failed", description: err?.message, variant: "destructive" })
    } finally {
      setExporting(false)
    }
  }

  const handleDownloadMultiDateTemplate = async () => {
    setExportingTemplate(true)
    try {
      const monthIso = (toDate || fromDate || todayIso()).slice(0, 7)
      await downloadMultiDateTemplateExcel({
        monthIso,
        fromDate,
        toDate,
        ingredients: dataset.ingredients,
        templates: dataset.templates,
        storeAliasesByMaster: dataset.storeAliasesByMaster,
        sqlAliasesByMaster: dataset.sqlAliasesByMaster,
        ledgerRows: ledger.rows,
        snapshots: dataset.snapshots,
        purchases: dataset.purchases,
        issues: dataset.issues,
        services: dataset.services,
        departments: dataset.departments,
        companies: dataset.companies,
        displayMode: ledgerViewMode,
      })
      toast({
        title: "Multi-Date Linked Workbook Downloaded",
        description: `Includes Setup & Sources (${monthIso}), Date Report, Period Summary & All Transactions (10-Col Unified Ledger) with 3-Way Dropdowns.`,
      })
    } catch (err: any) {
      toast({ title: "Template Download Failed", description: err?.message, variant: "destructive" })
    } finally {
      setExportingTemplate(false)
    }
  }

  const handleGenerateDateWiseSheet = async () => {
    if (!allowed(can.exportReports, "export stock reports")) return
    setExportingDateWise(true)
    try {
      const targetDate = toDate || fromDate || todayIso()
      await downloadDateWiseSheetExcel({
        targetDate,
        ingredients: dataset.ingredients,
        templates: dataset.templates,
        storeAliasesByMaster: dataset.storeAliasesByMaster,
        sqlAliasesByMaster: dataset.sqlAliasesByMaster,
        ledgerRows: ledger.rows,
        snapshots: dataset.snapshots,
        purchases: dataset.purchases,
        issues: dataset.issues,
        services: dataset.services,
        departments: dataset.departments,
        companies: dataset.companies,
        displayMode: ledgerViewMode,
      })
      toast({
        title: `Date-Wise Sheet Generated (${targetDate})`,
        description:
          "100% Excel formula-driven Date-Wise Sheet with Master Dropdowns, Red unmapped highlight & Service Opening/Closing.",
      })
    } catch (err: any) {
      toast({ title: "Date-Wise Sheet Failed", description: err?.message, variant: "destructive" })
    } finally {
      setExportingDateWise(false)
    }
  }

  const periodPurchases = useMemo(() => {
    const q = purchSearch.trim().toLowerCase()
    return dataset.purchases
      .filter((p) => p.date >= fromDate && p.date <= toDate)
      .filter(
        (p) =>
          !q ||
          p.ingredientName.toLowerCase().includes(q) ||
          (p.supplierName || "").toLowerCase().includes(q) ||
          (p.invoiceNo || "").toLowerCase().includes(q)
      )
      .sort((a, b) => b.date.localeCompare(a.date))
  }, [dataset.purchases, fromDate, toDate, purchSearch])

  const periodIssuesInDateRange = useMemo(() => {
    return dataset.issues.filter((i) => i.date >= fromDate && i.date <= toDate)
  }, [dataset.issues, fromDate, toDate])

  const departmentSummary = useMemo(
    () =>
      computeDepartmentIssueSummary({
        issues: periodIssuesInDateRange,
        departments: dataset.departments,
        services: dataset.services,
        fromDate,
        toDate,
      }),
    [periodIssuesInDateRange, dataset.departments, dataset.services, fromDate, toDate]
  )

  const mealServiceSummary = useMemo(
    () => departmentSummary.filter((d) => d.targetPillar === "meal_service"),
    [departmentSummary]
  )
  const vendorDeptSummary = useMemo(
    () => departmentSummary.filter((d) => d.targetPillar === "vendor_department"),
    [departmentSummary]
  )
  const clientSiteSummary = useMemo(
    () => departmentSummary.filter((d) => d.targetPillar === "client_site"),
    [departmentSummary]
  )

  const categorySummary = useMemo(
    () => computeCategoryLedgerSummary(ledger.rows),
    [ledger.rows]
  )

  const visibleCategorySummary = useMemo(() => {
    return categorySummary.filter((c) => {
      if (excludeFreshProduce && c.isFreshProduce) return false
      if (hideZeroCategories) {
        return (
          c.activeSkus > 0 ||
          Math.abs(c.openingAmount) > 0.01 ||
          Math.abs(c.purchaseAmount) > 0.01 ||
          Math.abs(c.consumptionAmount) > 0.01 ||
          Math.abs(c.issueAmount) > 0.01
        )
      }
      return true
    })
  }, [categorySummary, excludeFreshProduce, hideZeroCategories])

  const totalPeriodIssueSlipAmount = useMemo(
    () => roundAmt(periodIssuesInDateRange.reduce((acc, i) => acc + (Number(i.amount) || 0), 0)),
    [periodIssuesInDateRange]
  )

  const inspectedDeptRow = useMemo(
    () =>
      departmentSummary.find((d) => d.departmentId === selectedDeptInspect) ||
      departmentSummary[0] ||
      null,
    [departmentSummary, selectedDeptInspect]
  )

  const inspectedDeptIssues = useMemo(() => {
    if (!inspectedDeptRow) return []
    return periodIssuesInDateRange
      .filter((i) => getIssueBucketKey(i, dataset.departments) === inspectedDeptRow.departmentId)
      .sort((a, b) => b.amount - a.amount)
  }, [periodIssuesInDateRange, inspectedDeptRow, dataset.departments])

  const periodIssues = useMemo(() => {
    const q = issueSearch.trim().toLowerCase()
    return periodIssuesInDateRange
      .filter((i) => {
        if (issueDeptFilter === "ALL") return true
        return getIssueBucketKey(i, dataset.departments) === issueDeptFilter
      })
      .filter(
        (i) =>
          !q ||
          i.ingredientName.toLowerCase().includes(q) ||
          i.issuedTo.toLowerCase().includes(q) ||
          (i.serviceName || "").toLowerCase().includes(q) ||
          (i.companyName || "").toLowerCase().includes(q) ||
          (i.buildingName || "").toLowerCase().includes(q) ||
          i.issueCategory.toLowerCase().includes(q) ||
          i.reason.toLowerCase().includes(q)
      )
      .sort((a, b) => b.date.localeCompare(a.date))
  }, [periodIssuesInDateRange, dataset.departments, issueDeptFilter, issueSearch])

  const filteredSnapshots = useMemo(() => {
    const q = openSearch.trim().toLowerCase()
    return dataset.snapshots
      .filter((s) => !q || s.ingredientName.toLowerCase().includes(q) || s.effectiveDate.includes(q))
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || a.ingredientName.localeCompare(b.ingredientName))
  }, [dataset.snapshots, openSearch])

  const openImport = (mode: StockImportMode) => {
    if (!allowed(can.importWorkbook, "import workbooks")) return
    setImportMode(mode)
    setImportOpen(true)
  }

  const jumpQuickAction = (row: StockLedgerRow, target: "purchases" | "issues" | "opening") => {
    if (target === "purchases") {
      setPurchIngId(row.ingredientId)
      setPurchDate(toDate)
      if (row.isNegative) {
        setPurchQty(String(roundAmt(Math.abs(row.closingQty))))
      }
      setActiveTab("purchases")
    } else if (target === "issues") {
      setIssueIngId(row.ingredientId)
      setIssueDate(toDate)
      setActiveTab("issues")
    } else {
      setOpenIngId(row.ingredientId)
      setOpenQty(String(Math.max(0, row.closingQty)))
      setActiveTab("opening")
    }
  }

  // Collections every stock entry form on this page picks from (same as Record Issue / Purchase).
  const entryRefs: StockEntryRefs = useMemo(
    () => ({
      ingredientsById,
      services: dataset.services,
      subServices: dataset.subServices,
      departments: dataset.departments,
      companies: dataset.companies,
      buildings: dataset.buildings,
      suppliers: dataset.suppliers,
      knownSuppliers: [
        ...new Set(
          [...dataset.suppliers.map((x) => x.name), ...dataset.purchases.map((x) => x.supplierName || "")]
            .map((x) => x.trim())
            .filter(Boolean)
        ),
      ].sort(),
      isApprover: Boolean(reviewSummary?.isApprover),
      userLabel: userProfile?.email || userProfile?.name || "stock-manager",
    }),
    [ingredientsById, dataset, reviewSummary?.isApprover, userProfile?.email, userProfile?.name]
  )

  if (loading) {
    return (
      <div className="space-y-5 max-w-[1600px] mx-auto pb-12 animate-in fade-in duration-300">
        {/* Header Skeleton */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white border rounded-xl p-4 shadow-sm">
          <div className="space-y-2.5 flex-1">
            <div className="flex items-center gap-2.5">
              <div className="h-7 w-7 rounded-lg bg-indigo-100 animate-pulse" />
              <div className="h-6 w-64 rounded-md bg-slate-200 animate-pulse" />
              <div className="h-5 w-44 rounded-full bg-emerald-100/70 animate-pulse" />
              <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-200 gap-1.5">
                <Loader2 className="h-3 w-3 animate-spin" />
                Hydrating Redis Stock Cache...
              </Badge>
            </div>
            <div className="h-3.5 w-3/4 max-w-xl rounded bg-slate-100 animate-pulse" />
          </div>
          <div className="flex items-center gap-2">
            <div className="h-8 w-24 rounded-md bg-slate-100 animate-pulse" />
            <div className="h-8 w-40 rounded-md bg-slate-100 animate-pulse" />
            <div className="h-8 w-44 rounded-md bg-emerald-100/70 animate-pulse" />
          </div>
        </div>

        {/* Date Filter Bar Skeleton */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border rounded-xl p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="h-8 w-36 rounded-md bg-white border animate-pulse" />
            <div className="h-8 w-36 rounded-md bg-white border animate-pulse" />
            <div className="h-8 w-20 rounded-md bg-white border animate-pulse" />
            <div className="h-8 w-24 rounded-md bg-white border animate-pulse" />
          </div>
          <div className="h-8 w-48 rounded-md bg-white border animate-pulse" />
        </div>

        {/* 5 KPI Summary Card Skeletons */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          {Array.from({ length: 5 }).map((_, idx) => (
            <Card key={idx} className="border-slate-200">
              <CardContent className="p-3.5 space-y-2">
                <div className="h-3 w-24 rounded bg-slate-200 animate-pulse" />
                <div className="h-6 w-32 rounded bg-slate-200 animate-pulse" />
                <div className="h-3 w-20 rounded bg-slate-100 animate-pulse" />
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Ledger Table Skeleton */}
        <Card>
          <CardHeader className="pb-3 border-b space-y-3">
            <div className="flex justify-between items-center">
              <div className="space-y-1.5">
                <div className="h-5 w-72 rounded bg-slate-200 animate-pulse" />
                <div className="h-3.5 w-96 rounded bg-slate-100 animate-pulse" />
              </div>
              <div className="h-8 w-64 rounded-lg bg-slate-100 animate-pulse" />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <div className="md:col-span-4 h-9 rounded-md bg-slate-100 animate-pulse" />
              <div className="md:col-span-3 h-9 rounded-md bg-slate-100 animate-pulse" />
              <div className="md:col-span-3 h-9 rounded-md bg-slate-100 animate-pulse" />
              <div className="md:col-span-2 h-9 rounded-md bg-rose-50 animate-pulse" />
            </div>
          </CardHeader>
          <CardContent className="p-4 space-y-3">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-3 items-center py-2 border-b last:border-0">
                <div className="col-span-4 space-y-1.5">
                  <div className="h-4 w-44 rounded bg-slate-200 animate-pulse" />
                  <div className="h-3 w-28 rounded bg-slate-100 animate-pulse" />
                </div>
                <div className="col-span-1 h-4 rounded bg-slate-100 animate-pulse" />
                <div className="col-span-2 h-4 rounded bg-slate-100 animate-pulse" />
                <div className="col-span-2 h-4 rounded bg-slate-100 animate-pulse" />
                <div className="col-span-2 h-4 rounded bg-slate-200 animate-pulse" />
                <div className="col-span-1 h-6 rounded bg-slate-100 animate-pulse" />
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    )
  }

  const trailPermissions = {
    createPurchase: can.createPurchase,
    createIssue: can.createIssue,
    editOpening: can.editOpening,
    editPurchase: can.editPurchase,
    deletePurchase: can.deletePurchase,
    editIssue: can.editIssue,
    deleteIssue: can.deleteIssue,
  }

  /** A ledger number that opens (or switches) the drill-down for its row. */
  const drillCell = (row: StockLedgerRow, section: DrilldownSection, label: string, color: string) => {
    const active = drill?.ingredientId === row.ingredientId && drill.section === section
    return (
      <button
        type="button"
        title="Show where this comes from and change entries"
        onClick={() => setDrill(active ? null : { ingredientId: row.ingredientId, section })}
        className={`tabular-nums underline decoration-dotted underline-offset-2 hover:decoration-solid ${color} ${
          active ? "rounded bg-white px-1 ring-1 ring-indigo-400" : ""
        }`}
      >
        {label}
      </button>
    )
  }

  /** Edit / delete buttons for a row in the Purchases, Issues and Opening lists. */
  const rowEditButtons = (key: string, canEditRow: boolean, canDeleteRow: boolean, what: string) => (
    <div className="inline-flex items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-7 w-7"
        disabled={!canEditRow}
        title={canEditRow ? `Edit ${what}` : `Your role cannot edit ${what}s`}
        onClick={() => setRowEdit(rowEdit?.key === key && rowEdit.mode === "edit" ? null : { key, mode: "edit" })}
      >
        <Pencil className="h-3.5 w-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-rose-600"
        disabled={!canDeleteRow}
        title={canDeleteRow ? `Delete ${what}` : `Your role cannot delete ${what}s`}
        onClick={() => setRowEdit(rowEdit?.key === key && rowEdit.mode === "delete" ? null : { key, mode: "delete" })}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  )

  const finishRowEdit = async () => {
    setRowEdit(null)
    await reloadAfterChange()
  }

  return (
    <StockEntryRefsProvider value={entryRefs}>
    <div className="space-y-5 max-w-[1600px] mx-auto pb-12">
      {/* ─── Header ────────────────────────────────────────────────────────── */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white border rounded-xl p-4 shadow-sm">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Package className="h-6 w-6 text-indigo-600" />
            <h1 className="text-xl md:text-2xl font-bold text-slate-900">
              INhouseFM Stock Management
            </h1>
            <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-50">
              Unified 3-Way ERP Names ({dataset.ingredients.length} items)
            </Badge>
            <Badge
              variant="outline"
              className={
                liveConnected
                  ? "bg-teal-50 text-teal-700 border-teal-200 gap-1"
                  : "bg-slate-50 text-slate-600 border-slate-200 gap-1"
              }
            >
              <Radio className={`h-3 w-3 ${liveConnected ? "animate-pulse text-emerald-600" : ""}`} />
              {liveConnected
                ? `Live (${dataset.services.length} Services · ${dataset.departments.length} Depts · ${dataset.companies.length} Companies)`
                : "Syncing..."}
            </Badge>
            <Badge
              variant="outline"
              className={
                cacheMeta.cacheSource === "redis"
                  ? "bg-indigo-50 text-indigo-700 border-indigo-200 gap-1"
                  : cacheMeta.cacheSource === "memory"
                  ? "bg-sky-50 text-sky-700 border-sky-200 gap-1"
                  : "bg-slate-50 text-slate-600 border-slate-200 gap-1"
              }
              title="Server cache engine backing date queries and search"
            >
              <Database className="h-3 w-3" />
              {cacheMeta.cacheSource === "redis"
                ? `Redis Cached · ${cacheMeta.latencyMs}ms`
                : cacheMeta.cacheSource === "memory"
                ? `Cache Ready · ${cacheMeta.latencyMs}ms`
                : `Direct Sync · ${cacheMeta.latencyMs}ms`}
            </Badge>
          </div>
          <p className="text-xs md:text-sm text-slate-600 mt-1">
            Formula: <strong>Closing = Opening + Purchase − Consumption (Sum of Issues)</strong> · Issues flow into InHouse Vendor Departments or Client Companies/Buildings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => loadAll(true)} disabled={refreshing}>
            <RefreshCw className={`h-4 w-4 mr-1.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {can.editOpening && (
            <Button variant="outline" size="sm" onClick={() => setCarryForwardModalOpen(true)}>
              <ArrowRightLeft className="h-4 w-4 mr-1.5 text-indigo-600" />
              Carry Closing → Opening
            </Button>
          )}
          {can.importWorkbook && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => openImport("workbook")}
              className="border-indigo-200 text-indigo-700 hover:bg-indigo-50"
            >
              <Upload className="h-4 w-4 mr-1.5" />
              Upload Workbook
            </Button>
          )}
          {can.exportReports && (
            <>
          <Button
            variant="outline"
            size="sm"
            onClick={handleGenerateDateWiseSheet}
            disabled={exportingDateWise}
            className="border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100"
          >
            {exportingDateWise ? (
              <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
            ) : (
              <Calendar className="h-4 w-4 mr-1.5 text-amber-700" />
            )}
            Generate Date-Wise Sheet ({toDate})
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleDownloadMultiDateTemplate}
            disabled={exportingTemplate}
          >
            {exportingTemplate ? (
              <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
            ) : (
              <FileSpreadsheet className="h-4 w-4 mr-1.5 text-emerald-700" />
            )}
            Multi-Date Template
          </Button>
            </>
          )}
          <Button variant="outline" size="sm" onClick={() => setStockCardOpen(true)}>
            <FileSpreadsheet className="h-4 w-4 mr-1.5 text-emerald-700" />
            Daily Stock Card
          </Button>
          <PageMailButton page="stock-management" label="Email report" />
          {can.exportReports && (
            <Button size="sm" onClick={handleExportExcel} disabled={exporting} className="bg-emerald-700 hover:bg-emerald-800 text-white">
              {exporting ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Download className="h-4 w-4 mr-1.5" />}
              Export Excel (Qty + Amount ₹)
            </Button>
          )}
        </div>
      </div>

      {/* ─── Date Period & Quick Entry Bar ─────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border rounded-xl p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border rounded-md px-2 py-1">
            <Calendar className="h-3.5 w-3.5 text-indigo-600" />
            <span>Check Day:</span>
            <input
              type="date"
              value={fromDate === toDate ? toDate : ""}
              onChange={(e) => {
                const picked = e.target.value
                if (!picked) return
                setFromDate(picked)
                setToDate(picked)
              }}
              aria-label="Check single day closing stock"
              className="text-xs font-semibold text-slate-900 bg-transparent border-0 focus:outline-none cursor-pointer"
            />
          </div>
          <div className="h-5 w-px bg-slate-200 hidden sm:block" />
          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
            <span>Range:</span>
          </div>
          <Input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-36 h-8 text-xs bg-white"
          />
          <span className="text-xs text-slate-500">to</span>
          <Input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-36 h-8 text-xs bg-white"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs bg-white"
            onClick={() => {
              const t = todayIso()
              setFromDate(t)
              setToDate(t)
            }}
          >
            Today
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs bg-white"
            onClick={() => {
              const y = addDaysIso(todayIso(), -1)
              setFromDate(y)
              setToDate(y)
            }}
          >
            Yesterday
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs bg-white"
            onClick={() => {
              setFromDate("2026-12-01")
              setToDate("2026-12-01")
            }}
          >
            01 Dec
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs bg-white"
            onClick={() => {
              const t = todayIso()
              setFromDate(monthStartIso(t))
              setToDate(t)
            }}
          >
            This Month
          </Button>
          {dateSyncing && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-medium">
              <Loader2 className="h-3 w-3 animate-spin" />
              Loading cached day...
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select value={ledgerViewMode} onValueChange={(v) => setLedgerViewMode(v as any)}>
            <SelectTrigger className="h-8 text-xs w-44 bg-white" aria-label="Swap View Mode between Qty Only and Amount Only">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="both">View: Qty + Amount (₹)</SelectItem>
              <SelectItem value="qty">View: Quantity Only</SelectItem>
              <SelectItem value="amount">View: Amount Only (₹)</SelectItem>
            </SelectContent>
          </Select>
          <Select value={valuationMode} onValueChange={(v) => setValuationMode(v as any)}>
            <SelectTrigger className="h-8 text-xs w-48 bg-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="erp_rate">Valuation: ERP Master Rate</SelectItem>
              <SelectItem value="actual_purchase">Valuation: Actual Entry Amt</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" className="h-8 text-xs bg-white" onClick={() => setActiveTab("purchases")}>
            <Plus className="h-3.5 w-3.5 mr-1 text-emerald-600" /> Purchase
          </Button>
          <Button size="sm" variant="outline" className="h-8 text-xs bg-white" onClick={() => setActiveTab("issues")}>
            <Plus className="h-3.5 w-3.5 mr-1 text-rose-600" /> Record Issue (= Consumption)
          </Button>
        </div>
      </div>

      {/* ─── KPI Strip ─────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <Card className="border-slate-200">
          <CardContent className="p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Opening Stock Value</div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">₹{fmtInr(filteredTotals.openAmt)}</div>
            <div className="text-[11px] text-slate-400">As of {fromDate}</div>
          </CardContent>
        </Card>
        <Card className="border-emerald-200 bg-emerald-50/30">
          <CardContent className="p-3.5">
            <div className="text-[11px] font-medium text-emerald-700">Purchases (IN)</div>
            <div className="text-lg font-bold text-emerald-800 mt-0.5">+₹{fmtInr(filteredTotals.purchAmt)}</div>
            <div className="text-[11px] text-emerald-600">{periodPurchases.length} entries</div>
          </CardContent>
        </Card>
        <Card className="border-rose-200 bg-rose-50/30">
          <CardContent className="p-3.5">
            <div className="text-[11px] font-medium text-rose-700">Consumption (Sum of Issues)</div>
            <div className="text-lg font-bold text-rose-800 mt-0.5">-₹{fmtInr(filteredTotals.consAmt)}</div>
            <div className="text-[11px] text-rose-600">
              {periodIssuesInDateRange.length} issues across {departmentSummary.filter((d) => d.slipCount > 0).length} depts · Slips: ₹{fmtInr(totalPeriodIssueSlipAmount)}
            </div>
          </CardContent>
        </Card>
        <Card className="border-indigo-200 bg-indigo-50/40">
          <CardContent className="p-3.5">
            <div className="text-[11px] font-medium text-indigo-700">Closing Stock Value</div>
            <div className="text-lg font-bold text-indigo-900 mt-0.5">₹{fmtInr(filteredTotals.closeAmt)}</div>
            <div className="text-[11px] text-indigo-600">As of {toDate}</div>
          </CardContent>
        </Card>
        <Card className={ledger.totals.negativeItems > 0 ? "border-rose-200 bg-rose-50/30" : "border-slate-200"}>
          <CardContent className="p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Inventory Health</div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {filteredLedgerRows.length} <span className="text-xs font-normal text-slate-500">shown</span>
            </div>
            <div className="text-[11px] flex items-center gap-1 mt-0.5">
              {ledger.totals.negativeItems > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("ledger")
                    setActivityFilter("negative_only")
                    setLedgerPage(1)
                  }}
                  className="text-rose-600 hover:text-rose-700 font-semibold flex items-center gap-1 hover:underline cursor-pointer"
                >
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>{ledger.totals.negativeItems} negative on {toDate} · Inspect</span>
                </button>
              ) : (
                <span className="text-emerald-600">All closing qty balanced</span>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* ─── Main 6-Tab Stock Console ─────────────────────────────────────── */}
      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as any)}>
        <TabsList className="grid w-full grid-cols-2 md:grid-cols-7 h-auto p-1 bg-slate-100">
          <TabsTrigger value="ledger" className="gap-1.5 py-2 text-xs">
            <IndianRupee className="h-3.5 w-3.5" />
            Closing Stock ({filteredLedgerRows.length})
          </TabsTrigger>
          <TabsTrigger value="categories" className="gap-1.5 py-2 text-xs">
            <Layers className="h-3.5 w-3.5" />
            Category &amp; Dept ({departmentSummary.length})
          </TabsTrigger>
          <TabsTrigger value="issues" className="gap-1.5 py-2 text-xs">
            <ArrowRightLeft className="h-3.5 w-3.5" />
            Issues / Consumption ({periodIssuesInDateRange.length})
          </TabsTrigger>
          <TabsTrigger value="purchases" className="gap-1.5 py-2 text-xs">
            <ShoppingCart className="h-3.5 w-3.5" />
            Purchases ({periodPurchases.length})
          </TabsTrigger>
          <TabsTrigger value="opening" className="gap-1.5 py-2 text-xs">
            <History className="h-3.5 w-3.5" />
            Opening ({dataset.snapshots.length})
          </TabsTrigger>
          <TabsTrigger value="variance" className="gap-1.5 py-2 text-xs">
            <Truck className="h-3.5 w-3.5" />
            Dispatch Variance
          </TabsTrigger>
          <TabsTrigger value="review" className="gap-1.5 py-2 text-xs">
            <ShieldAlert className="h-3.5 w-3.5" />
            Changes to review
            {reviewSummary && reviewSummary.pendingReview + reviewSummary.pendingRequests > 0 && (
              <Badge className="ml-1 h-4 px-1.5 text-[10px] bg-amber-500 hover:bg-amber-500">
                {reviewSummary.pendingReview + reviewSummary.pendingRequests}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 1: CLOSING STOCK LEDGER (QTY & AMOUNT WISE)
        ═══════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="ledger" className="mt-4 space-y-4">
          <Card>
            <CardHeader className="pb-3 border-b space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-base">
                    Unified Closing Stock Register (Qty &amp; Amount Wise)
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Shows every ERP Ingredient with Store &amp; Old SQL alias search. Click any item to inspect full date-wise movements.
                  </CardDescription>
                </div>

                {/* Sheet Mode Toggle: Combined vs Qty Only vs Amount Only */}
                <div className="inline-flex rounded-lg border p-0.5 bg-slate-50 self-start">
                  <Button
                    type="button"
                    size="sm"
                    variant={ledgerViewMode === "both" ? "default" : "ghost"}
                    className="h-7 text-xs px-2.5"
                    onClick={() => setLedgerViewMode("both")}
                  >
                    Qty + Amount
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={ledgerViewMode === "qty" ? "default" : "ghost"}
                    className="h-7 text-xs px-2.5"
                    onClick={() => setLedgerViewMode("qty")}
                  >
                    Qty Wise Only
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={ledgerViewMode === "amount" ? "default" : "ghost"}
                    className="h-7 text-xs px-2.5"
                    onClick={() => setLedgerViewMode("amount")}
                  >
                    Amount Wise (₹)
                  </Button>
                </div>
              </div>

              {/* Filter Toolbar */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
                <div className="md:col-span-4 relative">
                  {isSearchingLedger ? (
                    <Loader2 className="h-4 w-4 text-indigo-600 animate-spin absolute left-3 top-2.5" />
                  ) : (
                    <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
                  )}
                  <Input
                    value={ledgerSearch}
                    onChange={(e) => setLedgerSearch(e.target.value)}
                    placeholder="Search ERP name, Store name, Old SQL, supplier..."
                    className="pl-9 pr-8 h-9 text-xs"
                  />
                  {ledgerSearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setLedgerSearch("")
                        setDebouncedLedgerSearch("")
                        setIsSearchingLedger(false)
                        setLedgerPage(1)
                      }}
                      aria-label="Clear ledger search"
                      className="text-slate-400 hover:text-slate-700 absolute right-2.5 top-2.5"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <div className="md:col-span-2">
                  <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue placeholder="All Categories" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">All Categories ({categoriesList.length})</SelectItem>
                      {categoriesList.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="md:col-span-2">
                  <Select value={activityFilter} onValueChange={(v) => setActivityFilter(v as any)}>
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="has_stock_or_activity">Hide Zero-Balance &amp; Idle</SelectItem>
                      <SelectItem value="period_activity">Active in Period Only</SelectItem>
                      <SelectItem value="negative_only">Negative Closing Only ({ledger.totals.negativeItems})</SelectItem>
                      <SelectItem value="all">All Master Ingredients ({ledger.rows.length})</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="md:col-span-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={activityFilter === "negative_only" ? "destructive" : "outline"}
                    onClick={() => {
                      setActivityFilter((prev) =>
                        prev === "negative_only" ? "has_stock_or_activity" : "negative_only"
                      )
                      setLedgerPage(1)
                    }}
                    className={`w-full h-9 text-xs gap-1.5 ${
                      activityFilter !== "negative_only" && ledger.totals.negativeItems > 0
                        ? "border-rose-300 text-rose-700 bg-rose-50 hover:bg-rose-100"
                        : ""
                    }`}
                  >
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>Negative Closing ({ledger.totals.negativeItems})</span>
                  </Button>
                </div>
                <label className="md:col-span-2 flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none border rounded-md px-2.5 h-9 bg-slate-50">
                  <Checkbox
                    checked={excludeFreshProduce}
                    onCheckedChange={(v) => setExcludeFreshProduce(Boolean(v))}
                  />
                  <span>Excl. Fresh Veg</span>
                </label>
              </div>

              {(isSearchingLedger || dateSyncing || activityFilter === "negative_only") && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    {isSearchingLedger && (
                      <span className="inline-flex items-center gap-1.5 text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md px-2.5 py-1">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Searching Redis cache for &quot;{ledgerSearch.trim()}&quot;...
                      </span>
                    )}
                    {activityFilter === "negative_only" && (
                      <span className="inline-flex items-center gap-1.5 text-rose-800 bg-rose-50 border border-rose-200 rounded-md px-2.5 py-1 font-medium">
                        <AlertTriangle className="h-3.5 w-3.5 text-rose-600" />
                        Showing {filteredLedgerRows.length} negative closing item(s) for {fromDate === toDate ? toDate : `${fromDate} → ${toDate}`}. Use +Purch or Inspect to resolve opening/purchase shortages.
                      </span>
                    )}
                  </div>
                  {activityFilter === "negative_only" && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs text-slate-600"
                      onClick={() => {
                        setActivityFilter("has_stock_or_activity")
                        setLedgerPage(1)
                      }}
                    >
                      Show All Stock Items
                    </Button>
                  )}
                </div>
              )}
            </CardHeader>

            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-slate-900 text-white">
                    <TableRow className="hover:bg-slate-900">
                      <TableHead className="text-white text-xs min-w-[230px]">ERP Ingredient</TableHead>
                      <TableHead className="text-white text-xs w-16">Unit</TableHead>
                      <TableHead className="text-white text-xs text-right w-24">Rate (₹)</TableHead>
                      {ledgerViewMode !== "amount" && (
                        <>
                          <TableHead className="text-white text-xs text-right">Open Qty</TableHead>
                          <TableHead className="text-emerald-300 text-xs text-right">Purch Qty</TableHead>
                          <TableHead className="text-rose-300 text-xs text-right">Cons Qty (Issues)</TableHead>
                          <TableHead className="text-indigo-200 text-xs text-right font-bold">Close Qty</TableHead>
                        </>
                      )}
                      {ledgerViewMode !== "qty" && (
                        <>
                          <TableHead className="text-white text-xs text-right">Open ₹</TableHead>
                          <TableHead className="text-emerald-300 text-xs text-right">Purch ₹</TableHead>
                          <TableHead className="text-rose-300 text-xs text-right">Cons ₹ (Issues)</TableHead>
                          <TableHead className="text-indigo-200 text-xs text-right font-bold">Close ₹</TableHead>
                        </>
                      )}
                      <TableHead className="text-white text-xs text-right w-28">Quick Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className={dateSyncing || isSearchingLedger ? "opacity-60 transition-opacity duration-150" : "transition-opacity duration-150"}>
                    {pagedLedgerRows.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={12} className="text-center py-10 text-sm text-slate-500">
                          No items match your filters. Try switching Activity Filter to &quot;All Master Ingredients&quot; or add Opening/Purchase/Issue entries.
                        </TableCell>
                      </TableRow>
                    ) : (
                      pagedLedgerRows.map((row) => (
                        <React.Fragment key={row.ingredientId}>
                        <TableRow
                          className={`${row.isNegative ? "bg-rose-50/40" : ""} ${
                            drill?.ingredientId === row.ingredientId ? "bg-indigo-50/70" : ""
                          }`}
                        >
                          <TableCell className="text-xs">
                            <button
                              type="button"
                              onClick={() => setHistoryRow(row)}
                              className="text-left hover:underline font-semibold text-slate-900 block"
                            >
                              {row.ingredientName}
                            </button>
                            <div className="text-[11px] text-slate-500 flex flex-wrap gap-1.5 mt-0.5">
                              <span>{row.categoryName}</span>
                              {row.storeAliases.length > 0 && (
                                <span className="text-indigo-600">· Store: {row.storeAliases[0]}</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs text-slate-600">{row.unit}</TableCell>
                          <TableCell className="text-xs text-right tabular-nums">
                            {row.rate > 0 ? `₹${fmtInr(row.rate)}` : "—"}
                          </TableCell>
                          {ledgerViewMode !== "amount" && (
                            <>
                              <TableCell className="text-xs text-right tabular-nums">
                                {drillCell(row, "opening", fmtQty(row.openingQty), "text-slate-900")}
                              </TableCell>
                              <TableCell className="text-xs text-right tabular-nums text-emerald-700 font-medium">
                                {drillCell(row, "purchase", row.purchaseQty > 0 ? `+${fmtQty(row.purchaseQty)}` : "0", "text-emerald-700")}
                              </TableCell>
                              <TableCell className="text-xs text-right tabular-nums text-rose-700 font-medium">
                                {drillCell(
                                  row,
                                  "issued",
                                  row.totalConsumptionQty > 0 ? `-${fmtQty(row.totalConsumptionQty)}` : "0",
                                  "text-rose-700"
                                )}
                              </TableCell>
                              <TableCell
                                className={`text-xs text-right tabular-nums font-bold ${
                                  row.isNegative ? "text-rose-700" : "text-slate-900"
                                }`}
                              >
                                {fmtQty(row.closingQty)}
                              </TableCell>
                            </>
                          )}
                          {ledgerViewMode !== "qty" && (
                            <>
                              <TableCell className="text-xs text-right tabular-nums">
                                {drillCell(row, "opening", fmtInr(row.openingAmount), "text-slate-900")}
                              </TableCell>
                              <TableCell className="text-xs text-right tabular-nums text-emerald-700">
                                {drillCell(row, "purchase", fmtInr(row.purchaseAmount), "text-emerald-700")}
                              </TableCell>
                              <TableCell className="text-xs text-right tabular-nums text-rose-700">
                                {drillCell(row, "issued", fmtInr(row.totalConsumptionAmount), "text-rose-700")}
                              </TableCell>
                              <TableCell
                                className={`text-xs text-right tabular-nums font-bold ${
                                  row.closingAmount < 0 ? "text-rose-700" : "text-indigo-900"
                                }`}
                              >
                                ₹{fmtInr(row.closingAmount)}
                              </TableCell>
                            </>
                          )}
                          <TableCell className="text-right">
                            <div className="inline-flex items-center gap-1">
                              {row.isNegative && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-1.5 text-[11px] text-emerald-700 hover:bg-emerald-50"
                                  title="Add missing Purchase or Opening balance for this negative item"
                                  onClick={() => jumpQuickAction(row, "purchases")}
                                >
                                  +Purch
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 px-1.5 text-[11px] text-rose-600"
                                title="Record Issue (= Consumption)"
                                onClick={() => jumpQuickAction(row, "issues")}
                              >
                                -Issue
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 px-1.5 text-[11px]"
                                title="Inspect Item Ledger"
                                onClick={() => setHistoryRow(row)}
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                        {drill?.ingredientId === row.ingredientId && (
                          <StockLedgerDrilldownRow
                            colSpan={4 + (ledgerViewMode !== "amount" ? 4 : 0) + (ledgerViewMode !== "qty" ? 4 : 0)}
                            section={drill.section}
                            onSectionChange={(section) => setDrill({ ingredientId: row.ingredientId, section })}
                            onClose={() => setDrill(null)}
                            ingredientId={row.ingredientId}
                            ingredientName={row.ingredientName}
                            unit={row.unit}
                            fromDate={fromDate}
                            toDate={toDate}
                            snapshots={dataset.snapshots}
                            purchases={dataset.purchases}
                            consumptions={dataset.consumptions}
                            issues={dataset.issues}
                            can={trailPermissions}
                            isApprover={Boolean(reviewSummary?.isApprover)}
                            onChanged={reloadAfterChange}
                            onOpenTrail={() => setHistoryRow(row)}
                          />
                        )}
                        </React.Fragment>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>

              {/* Pagination Footer */}
              {totalLedgerPages > 1 && (
                <div className="flex items-center justify-between px-4 py-3 border-t text-xs text-slate-600">
                  <span>
                    Showing {(ledgerPage - 1) * pageSize + 1}–{Math.min(ledgerPage * pageSize, filteredLedgerRows.length)} of{" "}
                    {filteredLedgerRows.length} items
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={ledgerPage <= 1}
                      onClick={() => setLedgerPage((p) => p - 1)}
                    >
                      Previous
                    </Button>
                    <span>
                      Page {ledgerPage} / {totalLedgerPages}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={ledgerPage >= totalLedgerPages}
                      onClick={() => setLedgerPage((p) => p + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 2: CATEGORY & DEPARTMENT LIVE BREAKDOWN
        ═══════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="categories" className="mt-4 space-y-4">
          {/* 1. Live Issue Departments / Kitchens / Client Sites */}
          <Card>
            <CardHeader className="pb-3 border-b flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-indigo-600" />
                  3-Pillar Consumption Breakdown (Meal Services · Vendor Depts · Client Sites)
                </CardTitle>
                <CardDescription className="text-xs">
                  Strictly separated by Firestore collections: <code className="bg-slate-100 px-1 rounded">services / subServices</code> (Meal Times), <code className="bg-slate-100 px-1 rounded">stock_issue_departments</code> (Bakery, Sweet, etc.), and <code className="bg-slate-100 px-1 rounded">companies / buildings</code> (SBI, Amdocs, etc.).
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setAddDeptOpen(true)}>
                  <Plus className="h-3.5 w-3.5 mr-1.5 text-indigo-600" />
                  Add Vendor Department
                </Button>
                <Button size="sm" variant="outline" onClick={() => openImport("issue")}>
                  <Upload className="h-3.5 w-3.5 mr-1.5" />
                  Import Excel
                </Button>
              </div>
            </CardHeader>
            <CardContent className="p-4 space-y-5">
              {/* Pillar 1: Meal Services */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-amber-800 flex items-center gap-1.5">
                    <Utensils className="h-3.5 w-3.5" />
                    1. Meal Services &amp; Sub-Services ({mealServiceSummary.length} · services collection)
                  </h3>
                  <span className="text-xs font-semibold text-slate-600">
                    ₹{fmtInr(mealServiceSummary.reduce((a, b) => a + b.totalAmount, 0))}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  {mealServiceSummary.map((dept) => {
                    const isSelected = inspectedDeptRow?.departmentId === dept.departmentId
                    return (
                      <button
                        key={dept.departmentId}
                        type="button"
                        onClick={() => setSelectedDeptInspect(dept.departmentId)}
                        className={`text-left border rounded-xl p-3 transition-all bg-white hover:shadow-sm ${
                          isSelected
                            ? "ring-2 ring-amber-600 border-amber-600 bg-amber-50/20"
                            : "border-slate-200 hover:border-slate-300"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-bold text-sm text-slate-900">{dept.departmentName}</div>
                          <span className="text-[11px] font-bold text-slate-400">{dept.sharePct}%</span>
                        </div>
                        <div className="mt-2 flex items-baseline justify-between">
                          <div className="text-base font-bold text-amber-800">₹{fmtInr(dept.totalAmount)}</div>
                          <div className="text-[11px] text-slate-500">{dept.slipCount} items</div>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full bg-amber-500 rounded-full"
                            style={{ width: `${Math.min(100, Math.max(dept.totalAmount > 0 ? 4 : 0, dept.sharePct))}%` }}
                          />
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Pillar 2: InHouse Vendor Departments */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-rose-800 flex items-center gap-1.5">
                    <ChefHat className="h-3.5 w-3.5" />
                    2. InHouse Vendor Departments ({vendorDeptSummary.length} · stock_issue_departments collection)
                  </h3>
                  <span className="text-xs font-semibold text-slate-600">
                    ₹{fmtInr(vendorDeptSummary.reduce((a, b) => a + b.totalAmount, 0))}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {vendorDeptSummary.map((dept) => {
                    const isSelected = inspectedDeptRow?.departmentId === dept.departmentId
                    return (
                      <button
                        key={dept.departmentId}
                        type="button"
                        onClick={() => setSelectedDeptInspect(dept.departmentId)}
                        className={`text-left border rounded-xl p-3 transition-all bg-white hover:shadow-sm ${
                          isSelected
                            ? "ring-2 ring-rose-600 border-rose-600 bg-rose-50/20"
                            : "border-slate-200 hover:border-slate-300"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-bold text-sm text-slate-900">{dept.departmentName}</div>
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0 mt-1">
                              {DEPT_TYPE_LABELS[dept.type] || dept.type}
                            </Badge>
                          </div>
                          <span className="text-[11px] font-bold text-slate-400">{dept.sharePct}%</span>
                        </div>
                        <div className="mt-2.5 flex items-baseline justify-between">
                          <div className="text-base font-bold text-rose-700">₹{fmtInr(dept.totalAmount)}</div>
                          <div className="text-[11px] text-slate-500">{dept.slipCount} items</div>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full bg-rose-600 rounded-full"
                            style={{ width: `${Math.min(100, Math.max(dept.totalAmount > 0 ? 4 : 0, dept.sharePct))}%` }}
                          />
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Pillar 3: Corporate Client Companies & Buildings */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-indigo-800 flex items-center gap-1.5">
                    <Building2 className="h-3.5 w-3.5" />
                    3. Corporate Client Companies &amp; Buildings ({clientSiteSummary.length} active · companies / buildings collections)
                  </h3>
                  <span className="text-xs font-semibold text-slate-600">
                    ₹{fmtInr(clientSiteSummary.reduce((a, b) => a + b.totalAmount, 0))}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {clientSiteSummary.length === 0 ? (
                    <div className="col-span-full text-xs text-slate-500 border rounded-lg p-4 bg-slate-50">
                      No company/building transfers logged in {fromDate} to {toDate}. Use &quot;Client Company &amp; Building&quot; in the Issues tab to transfer stock to any site.
                    </div>
                  ) : (
                    clientSiteSummary.map((dept) => {
                      const isSelected = inspectedDeptRow?.departmentId === dept.departmentId
                      return (
                        <button
                          key={dept.departmentId}
                          type="button"
                          onClick={() => setSelectedDeptInspect(dept.departmentId)}
                          className={`text-left border rounded-xl p-3 transition-all bg-white hover:shadow-sm ${
                            isSelected
                              ? "ring-2 ring-indigo-600 border-indigo-600 bg-indigo-50/20"
                              : "border-slate-200 hover:border-slate-300"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-bold text-sm text-slate-900">{dept.departmentName}</div>
                              <Badge className="text-[10px] px-1.5 py-0 mt-1 bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-50">
                                Client Site Transfer
                              </Badge>
                            </div>
                            <span className="text-[11px] font-bold text-slate-400">{dept.sharePct}%</span>
                          </div>
                          <div className="mt-2.5 flex items-baseline justify-between">
                            <div className="text-base font-bold text-indigo-700">₹{fmtInr(dept.totalAmount)}</div>
                            <div className="text-[11px] text-slate-500">{dept.slipCount} items</div>
                          </div>
                          <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className="h-full bg-indigo-600 rounded-full"
                              style={{ width: `${Math.min(100, Math.max(dept.totalAmount > 0 ? 4 : 0, dept.sharePct))}%` }}
                            />
                          </div>
                        </button>
                      )
                    })
                  )}
                </div>
              </div>

              {/* Selected Pillar Itemized Drilldown */}
              {inspectedDeptRow && (
                <Card className="border-indigo-200 bg-slate-50/40">
                  <CardHeader className="py-3 px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b bg-white rounded-t-lg">
                    <div>
                      <CardTitle className="text-sm flex items-center gap-2">
                        <span>{inspectedDeptRow.departmentName} — Issued Items ({fromDate} to {toDate})</span>
                        <Badge className="bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-50">
                          ₹{fmtInr(inspectedDeptRow.totalAmount)}
                        </Badge>
                        {inspectedDeptRow.inhouseCount > 0 && (
                          <Badge variant="outline" className="text-[10px] border-amber-300 text-amber-800 bg-amber-50">
                            {inspectedDeptRow.erpMatchedCount} ERP + {inspectedDeptRow.inhouseCount} In-House Prepared
                          </Badge>
                        )}
                      </CardTitle>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => {
                          setIssueDeptFilter(inspectedDeptRow.departmentId)
                          setActiveTab("issues")
                        }}
                      >
                        Open in Issues Register →
                      </Button>
                      <Button
                        size="sm"
                        className="h-7 text-xs bg-rose-600 hover:bg-rose-700 text-white"
                        onClick={() => {
                          if (inspectedDeptRow.targetPillar === "meal_service" && inspectedDeptRow.serviceId) {
                            setIssueTargetType("meal_service")
                            setIssueServiceId(inspectedDeptRow.serviceId)
                            setIssueSubServiceId("NONE")
                          } else if (inspectedDeptRow.targetPillar === "client_site" && inspectedDeptRow.companyId) {
                            setIssueTargetType("client_site")
                            setIssueCompanyId(inspectedDeptRow.companyId)
                            setIssueBuildingId(inspectedDeptRow.buildingId || "ALL")
                          } else {
                            const found = dataset.departments.find((d) => d.id === inspectedDeptRow.departmentId)
                            if (found) handleSelectIssueDepartment(found)
                          }
                          setActiveTab("issues")
                        }}
                      >
                        + Log Issue to {inspectedDeptRow.departmentName}
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="max-h-80 overflow-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-xs">Date</TableHead>
                            <TableHead className="text-xs">ERP Ingredient</TableHead>
                            <TableHead className="text-xs text-right">Qty</TableHead>
                            <TableHead className="text-xs text-right">Rate (₹)</TableHead>
                            <TableHead className="text-xs text-right">Amount (₹)</TableHead>
                            <TableHead className="text-xs">Reason / Source</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody className={dateSyncing || isSearchingLedger ? "opacity-60 transition-opacity duration-150" : "transition-opacity duration-150"}>
                          {inspectedDeptIssues.length === 0 ? (
                            <TableRow>
                              <TableCell colSpan={6} className="text-center py-6 text-xs text-slate-500">
                                No issues recorded for {inspectedDeptRow.departmentName} in {fromDate} to {toDate}.
                              </TableCell>
                            </TableRow>
                          ) : (
                            inspectedDeptIssues.map((iss) => (
                              <TableRow key={iss.id} className="bg-white">
                                <TableCell className="text-xs">{iss.date}</TableCell>
                                <TableCell className="text-xs font-medium">
                                  {iss.ingredientName}
                                  {String(iss.ingredientId || "").startsWith("inhouse__") && (
                                    <Badge variant="outline" className="ml-1.5 text-[9px] border-amber-300 text-amber-800">
                                      In-House
                                    </Badge>
                                  )}
                                </TableCell>
                                <TableCell className="text-xs text-right font-semibold text-rose-700">
                                  -{fmtQty(iss.qty)} {iss.unit}
                                </TableCell>
                                <TableCell className="text-xs text-right">₹{fmtInr(iss.rate)}</TableCell>
                                <TableCell className="text-xs text-right font-semibold">₹{fmtInr(iss.amount)}</TableCell>
                                <TableCell className="text-xs text-slate-500">{iss.reason || "—"}</TableCell>
                              </TableRow>
                            ))
                          )}
                        </TableBody>
                      </Table>
                    </div>
                  </CardContent>
                </Card>
              )}
            </CardContent>
          </Card>

          {/* 2. ERP Ingredient Category-Wise Closing & Consumption Breakdown */}
          <Card>
            <CardHeader className="pb-3 border-b flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <FolderTree className="h-4 w-4 text-emerald-600" />
                  Master ERP Inventory Category Summary ({visibleCategorySummary.length} Categories)
                </CardTitle>
                <CardDescription className="text-xs">
                  Roll-up of Opening, Purchase, Consumption, Issues, and Closing value across every ERP Category (Dairy, Bakery, Grocery, Oil, Disposable, Veg, etc.).
                </CardDescription>
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none border rounded-md px-2.5 h-8 bg-slate-50">
                <Checkbox
                  checked={hideZeroCategories}
                  onCheckedChange={(v) => setHideZeroCategories(Boolean(v))}
                />
                <span>Hide Zero-Activity Categories</span>
              </label>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-slate-900 text-white">
                    <TableRow className="hover:bg-slate-900">
                      <TableHead className="text-white text-xs">ERP Category</TableHead>
                      <TableHead className="text-white text-xs text-right">Active SKUs</TableHead>
                      <TableHead className="text-white text-xs text-right">Opening ₹</TableHead>
                      <TableHead className="text-emerald-300 text-xs text-right">Purchase ₹</TableHead>
                      <TableHead className="text-rose-300 text-xs text-right">Consumption ₹ (Issues)</TableHead>
                      <TableHead className="text-indigo-200 text-xs text-right font-bold">Closing ₹</TableHead>
                      <TableHead className="text-white text-xs text-right">Share</TableHead>
                      <TableHead className="text-white text-xs text-right">Inspect</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className={dateSyncing || isSearchingLedger ? "opacity-60 transition-opacity duration-150" : "transition-opacity duration-150"}>
                    {visibleCategorySummary.map((cat) => (
                      <TableRow key={cat.categoryName}>
                        <TableCell className="text-xs font-semibold text-slate-900">
                          {cat.categoryName}
                          {cat.isFreshProduce && (
                            <Badge variant="outline" className="ml-1.5 text-[9px]">Fresh</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-right text-slate-600">
                          {cat.activeSkus} / {cat.totalSkus}
                        </TableCell>
                        <TableCell className="text-xs text-right tabular-nums">₹{fmtInr(cat.openingAmount)}</TableCell>
                        <TableCell className="text-xs text-right tabular-nums text-emerald-700">₹{fmtInr(cat.purchaseAmount)}</TableCell>
                        <TableCell className="text-xs text-right tabular-nums text-rose-700">₹{fmtInr(roundAmt(cat.consumptionAmount + cat.issueAmount))}</TableCell>
                        <TableCell
                          className={`text-xs text-right tabular-nums font-bold ${
                            cat.closingAmount < 0 ? "text-rose-700" : "text-indigo-900"
                          }`}
                        >
                          ₹{fmtInr(cat.closingAmount)}
                        </TableCell>
                        <TableCell className="text-xs text-right text-slate-500">{cat.closingSharePct}%</TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs text-indigo-600"
                            onClick={() => {
                              setCategoryFilter(cat.categoryName)
                              setActiveTab("ledger")
                            }}
                          >
                            View Items →
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 3: PURCHASES (STOCK IN)
        ═══════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="purchases" className="mt-4 space-y-4">
          <Card>
            <CardHeader className="pb-3 flex flex-row items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base">Record Purchase (Stock IN)</CardTitle>
                <CardDescription className="text-xs">
                  Add single purchase bills or import vendor purchase sheets (automatically maps Purchase / Store names to ERP Ingredients).
                </CardDescription>
              </div>
              <Button size="sm" variant="outline" onClick={() => openImport("purchase")}>
                <Upload className="h-3.5 w-3.5 mr-1.5" />
                Import Purchase Excel
              </Button>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleAddPurchase} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-2">
                  <Label className="text-xs">Date</Label>
                  <Input type="date" value={purchDate} onChange={(e) => setPurchDate(e.target.value)} className="mt-1 h-9" />
                </div>
                <div className="md:col-span-4">
                  <Label className="text-xs">Ingredient (3-Way Search)</Label>
                  <div className="mt-1">
                    <StockIngredientPicker
                      ingredients={dataset.ingredients}
                      value={purchIngId}
                      onChange={setPurchIngId}
                      storeAliasesByMaster={dataset.storeAliasesByMaster}
                      sqlAliasesByMaster={dataset.sqlAliasesByMaster}
                      targetDate={purchDate}
                    />
                  </div>
                </div>
                <div className="md:col-span-2">
                  <Label className="text-xs">Qty</Label>
                  <Input
                    type="number"
                    step="any"
                    min="0"
                    value={purchQty}
                    onChange={(e) => setPurchQty(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 h-9"
                  />
                </div>
                <div className="md:col-span-2">
                  <Label className="text-xs">Unit</Label>
                  <Select value={purchUnit} onValueChange={setPurchUnit}>
                    <SelectTrigger className="mt-1 h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ENTRY_UNITS.map((u) => (
                        <SelectItem key={u} value={u}>
                          {u}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="md:col-span-2">
                  <Label className="text-xs">Rate (₹/ERP Unit)</Label>
                  <Input
                    type="number"
                    step="any"
                    min="0"
                    value={purchRate}
                    onChange={(e) => setPurchRate(e.target.value)}
                    placeholder="Auto"
                    className="mt-1 h-9"
                  />
                </div>
                <div className="md:col-span-3">
                  <Label className="text-xs">Supplier Name</Label>
                  <Input
                    value={purchSupplier}
                    onChange={(e) => setPurchSupplier(e.target.value)}
                    placeholder="Vendor / Supplier"
                    className="mt-1 h-9"
                  />
                </div>
                <div className="md:col-span-3">
                  <Label className="text-xs">Invoice / Bill No</Label>
                  <Input
                    value={purchInvoice}
                    onChange={(e) => setPurchInvoice(e.target.value)}
                    placeholder="Bill / GRN reference"
                    className="mt-1 h-9"
                  />
                </div>
                <div className="md:col-span-3">
                  <Label className="text-xs">Notes</Label>
                  <Input
                    value={purchNotes}
                    onChange={(e) => setPurchNotes(e.target.value)}
                    placeholder="Optional remarks"
                    className="mt-1 h-9"
                  />
                </div>
                <div className="md:col-span-3 flex flex-col gap-1">
                  {purchConverted && (
                    <div className="text-[11px] text-emerald-700 font-medium text-right">
                      +{fmtQty(purchConverted.qty)} {purchConverted.targetUnit} = ₹{fmtInr(purchConverted.amount)}
                    </div>
                  )}
                  <Button type="submit" disabled={savingPurch || !purchIngId || !purchQty} className="w-full h-9 bg-emerald-700 hover:bg-emerald-800">
                    {savingPurch ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <Plus className="h-4 w-4 mr-1.5" />}
                    Add Purchase
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2 flex flex-row items-center justify-between gap-3">
              <CardTitle className="text-sm">Purchase Register ({fromDate} to {toDate})</CardTitle>
              <Input
                value={purchSearch}
                onChange={(e) => setPurchSearch(e.target.value)}
                placeholder="Search item, supplier, bill..."
                className="w-64 h-8 text-xs"
              />
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Date</TableHead>
                    <TableHead className="text-xs">ERP Ingredient</TableHead>
                    <TableHead className="text-xs">Supplier / Bill</TableHead>
                    <TableHead className="text-xs text-right">Qty</TableHead>
                    <TableHead className="text-xs text-right">Rate (₹)</TableHead>
                    <TableHead className="text-xs text-right">Amount (₹)</TableHead>
                    <TableHead className="w-20"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {periodPurchases.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center py-8 text-xs text-slate-500">
                        No purchases recorded in this date range yet.
                      </TableCell>
                    </TableRow>
                  ) : (
                    periodPurchases.slice(0, 150).map((p) => (
                      <React.Fragment key={p.id}>
                      <TableRow className={rowEdit?.key === `purchase:${p.id}` ? "bg-indigo-50/60" : ""}>
                        <TableCell className="text-xs">{p.date}</TableCell>
                        <TableCell className="text-xs font-medium">
                          {p.ingredientName}
                          {p.aliasUsed && (
                            <span className="text-[10px] text-slate-400 block">Mapped from: {p.aliasUsed}</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-slate-600">
                          {p.supplierName || "—"} {p.invoiceNo ? `(${p.invoiceNo})` : ""}
                        </TableCell>
                        <TableCell className="text-xs text-right font-semibold text-emerald-700">
                          +{fmtQty(p.qty)} {p.unit}
                        </TableCell>
                        <TableCell className="text-xs text-right">₹{fmtInr(p.rate)}</TableCell>
                        <TableCell className="text-xs text-right font-semibold">₹{fmtInr(p.amount)}</TableCell>
                        <TableCell className="text-right">
                          {rowEditButtons(`purchase:${p.id}`, can.editPurchase, can.deletePurchase, "purchase")}
                        </TableCell>
                      </TableRow>
                      {rowEdit?.key === `purchase:${p.id}` && (
                        <StockEntryEditRow
                          colSpan={7}
                          target={{ mode: rowEdit.mode, kind: "purchase", entry: p }}
                          onCancel={() => setRowEdit(null)}
                          onDone={finishRowEdit}
                        />
                      )}
                      </React.Fragment>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 4: ISSUES / CONSUMPTION LEDGER (SUM OF ISSUES = CONSUMPTION)
        ═══════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="issues" className="mt-4 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2 border-rose-200/80">
              <CardHeader className="pb-3 flex flex-row items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-base">Record Stock Issue (= Consumption)</CardTitle>
                  <CardDescription className="text-xs">
                    All issues sum directly into Total Consumption. Destination is strictly selected from live InHouse Vendor Departments or Companies &amp; Buildings collections.
                  </CardDescription>
                </div>
                <Button size="sm" variant="outline" onClick={() => openImport("issue")}>
                  <Upload className="h-3.5 w-3.5 mr-1.5" />
                  Import Issues Excel
                </Button>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleAddIssue} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-3">
                    <Label className="text-xs">Date</Label>
                    <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} className="mt-1 h-9" />
                  </div>
                  <div className="md:col-span-5">
                    <Label className="text-xs">Ingredient (3-Way Search)</Label>
                    <div className="mt-1">
                      <StockIngredientPicker
                        ingredients={dataset.ingredients}
                        value={issueIngId}
                        onChange={setIssueIngId}
                        storeAliasesByMaster={dataset.storeAliasesByMaster}
                        sqlAliasesByMaster={dataset.sqlAliasesByMaster}
                        targetDate={issueDate}
                      />
                    </div>
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-xs">Qty</Label>
                    <Input
                      type="number"
                      step="any"
                      min="0"
                      value={issueQty}
                      onChange={(e) => setIssueQty(e.target.value)}
                      placeholder="0.00"
                      className="mt-1 h-9"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-xs">Unit</Label>
                    <Select value={issueUnit} onValueChange={setIssueUnit}>
                      <SelectTrigger className="mt-1 h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ENTRY_UNITS.map((u) => (
                          <SelectItem key={u} value={u}>
                            {u}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* 3-Way Collection-Driven Destination Mode Toggle */}
                  <div className="md:col-span-12 space-y-2 rounded-lg border bg-slate-50/70 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Label className="text-xs font-semibold text-slate-800">Issue Destination (Collections):</Label>
                        <div className="inline-flex flex-wrap rounded-md border bg-white p-0.5 gap-0.5">
                          <button
                            type="button"
                            onClick={() => setIssueTargetType("meal_service")}
                            className={`px-2.5 py-1 text-xs rounded font-medium transition ${
                              issueTargetType === "meal_service"
                                ? "bg-amber-600 text-white"
                                : "text-slate-600 hover:text-slate-900"
                            }`}
                          >
                            Meal Service ({dataset.services.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setIssueTargetType("vendor_department")}
                            className={`px-2.5 py-1 text-xs rounded font-medium transition ${
                              issueTargetType === "vendor_department"
                                ? "bg-rose-600 text-white"
                                : "text-slate-600 hover:text-slate-900"
                            }`}
                          >
                            Vendor Dept ({activeDepartments.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setIssueTargetType("client_site")}
                            className={`px-2.5 py-1 text-xs rounded font-medium transition ${
                              issueTargetType === "client_site"
                                ? "bg-indigo-600 text-white"
                                : "text-slate-600 hover:text-slate-900"
                            }`}
                          >
                            Company &amp; Building ({dataset.companies.length})
                          </button>
                        </div>
                      </div>
                      {issueTargetType === "vendor_department" && (
                        <button
                          type="button"
                          onClick={() => setAddDeptOpen(true)}
                          className="text-xs font-medium text-indigo-600 hover:underline"
                        >
                          + Add Dept to Collection
                        </button>
                      )}
                    </div>

                    {issueTargetType === "meal_service" ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <Label className="text-[11px] text-slate-600">Service / Meal Time (services collection)</Label>
                          <Select
                            value={issueServiceId}
                            onValueChange={(sid) => {
                              setIssueServiceId(sid)
                              setIssueSubServiceId("NONE")
                            }}
                          >
                            <SelectTrigger className="mt-1 h-9 text-xs bg-white">
                              <SelectValue placeholder="Select Service (Breakfast, Lunch, Snacks, Dinner, TuckShop)..." />
                            </SelectTrigger>
                            <SelectContent>
                              {dataset.services.map((s) => (
                                <SelectItem key={s.id} value={s.id}>
                                  {s.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label className="text-[11px] text-slate-600">
                            Sub-Service ({subServicesForSelectedService.length} in subServices collection)
                          </Label>
                          <Select value={issueSubServiceId} onValueChange={setIssueSubServiceId}>
                            <SelectTrigger className="mt-1 h-9 text-xs bg-white">
                              <SelectValue placeholder="All / Service Level..." />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="NONE">Service Level (All Sub-Services)</SelectItem>
                              {subServicesForSelectedService.map((ss) => (
                                <SelectItem key={ss.id} value={ss.id}>
                                  {ss.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    ) : issueTargetType === "vendor_department" ? (
                      <div className="space-y-2">
                        <Select
                          value={issueDepartmentId}
                          onValueChange={(id) => {
                            const found = activeDepartments.find((d) => d.id === id)
                            if (found) handleSelectIssueDepartment(found)
                          }}
                        >
                          <SelectTrigger className="h-9 text-xs bg-white">
                            <SelectValue placeholder="Select InHouse Vendor Department..." />
                          </SelectTrigger>
                          <SelectContent>
                            {activeDepartments.map((dept) => (
                              <SelectItem key={dept.id} value={dept.id}>
                                {dept.name} · ({DEPT_TYPE_LABELS[dept.type] || dept.type})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <div className="flex flex-wrap gap-1">
                          {activeDepartments.map((dept) => {
                            const active = issueDepartmentId === dept.id
                            return (
                              <button
                                key={dept.id}
                                type="button"
                                onClick={() => handleSelectIssueDepartment(dept)}
                                className={`text-[10px] px-2 py-0.5 rounded-full border ${
                                  active
                                    ? "bg-slate-900 text-white border-slate-900"
                                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
                                }`}
                              >
                                {dept.name}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <Label className="text-[11px] text-slate-600">Corporate Client Company (companies collection)</Label>
                          <Select
                            value={issueCompanyId}
                            onValueChange={(cid) => {
                              setIssueCompanyId(cid)
                              const firstBldg = dataset.buildings.find((b) => b.companyId === cid)
                              setIssueBuildingId(firstBldg ? firstBldg.id : "ALL")
                            }}
                          >
                            <SelectTrigger className="mt-1 h-9 text-xs bg-white">
                              <SelectValue placeholder="Select Company (e.g. SBI, Amdocs...)" />
                            </SelectTrigger>
                            <SelectContent>
                              {dataset.companies.map((c) => (
                                <SelectItem key={c.id} value={c.id}>
                                  {c.name} {c.code ? `(${c.code})` : ""}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label className="text-[11px] text-slate-600">
                            Building / Site ({buildingsForSelectedCompany.length} in buildings collection)
                          </Label>
                          <Select value={issueBuildingId} onValueChange={setIssueBuildingId}>
                            <SelectTrigger className="mt-1 h-9 text-xs bg-white">
                              <SelectValue placeholder="Select Building..." />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="ALL">All / Company-Wide Issue</SelectItem>
                              {buildingsForSelectedCompany.map((b) => (
                                <SelectItem key={b.id} value={b.id}>
                                  {b.name} {b.code ? `(${b.code})` : ""}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="md:col-span-3">
                    <Label className="text-xs">Slip / Ref No</Label>
                    <Input
                      value={issueSlipNo}
                      onChange={(e) => setIssueSlipNo(e.target.value)}
                      placeholder="ISS-001"
                      className="mt-1 h-9"
                    />
                  </div>
                  <div className="md:col-span-6">
                    <Label className="text-xs">Reason / Remarks</Label>
                    <Input
                      value={issueReason}
                      onChange={(e) => setIssueReason(e.target.value)}
                      placeholder="e.g. Morning counter indent / event dispatch"
                      className="mt-1 h-9"
                    />
                  </div>
                  <div className="md:col-span-3 flex flex-col gap-1">
                    {issueConverted && (
                      <div className="text-[11px] text-rose-700 font-medium text-right">
                        -{fmtQty(issueConverted.qty)} {issueConverted.targetUnit} (₹{fmtInr(issueConverted.amount)})
                      </div>
                    )}
                    <Button
                      type="submit"
                      disabled={
                        savingIssue ||
                        !issueIngId ||
                        !issueQty ||
                        (issueTargetType === "meal_service"
                          ? !issueServiceId
                          : issueTargetType === "vendor_department"
                            ? !issueDepartmentId
                            : !issueCompanyId)
                      }
                      className="w-full h-9 bg-rose-600 hover:bg-rose-700 text-white"
                    >
                      {savingIssue ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <Plus className="h-4 w-4 mr-1.5" />}
                      Record Issue
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            {/* Future Dispatch Auto-Issue Bridge */}
            <Card className="border-indigo-200 bg-indigo-50/30">
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-sm flex items-center gap-1.5 text-indigo-900">
                    <Truck className="h-4 w-4 text-indigo-600" />
                    Dispatch Auto-Issue Bridge
                  </CardTitle>
                  <Badge variant="outline" className="text-[10px] bg-white border-indigo-200 text-indigo-700">
                    Future Ready
                  </Badge>
                </div>
                <CardDescription className="text-xs">
                  Preview how Daily Food Dispatch dishes explode via Recipe Master BOM into Kitchen Issues (= Consumption).
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex gap-2">
                  <Input
                    type="date"
                    value={dispatchDate}
                    onChange={(e) => setDispatchDate(e.target.value)}
                    className="h-8 text-xs bg-white"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs bg-white shrink-0"
                    onClick={handlePreviewDispatch}
                    disabled={loadingDispatch}
                  >
                    {loadingDispatch ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <ChefHat className="h-3.5 w-3.5 mr-1" />}
                    Calculate Dispatch
                  </Button>
                </div>
                {dispatchStatusText && (
                  <p className="text-xs text-slate-700">{dispatchStatusText}</p>
                )}
                {dispatchPreview && dispatchPreview.length > 0 && (
                  <div className="space-y-2">
                    <div className="max-h-40 overflow-auto rounded border bg-white divide-y text-xs">
                      {dispatchPreview.map((r) => (
                        <div key={r.ingredientId} className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                          <span className="truncate font-medium">{r.ingredientName}</span>
                          <span className="shrink-0 text-indigo-700 font-semibold">
                            {fmtQty(r.qty)} {r.unit}
                          </span>
                        </div>
                      ))}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      className="w-full h-8 text-xs"
                      onClick={handleImportDispatchDraft}
                      disabled={importingDispatch}
                    >
                      {importingDispatch && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                      <Sparkles className="h-3.5 w-3.5 mr-1.5" />
                      Import {dispatchPreview.length} Dispatch Lines as Issues
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {departmentSummary.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIssueDeptFilter("ALL")}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition ${
                  issueDeptFilter === "ALL"
                    ? "bg-slate-900 text-white border-slate-900"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                }`}
              >
                <span className="font-semibold">All Departments &amp; Sites</span>
                <span>({periodIssuesInDateRange.length})</span>
                <span className={issueDeptFilter === "ALL" ? "text-rose-300 font-bold" : "text-rose-700 font-bold"}>
                  ₹{fmtInr(totalPeriodIssueSlipAmount)}
                </span>
              </button>
              {departmentSummary
                .filter((d) => d.slipCount > 0)
                .map((d) => {
                  const selected = issueDeptFilter === d.departmentId
                  return (
                    <button
                      key={d.departmentId}
                      type="button"
                      onClick={() => setIssueDeptFilter(selected ? "ALL" : d.departmentId)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition ${
                        selected
                          ? "bg-indigo-600 text-white border-indigo-600"
                          : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      <span className="font-semibold">{d.departmentName}</span>
                      <span>{d.slipCount}</span>
                      <span className={selected ? "text-indigo-100 font-bold" : "text-rose-700 font-bold"}>
                        ₹{fmtInr(d.totalAmount)}
                      </span>
                    </button>
                  )
                })}
            </div>
          )}

          <Card>
            <CardHeader className="pb-2 flex flex-row items-center justify-between gap-3">
              <CardTitle className="text-sm">Issues &amp; Consumption Register ({fromDate} to {toDate})</CardTitle>
              <Input
                value={issueSearch}
                onChange={(e) => setIssueSearch(e.target.value)}
                placeholder="Search item, department, company, building..."
                className="w-72 h-8 text-xs"
              />
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Date</TableHead>
                    <TableHead className="text-xs">ERP Ingredient</TableHead>
                    <TableHead className="text-xs">Category</TableHead>
                    <TableHead className="text-xs">Department / Site</TableHead>
                    <TableHead className="text-xs text-right">Qty</TableHead>
                    <TableHead className="text-xs text-right">Amount (₹)</TableHead>
                    <TableHead className="text-xs">Reason / Slip</TableHead>
                    <TableHead className="w-20"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {periodIssues.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="text-center py-8 text-xs text-slate-500">
                        No issues logged in this date range.
                      </TableCell>
                    </TableRow>
                  ) : (
                    periodIssues.slice(0, 150).map((iss) => (
                      <React.Fragment key={iss.id}>
                      <TableRow className={rowEdit?.key === `issue:${iss.id}` ? "bg-indigo-50/60" : ""}>
                        <TableCell className="text-xs">{iss.date}</TableCell>
                        <TableCell className="text-xs font-medium">{iss.ingredientName}</TableCell>
                        <TableCell className="text-xs">
                          <Badge
                            variant="outline"
                            className={`text-[10px] ${
                              iss.targetType === "meal_service" || iss.serviceId
                                ? "bg-amber-50 text-amber-800 border-amber-200"
                                : iss.targetType === "client_site" || iss.companyId
                                  ? "bg-indigo-50 text-indigo-800 border-indigo-200"
                                  : "bg-rose-50 text-rose-800 border-rose-200"
                            }`}
                          >
                            {iss.serviceId || iss.targetType === "meal_service"
                              ? "Meal Service"
                              : iss.companyId || iss.targetType === "client_site"
                                ? "Client Site"
                                : "Vendor Dept"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs font-medium text-slate-700">
                          {iss.serviceName ? (
                            <>
                              <div>{iss.serviceName}</div>
                              {iss.subServiceName && (
                                <div className="text-[10px] text-amber-700">{iss.subServiceName}</div>
                              )}
                            </>
                          ) : iss.companyName ? (
                            <>
                              <div>{iss.companyName}</div>
                              {iss.buildingName && (
                                <div className="text-[10px] text-indigo-600">{iss.buildingName}</div>
                              )}
                            </>
                          ) : (
                            <div>{iss.departmentName || iss.issuedTo}</div>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-right font-semibold text-rose-700">
                          -{fmtQty(iss.qty)} {iss.unit}
                        </TableCell>
                        <TableCell className="text-xs text-right font-semibold">₹{fmtInr(iss.amount)}</TableCell>
                        <TableCell className="text-xs text-slate-500">
                          {iss.reason} {iss.slipNo ? `[#${iss.slipNo}]` : ""}
                        </TableCell>
                        <TableCell className="text-right">
                          {rowEditButtons(`issue:${iss.id}`, can.editIssue, can.deleteIssue, "issue")}
                        </TableCell>
                      </TableRow>
                      {rowEdit?.key === `issue:${iss.id}` && (
                        <StockEntryEditRow
                          colSpan={8}
                          target={{ mode: rowEdit.mode, kind: "issue", entry: iss }}
                          onCancel={() => setRowEdit(null)}
                          onDone={finishRowEdit}
                        />
                      )}
                      </React.Fragment>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ═══════════════════════════════════════════════════════════════════════
            TAB 5: OPENING SNAPSHOTS & PERIOD ROLLOVER
        ═══════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="opening" className="mt-4 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2">
              <CardHeader className="pb-3 flex flex-row items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-base">Set / Adjust Opening Stock Snapshot</CardTitle>
                  <CardDescription className="text-xs">
                    Anchors opening balance for an ingredient from this date onward. Subsequent dates automatically carry Closing → Opening.
                  </CardDescription>
                </div>
                <Button size="sm" variant="outline" onClick={() => openImport("opening")}>
                  <Upload className="h-3.5 w-3.5 mr-1.5" />
                  Import Opening Excel
                </Button>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleSaveOpening} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-3">
                    <Label className="text-xs">Effective Date</Label>
                    <Input type="date" value={openDate} onChange={(e) => setOpenDate(e.target.value)} className="mt-1 h-9" />
                  </div>
                  <div className="md:col-span-5">
                    <Label className="text-xs">ERP Ingredient</Label>
                    <div className="mt-1">
                      <StockIngredientPicker
                        ingredients={dataset.ingredients}
                        value={openIngId}
                        onChange={setOpenIngId}
                        storeAliasesByMaster={dataset.storeAliasesByMaster}
                        sqlAliasesByMaster={dataset.sqlAliasesByMaster}
                        targetDate={openDate}
                      />
                    </div>
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-xs">Opening Qty</Label>
                    <Input
                      type="number"
                      step="any"
                      min="0"
                      value={openQty}
                      onChange={(e) => setOpenQty(e.target.value)}
                      placeholder="0.00"
                      className="mt-1 h-9"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <Button type="submit" disabled={savingOpen || !openIngId || openQty === ""} className="w-full h-9">
                      {savingOpen && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
                      Save Snapshot
                    </Button>
                  </div>
                  <div className="md:col-span-12">
                    <Input
                      value={openNotes}
                      onChange={(e) => setOpenNotes(e.target.value)}
                      placeholder="Reason / physical stock audit note (optional)"
                      className="h-9 text-xs"
                    />
                  </div>
                </form>
              </CardContent>
            </Card>

            <Card className="border-indigo-200 bg-indigo-50/30">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-1.5 text-indigo-900">
                  <ArrowRightLeft className="h-4 w-4 text-indigo-600" />
                  Period Closing → Next Opening
                </CardTitle>
                <CardDescription className="text-xs">
                  Lock the calculated Closing Stock on <strong>{toDate}</strong> as the Opening Balance for{" "}
                  <strong>{addDaysIso(toDate, 1)}</strong>.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="rounded-md bg-white border p-3 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Closing Date:</span>
                    <span className="font-semibold">{toDate}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Next Opening Date:</span>
                    <span className="font-semibold text-indigo-700">{addDaysIso(toDate, 1)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Closing Stock Value:</span>
                    <span className="font-bold">₹{fmtInr(ledger.totals.totalClosingAmount)}</span>
                  </div>
                </div>
                <Button className="w-full" size="sm" onClick={() => setCarryForwardModalOpen(true)}>
                  Carry Forward Closing Stock
                </Button>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2 flex flex-row items-center justify-between gap-3">
              <CardTitle className="text-sm">Saved Opening Snapshots ({filteredSnapshots.length})</CardTitle>
              <Input
                value={openSearch}
                onChange={(e) => setOpenSearch(e.target.value)}
                placeholder="Search snapshot item or date..."
                className="w-64 h-8 text-xs"
              />
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Effective Date</TableHead>
                    <TableHead className="text-xs">ERP Ingredient</TableHead>
                    <TableHead className="text-xs text-right">Opening Qty</TableHead>
                    <TableHead className="text-xs text-right">Rate (₹)</TableHead>
                    <TableHead className="text-xs text-right">Opening Amt (₹)</TableHead>
                    <TableHead className="text-xs">Source / Notes</TableHead>
                    <TableHead className="w-20"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredSnapshots.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center py-8 text-xs text-slate-500">
                        No opening snapshots saved yet. Use &quot;Import Opening Excel&quot; or add a snapshot above.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredSnapshots.slice(0, 150).map((s) => (
                      <React.Fragment key={s.id}>
                      <TableRow className={rowEdit?.key === `opening:${s.id}` ? "bg-indigo-50/60" : ""}>
                        <TableCell className="text-xs">{s.effectiveDate}</TableCell>
                        <TableCell className="text-xs font-medium">{s.ingredientName}</TableCell>
                        <TableCell className="text-xs text-right font-semibold">
                          {fmtQty(s.openingQty)} {s.unit}
                        </TableCell>
                        <TableCell className="text-xs text-right">₹{fmtInr(s.rate)}</TableCell>
                        <TableCell className="text-xs text-right font-semibold">₹{fmtInr(s.openingAmount)}</TableCell>
                        <TableCell className="text-xs text-slate-500">
                          <Badge variant="outline" className="text-[10px] mr-1.5">
                            {s.source}
                          </Badge>
                          {s.notes || ""}
                        </TableCell>
                        <TableCell className="text-right">
                          {rowEditButtons(`opening:${s.id}`, can.editOpening, can.editOpening, "opening entry")}
                        </TableCell>
                      </TableRow>
                      {rowEdit?.key === `opening:${s.id}` && (
                        <StockEntryEditRow
                          colSpan={7}
                          target={{ mode: rowEdit.mode, kind: "opening", entry: s }}
                          onCancel={() => setRowEdit(null)}
                          onDone={finishRowEdit}
                        />
                      )}
                      </React.Fragment>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="review" className="mt-4 space-y-4">
          {activeTab === "review" && (
            <StockChangeReview
              isApprover={Boolean(reviewSummary?.isApprover)}
              onChanged={() => loadAll(true)}
              onCountsChanged={loadReviewSummary}
            />
          )}
        </TabsContent>

        <TabsContent value="variance" className="mt-4 space-y-4">
          <DispatchVarianceTab
            fromDate={fromDate}
            toDate={toDate}
            companies={dataset.companies}
            onCommitted={() => loadAll(true)}
          />
        </TabsContent>
      </Tabs>

      {/* ─── Smart Excel Import Dialog ──────────────────────────────────────── */}
      <StockImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        mode={importMode}
        defaultDate={toDate}
        resolver={resolver}
        ingredients={dataset.ingredients}
        services={dataset.services}
        subServices={dataset.subServices}
        departments={dataset.departments}
        companies={dataset.companies}
        buildings={dataset.buildings}
        userEmail={userProfile?.email}
        onImported={() => loadAll(true)}
        onDownloadTemplate={handleDownloadMultiDateTemplate}
      />
      <StockDailyCardDialog
        open={stockCardOpen}
        onOpenChange={setStockCardOpen}
        defaultDate={toDate}
        canSend={can.sendStockCard}
        canSeeAmounts={can.viewLedger}
      />

      {/* ─── Carry Forward Closing Confirmation Dialog ──────────────────────── */}
      <Dialog open={carryForwardModalOpen} onOpenChange={setCarryForwardModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Carry Forward Closing Stock → Opening</DialogTitle>
            <DialogDescription className="text-xs">
              Creates/updates Opening Stock snapshots on <strong>{addDaysIso(toDate, 1)}</strong> using your calculated Closing Stock as of <strong>{toDate}</strong>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={carryIncludeZeros} onCheckedChange={(v) => setCarryIncludeZeros(Boolean(v))} />
              <span>Include zero-closing items (saves snapshot for all {ledger.rows.length} ERP items)</span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCarryForwardModalOpen(false)} disabled={carryingForward}>
              Cancel
            </Button>
            <Button onClick={handleCarryForwardClosing} disabled={carryingForward}>
              {carryingForward && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
              Confirm Carry Forward
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Item trail: opening → purchases → issues by source → closing (ENG-0022) ─── */}
      {historyRow && (
        <StockItemTrailDialog
          open={!!historyRow}
          onOpenChange={(o) => !o && setHistoryRow(null)}
          ingredientId={historyRow.ingredientId}
          ingredientName={historyRow.ingredientName}
          unit={historyRow.unit}
          fromDate={fromDate}
          toDate={toDate}
          ledgerClosingQty={historyRow.closingQty}
          snapshots={dataset.snapshots}
          purchases={dataset.purchases}
          consumptions={dataset.consumptions}
          issues={dataset.issues}
          can={trailPermissions}
          isApprover={Boolean(reviewSummary?.isApprover)}
          onChanged={reloadAfterChange}
        />
      )}

      <StockReasonPromptHost />

      {/* ─── Add New Issue Department / Client Company Dialog ─────────────────── */}
      <Dialog open={addDeptOpen} onOpenChange={setAddDeptOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Issue Department / Cost Center</DialogTitle>
            <DialogDescription className="text-xs">
              Saves into live Firestore <code className="bg-slate-100 px-1 rounded">stock_issue_departments</code> so new kitchens, counters, or client sites appear across filters &amp; reports immediately.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleAddDepartment} className="space-y-3 py-1">
            <div>
              <Label className="text-xs">Department / Site Name *</Label>
              <Input
                value={newDeptName}
                onChange={(e) => setNewDeptName(e.target.value)}
                placeholder="e.g. Chaat Counter, Maxlife Site, Staff Canteen"
                className="mt-1 h-9 text-xs"
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Short Code</Label>
                <Input
                  value={newDeptCode}
                  onChange={(e) => setNewDeptCode(e.target.value)}
                  placeholder="e.g. CHAAT"
                  className="mt-1 h-9 text-xs uppercase"
                />
              </div>
              <div>
                <Label className="text-xs">Department Type</Label>
                <Select value={newDeptType} onValueChange={(v) => setNewDeptType(v as StockDepartmentType)}>
                  <SelectTrigger className="mt-1 h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="kitchen_section">Kitchen Section</SelectItem>
                    <SelectItem value="client_company">Client Company Transfer</SelectItem>
                    <SelectItem value="internal_dept">Internal Dept</SelectItem>
                    <SelectItem value="staff_vip">Staff / VIP</SelectItem>
                    <SelectItem value="utility">Packing &amp; Utility</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Default Issue Category</Label>
                <Select value={newDeptCategory} onValueChange={(v) => setNewDeptCategory(v as StockIssueCategory)}>
                  <SelectTrigger className="mt-1 h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STOCK_ISSUE_CATEGORIES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Link Client Company (Optional)</Label>
                <Select value={newDeptCompanyId} onValueChange={setNewDeptCompanyId}>
                  <SelectTrigger className="mt-1 h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NONE">None (Internal)</SelectItem>
                    {dataset.companies.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name} {c.code ? `(${c.code})` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label className="text-xs">Description (Optional)</Label>
              <Input
                value={newDeptDesc}
                onChange={(e) => setNewDeptDesc(e.target.value)}
                placeholder="Notes on what raw items or transfers go here"
                className="mt-1 h-9 text-xs"
              />
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setAddDeptOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={savingDept || !newDeptName.trim()}>
                {savingDept && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                Create Live Department
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
    </StockEntryRefsProvider>
  )
}
