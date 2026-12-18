"use client"

import React, { useMemo, useState } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CheckCircle2, AlertCircle, Upload, Loader2, FileSpreadsheet, Search, Layers, Download } from "lucide-react"
import { toast } from "@/hooks/use-toast"
import { isStockChangePending, type StockWriteOpts } from "@/lib/stock-change-client"
import {
  inspectStockWorkbookSheets,
  parseMasterWorkbookAll,
  parseStockImportFile,
  type ParsedImportRow,
  type WorkbookSheetSummary,
} from "@/lib/stock-excel"
import {
  STOCK_ISSUE_CATEGORIES,
  convertStockUnitQty,
  getCanonicalIngredientUnit,
  resolveIssueDepartment,
  roundAmt,
  type StockIssueCategory,
  type StockIssueDepartment,
  type StockIssueTargetType,
  type ThreeWayResolverIndex,
} from "@/lib/stock-management"
import {
  stockService,
  type StockBuildingRef,
  type StockCompanyRef,
  type StockServiceRef,
  type StockSubServiceRef,
} from "@/lib/firestore/stockService"
import { getEffectiveIngredientPrice, type Ingredient } from "@/lib/firestore"

export type StockImportMode = "opening" | "purchase" | "consumption" | "issue" | "workbook"

interface StockImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: StockImportMode
  defaultDate: string
  resolver: ThreeWayResolverIndex
  ingredients: Ingredient[]
  services?: StockServiceRef[]
  subServices?: StockSubServiceRef[]
  departments?: StockIssueDepartment[]
  companies?: StockCompanyRef[]
  buildings?: StockBuildingRef[]
  userEmail?: string
  onImported: () => Promise<void>
  onDownloadTemplate?: () => Promise<void>
}

const MODE_LABELS: Record<StockImportMode, { title: string; subtitle: string; badge: string }> = {
  opening: {
    title: "Import Opening Stock (Excel / CSV)",
    subtitle: "Upload an Opening Stock sheet. Store / Old SQL names auto-map to Main ERP Ingredients.",
    badge: "Opening Snapshot",
  },
  purchase: {
    title: "Import Purchases (Excel / CSV)",
    subtitle: "Upload supplier/store purchase items. Automatically resolves names via 3-Way linkup & converts packs.",
    badge: "Stock IN",
  },
  consumption: {
    title: "Import Daily Issues / Consumption (Excel / CSV)",
    subtitle: "Upload issue/consumption sheets. Sum of issues automatically computes Consumption.",
    badge: "Issue / Consumption",
  },
  issue: {
    title: "Import Service / Department / Client Site Issues (Excel / CSV)",
    subtitle: "Bulk import issues across 1 or 31 daily tabs. Dates, Sweet/Bakery splits, and 3-Way aliases detect automatically.",
    badge: "Issue / Consumption",
  },
  workbook: {
    title: "Upload Linked Multi-Date Master Workbook (.xlsx)",
    subtitle: "One-click layman sync: reads Opening_Stock + Daily_Purchases + Daily_Issues (or all daily tabs) together across all dates.",
    badge: "Full Workbook Sync",
  },
}

type WorkbookBucketRow = ParsedImportRow & { bucket: "opening" | "purchase" | "issue" }

export function StockImportDialog({
  open,
  onOpenChange,
  mode,
  defaultDate,
  resolver,
  ingredients,
  services = [],
  subServices = [],
  departments = [],
  companies = [],
  buildings = [],
  userEmail,
  onImported,
  onDownloadTemplate,
}: StockImportDialogProps) {
  const [entryDate, setEntryDate] = useState(defaultDate)
  const [targetType, setTargetType] = useState<StockIssueTargetType>("meal_service")
  const [defaultServiceId, setDefaultServiceId] = useState<string>("")
  const [defaultSubServiceId, setDefaultSubServiceId] = useState<string>("NONE")
  const [defaultDepartmentId, setDefaultDepartmentId] = useState<string>("")
  const [defaultCompanyId, setDefaultCompanyId] = useState<string>("")
  const [defaultBuildingId, setDefaultBuildingId] = useState<string>("ALL")
  const [defaultIssueCategory, setDefaultIssueCategory] = useState<StockIssueCategory>("Ad-hoc Kitchen")
  const [rows, setRows] = useState<WorkbookBucketRow[]>([])
  const [sheetName, setSheetName] = useState("")
  const [uploadedFile, setUploadedFile] = useState<File | null>(null)
  const [availableSheets, setAvailableSheets] = useState<WorkbookSheetSummary[]>([])
  const [selectedSheetOption, setSelectedSheetOption] = useState<string>("__AUTO__")
  const [bucketFilter, setBucketFilter] = useState<"all" | "opening" | "purchase" | "issue">("all")
  const [parsing, setParsing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [filterText, setFilterText] = useState("")
  const [showOnlyUnmatched, setShowOnlyUnmatched] = useState(false)

  const activeDepartments = useMemo(
    () => departments.filter((d) => d.isActive),
    [departments]
  )

  const filteredSubServices = useMemo(
    () => subServices.filter((s) => s.serviceId === defaultServiceId),
    [subServices, defaultServiceId]
  )

  const companyBuildings = useMemo(
    () => buildings.filter((b) => b.companyId === defaultCompanyId),
    [buildings, defaultCompanyId]
  )

  React.useEffect(() => {
    if (open) {
      setEntryDate(defaultDate)
      setRows([])
      setSheetName("")
      setUploadedFile(null)
      setAvailableSheets([])
      setSelectedSheetOption("__AUTO__")
      setBucketFilter("all")
      setFilterText("")
      setShowOnlyUnmatched(false)
      if (!defaultServiceId && services.length > 0) {
        setDefaultServiceId(services[0].id)
      }
      if (!defaultDepartmentId && activeDepartments.length > 0) {
        setDefaultDepartmentId(activeDepartments[0].id)
        setDefaultIssueCategory(activeDepartments[0].defaultIssueCategory)
      }
      if (!defaultCompanyId && companies.length > 0) {
        setDefaultCompanyId(companies[0].id)
      }
    }
  }, [open, defaultDate, services, activeDepartments, companies, defaultServiceId, defaultDepartmentId, defaultCompanyId])

  const ingredientsById = useMemo(() => new Map(ingredients.map((i) => [i.id, i])), [ingredients])
  const sortedIngredients = useMemo(
    () => [...ingredients].sort((a, b) => a.name.localeCompare(b.name)),
    [ingredients]
  )

  const parseWithSelection = async (file: File, sheetOpt: string) => {
    setParsing(true)
    try {
      if (mode === "workbook") {
        const res = await parseMasterWorkbookAll({
          file,
          defaultDate: entryDate,
          resolver,
        })
        const combined: WorkbookBucketRow[] = [
          ...res.openingRows.map((r) => ({ ...r, bucket: "opening" as const })),
          ...res.purchaseRows.map((r) => ({ ...r, bucket: "purchase" as const })),
          ...res.issueRows.map((r) => ({ ...r, bucket: "issue" as const })),
        ].map((r, idx) => ({ ...r, rowIndex: idx + 1 }))
        setSheetName(
          `Workbook (${res.openingRows.length} Open · ${res.purchaseRows.length} Purch · ${res.issueRows.length} Issue)`
        )
        setRows(combined)
        toast({
          title: `Loaded ${combined.length} multi-date rows`,
          description: `${res.openingRows.length} Opening · ${res.purchaseRows.length} Purchase · ${res.issueRows.length} Issue rows matched via 3-Way ERP.`,
        })
        return
      }

      const res = await parseStockImportFile({
        file,
        defaultDate: entryDate,
        resolver,
        sheetSelection: sheetOpt === "__AUTO__" ? undefined : sheetOpt,
        modeHint: mode,
      })
      const bucket = mode === "opening" ? "opening" : mode === "purchase" ? "purchase" : "issue"
      const tagged: WorkbookBucketRow[] = res.rows.map((r) => ({ ...r, bucket }))
      setSheetName(res.sheetName)
      setRows(tagged)
      toast({
        title: `Loaded ${tagged.length} rows`,
        description: `Parsed "${res.sheetName}" across ${new Set(tagged.map((r) => r.rawDate)).size || 1} date(s).`,
      })
    } catch (err: any) {
      toast({
        title: "Failed to parse file",
        description: err?.message || "Ensure it is a valid .xlsx, .xls, or .csv file.",
        variant: "destructive",
      })
    } finally {
      setParsing(false)
    }
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadedFile(file)
    setSelectedSheetOption("__AUTO__")
    try {
      const info = await inspectStockWorkbookSheets(file, entryDate)
      setAvailableSheets(info.sheets)
    } catch {
      setAvailableSheets([])
    }
    await parseWithSelection(file, "__AUTO__")
  }

  const updateRowIngredient = (rowIndex: number, ingredientId: string) => {
    const ing = ingredientsById.get(ingredientId)
    if (!ing) return
    const targetUnit = getCanonicalIngredientUnit(ing)
    setRows((prev) =>
      prev.map((r) => {
        if (r.rowIndex !== rowIndex) return r
        const conv = convertStockUnitQty(r.rawQty, r.rawUnit, targetUnit, ing)
        const rate = r.rawRate && r.rawRate > 0 ? r.rawRate : getEffectiveIngredientPrice(ing, entryDate).price
        return {
          ...r,
          matchedIngredientId: ing.id,
          matchedIngredientName: ing.name,
          canonicalUnit: targetUnit,
          convertedQty: conv.qty,
          conversionNote: conv.conversionNote,
          rawRate: rate,
          matchedBy: "manual",
          confidence: 1,
        }
      })
    )
  }

  const updateRowQty = (rowIndex: number, val: string) => {
    const num = Number(val)
    if (!Number.isFinite(num) || num < 0) return
    setRows((prev) => prev.map((r) => (r.rowIndex === rowIndex ? { ...r, convertedQty: num } : r)))
  }

  const summary = useMemo(() => {
    const matched = rows.filter((r) => Boolean(r.matchedIngredientId)).length
    const unmatched = rows.length - matched
    const distinctDates = new Set(rows.map((r) => r.rawDate).filter(Boolean)).size
    const openCount = rows.filter((r) => r.bucket === "opening").length
    const purchCount = rows.filter((r) => r.bucket === "purchase").length
    const issueCount = rows.filter((r) => r.bucket === "issue").length
    return { total: rows.length, matched, unmatched, distinctDates, openCount, purchCount, issueCount }
  }, [rows])

  const visibleRows = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    return rows.filter((r) => {
      if (mode === "workbook" && bucketFilter !== "all" && r.bucket !== bucketFilter) return false
      if (showOnlyUnmatched && r.matchedIngredientId) return false
      if (!q) return true
      return (
        r.rawName.toLowerCase().includes(q) ||
        r.matchedIngredientName.toLowerCase().includes(q) ||
        (r.rawDate || "").includes(q) ||
        (r.rawSupplierOrRecipient || "").toLowerCase().includes(q)
      )
    })
  }, [rows, filterText, showOnlyUnmatched, mode, bucketFilter])

  const handleSave = async () => {
    const validRows = rows.filter((r) => r.matchedIngredientId && r.convertedQty >= 0)
    if (validRows.length === 0) {
      toast({
        title: "No matched rows to import",
        description: "Match at least one row to a Main ERP Ingredient before saving.",
        variant: "destructive",
      })
      return
    }

    setSaving(true)
    // One reason (asked once, if old dates need it) covers every part of the import.
    const importOpts: StockWriteOpts = { source: "import" }
    const sentForApproval: string[] = []
    const held = async (write: () => Promise<unknown>) => {
      try {
        await write()
      } catch (err) {
        if (!isStockChangePending(err)) throw err
        sentForApproval.push(err.request.requestNo)
      }
    }
    try {
      const targetDate = entryDate || defaultDate
      const openingToSave = mode === "workbook" ? validRows.filter((r) => r.bucket === "opening") : mode === "opening" ? validRows : []
      const purchToSave =
        mode === "workbook"
          ? validRows.filter((r) => r.bucket === "purchase" && r.convertedQty > 0)
          : mode === "purchase"
          ? validRows.filter((r) => r.convertedQty > 0)
          : []
      const issuesToSave =
        mode === "workbook"
          ? validRows.filter((r) => r.bucket === "issue" && r.convertedQty > 0)
          : mode === "issue" || mode === "consumption"
          ? validRows.filter((r) => r.convertedQty > 0)
          : []

      if (openingToSave.length > 0) {
        await held(() =>
          stockService.upsertOpeningSnapshots(
          openingToSave.map((r) => {
            const rate = Number(r.rawRate) || 0
            return {
              effectiveDate: r.rawDate || targetDate,
              ingredientId: r.matchedIngredientId!,
              ingredientName: r.matchedIngredientName,
              unit: r.canonicalUnit,
              openingQty: r.convertedQty,
              rate,
              openingAmount: roundAmt(r.convertedQty * rate),
              source: "excel_import",
              notes: r.rawNotesOrSlip || `Imported from ${r.sheetName || sheetName || "Excel"}`,
              createdBy: userEmail || "stock-manager",
            }
          }), importOpts)
        )
      }

      if (purchToSave.length > 0) {
        await held(() =>
          stockService.addPurchasesBatch(
          purchToSave.map((r) => {
            const rate = Number(r.rawRate) || 0
            const amount = r.rawAmount && r.rawAmount > 0 ? roundAmt(r.rawAmount) : roundAmt(r.convertedQty * rate)
            return {
              date: r.rawDate || targetDate,
              ingredientId: r.matchedIngredientId!,
              ingredientName: r.matchedIngredientName,
              unit: r.canonicalUnit,
              qty: r.convertedQty,
              inputQty: r.rawQty,
              inputUnit: r.rawUnit,
              rate,
              amount,
              supplierName: r.rawSupplierOrRecipient || "",
              invoiceNo: r.rawNotesOrSlip || "",
              source: "excel_import",
              aliasUsed: r.rawName !== r.matchedIngredientName ? r.rawName : undefined,
              notes: r.conversionNote || "",
              createdBy: userEmail || "stock-manager",
            }
          }), importOpts)
        )
      }

      if (issuesToSave.length > 0) {
        const selectedSvc = services.find((s) => s.id === defaultServiceId) || null
        const selectedSubSvc =
          defaultSubServiceId !== "NONE"
            ? filteredSubServices.find((s) => s.id === defaultSubServiceId) || null
            : null
        const selectedDept = activeDepartments.find((d) => d.id === defaultDepartmentId) || null
        const selectedComp = companies.find((c) => c.id === defaultCompanyId) || null
        const selectedBldg =
          defaultBuildingId !== "ALL"
            ? companyBuildings.find((b) => b.id === defaultBuildingId) || null
            : null

        await held(() =>
          stockService.addIssuesBatch(
          issuesToSave.map((r) => {
            const rate = Number(r.rawRate) || 0
            const amount = r.rawAmount && r.rawAmount > 0 ? roundAmt(r.rawAmount) : roundAmt(r.convertedQty * rate)
            const partyText = (r.rawSupplierOrRecipient || "").trim()
            const partyLower = partyText.toLowerCase()

            // Auto-match Service (Breakfast/Lunch/Dinner), Company (SBI/Food Sauda), or Vendor Department (Sweet/Bakery/SBA)
            const rowSvc = partyLower
              ? services.find((s) => s.name.toLowerCase() === partyLower || partyLower.includes(s.name.toLowerCase()))
              : null
            if (rowSvc) {
              return {
                date: r.rawDate || targetDate,
                ingredientId: r.matchedIngredientId!,
                ingredientName: r.matchedIngredientName,
                unit: r.canonicalUnit,
                qty: r.convertedQty,
                inputQty: r.rawQty,
                inputUnit: r.rawUnit,
                rate,
                amount,
                targetType: "meal_service" as const,
                issueCategory: "Ad-hoc Kitchen" as const,
                issuedTo: rowSvc.name,
                serviceId: rowSvc.id,
                serviceName: rowSvc.name,
                slipNo: "",
                reason: r.rawNotesOrSlip || `Imported Service Issue (${rowSvc.name})`,
                aliasUsed: r.rawName !== r.matchedIngredientName ? r.rawName : undefined,
                createdBy: userEmail || "stock-manager",
              }
            }

            const rowComp = partyLower
              ? companies.find((c) => c.name.toLowerCase() === partyLower || partyLower.includes(c.name.toLowerCase()))
              : null
            if (rowComp) {
              return {
                date: r.rawDate || targetDate,
                ingredientId: r.matchedIngredientId!,
                ingredientName: r.matchedIngredientName,
                unit: r.canonicalUnit,
                qty: r.convertedQty,
                inputQty: r.rawQty,
                inputUnit: r.rawUnit,
                rate,
                amount,
                targetType: "client_site" as const,
                issueCategory: "Transfer Out" as const,
                issuedTo: rowComp.name,
                companyId: rowComp.id,
                companyName: rowComp.name,
                slipNo: "",
                reason: r.rawNotesOrSlip || `Imported Client Issue (${rowComp.name})`,
                aliasUsed: r.rawName !== r.matchedIngredientName ? r.rawName : undefined,
                createdBy: userEmail || "stock-manager",
              }
            }

            const rowDept = partyText
              ? resolveIssueDepartment({ issuedTo: partyText }, activeDepartments)
              : null

            if (rowDept) {
              return {
                date: r.rawDate || targetDate,
                ingredientId: r.matchedIngredientId!,
                ingredientName: r.matchedIngredientName,
                unit: r.canonicalUnit,
                qty: r.convertedQty,
                inputQty: r.rawQty,
                inputUnit: r.rawUnit,
                rate,
                amount,
                targetType: "vendor_department" as const,
                issueCategory: rowDept.defaultIssueCategory || defaultIssueCategory,
                issuedTo: rowDept.name,
                departmentId: rowDept.id,
                departmentName: rowDept.name,
                slipNo: "",
                reason: r.rawNotesOrSlip || `Imported Issue (${rowDept.name})`,
                aliasUsed: r.rawName !== r.matchedIngredientName ? r.rawName : undefined,
                createdBy: userEmail || "stock-manager",
              }
            }

            if (targetType === "meal_service" && selectedSvc) {
              const issuedToLabel = selectedSubSvc
                ? `${selectedSvc.name} · ${selectedSubSvc.name}`
                : selectedSvc.name
              return {
                date: r.rawDate || targetDate,
                ingredientId: r.matchedIngredientId!,
                ingredientName: r.matchedIngredientName,
                unit: r.canonicalUnit,
                qty: r.convertedQty,
                inputQty: r.rawQty,
                inputUnit: r.rawUnit,
                rate,
                amount,
                targetType: "meal_service" as const,
                issueCategory: "Ad-hoc Kitchen" as const,
                issuedTo: issuedToLabel,
                serviceId: selectedSvc.id,
                serviceName: selectedSvc.name,
                ...(selectedSubSvc ? { subServiceId: selectedSubSvc.id, subServiceName: selectedSubSvc.name } : {}),
                slipNo: "",
                reason: r.rawNotesOrSlip || `Imported Service Issue (${issuedToLabel})`,
                aliasUsed: r.rawName !== r.matchedIngredientName ? r.rawName : undefined,
                createdBy: userEmail || "stock-manager",
              }
            }

            if (targetType === "client_site" && selectedComp) {
              const issuedToLabel = selectedBldg
                ? `${selectedComp.name} · ${selectedBldg.name}`
                : selectedComp.name
              return {
                date: r.rawDate || targetDate,
                ingredientId: r.matchedIngredientId!,
                ingredientName: r.matchedIngredientName,
                unit: r.canonicalUnit,
                qty: r.convertedQty,
                inputQty: r.rawQty,
                inputUnit: r.rawUnit,
                rate,
                amount,
                targetType: "client_site" as const,
                issueCategory: "Transfer Out" as const,
                issuedTo: issuedToLabel,
                companyId: selectedComp.id,
                companyName: selectedComp.name,
                ...(selectedBldg ? { buildingId: selectedBldg.id, buildingName: selectedBldg.name } : {}),
                slipNo: "",
                reason: r.rawNotesOrSlip || `Imported Site Issue (${issuedToLabel})`,
                aliasUsed: r.rawName !== r.matchedIngredientName ? r.rawName : undefined,
                createdBy: userEmail || "stock-manager",
              }
            }

            return {
              date: r.rawDate || targetDate,
              ingredientId: r.matchedIngredientId!,
              ingredientName: r.matchedIngredientName,
              unit: r.canonicalUnit,
              qty: r.convertedQty,
              inputQty: r.rawQty,
              inputUnit: r.rawUnit,
              rate,
              amount,
              targetType: "vendor_department" as const,
              issueCategory: selectedDept?.defaultIssueCategory || defaultIssueCategory,
              issuedTo: partyText || selectedDept?.name || "Kitchen",
              ...(selectedDept ? { departmentId: selectedDept.id, departmentName: selectedDept.name } : {}),
              slipNo: "",
              reason: r.rawNotesOrSlip || "Imported Issue (Consumption)",
              aliasUsed: r.rawName !== r.matchedIngredientName ? r.rawName : undefined,
              createdBy: userEmail || "stock-manager",
            }
          }), importOpts)
        )
      }

      if (sentForApproval.length) {
        toast({
          title: `Sent for approval: ${sentForApproval.join(", ")}`,
          description:
            "Part or all of this import has entries older than yesterday. They are saved once an approver approves; you will get an email.",
        })
        await onImported()
        onOpenChange(false)
        return
      }
      toast({
        title: "Import Saved Successfully",
        description:
          mode === "workbook"
            ? `${openingToSave.length} Opening · ${purchToSave.length} Purchase · ${issuesToSave.length} Issue entries synced across ${summary.distinctDates} date(s).`
            : `${validRows.length} ${MODE_LABELS[mode].badge} entries saved across ${summary.distinctDates} date(s).`,
      })
      await onImported()
      onOpenChange(false)
    } catch (err: any) {
      toast({
        title: "Import Failed",
        description: err?.message || "Could not write imported stock rows.",
        variant: "destructive",
      })
    } finally {
      setSaving(false)
    }
  }

  const meta = MODE_LABELS[mode]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] max-w-5xl max-h-[90vh] flex flex-col p-6">
        <DialogHeader className="border-b pb-3 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle className="flex items-center gap-2 text-lg">
              <FileSpreadsheet className="h-5 w-5 text-indigo-600" />
              {meta.title}
            </DialogTitle>
            <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-200">
              {meta.badge}
            </Badge>
          </div>
          <DialogDescription className="text-xs">{meta.subtitle}</DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 py-3 border-b shrink-0 items-end">
          <div>
            <Label className="text-xs">Upload Excel / CSV File</Label>
            <Input type="file" accept=".xlsx,.xls,.csv" onChange={handleFileChange} className="mt-1 cursor-pointer" />
          </div>
          <div>
            <Label className="text-xs">Default Entry Date</Label>
            <Input
              type="date"
              value={entryDate}
              onChange={(e) => setEntryDate(e.target.value)}
              className="mt-1"
            />
          </div>
          {(mode === "issue" || mode === "consumption" || mode === "workbook") && (
            <>
              <div>
                <Label className="text-xs">Destination Type (From Collections)</Label>
                <Select value={targetType} onValueChange={(v) => setTargetType(v as StockIssueTargetType)}>
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="meal_service">Meal Service &amp; Sub-Service</SelectItem>
                    <SelectItem value="vendor_department">InHouse Vendor Dept</SelectItem>
                    <SelectItem value="client_site">Client Company &amp; Building</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {targetType === "meal_service" ? (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">Service (Meal Time)</Label>
                    <Select
                      value={defaultServiceId}
                      onValueChange={(sid) => {
                        setDefaultServiceId(sid)
                        setDefaultSubServiceId("NONE")
                      }}
                    >
                      <SelectTrigger className="mt-1">
                        <SelectValue placeholder="Service..." />
                      </SelectTrigger>
                      <SelectContent>
                        {services.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Sub-Service</Label>
                    <Select value={defaultSubServiceId} onValueChange={setDefaultSubServiceId}>
                      <SelectTrigger className="mt-1">
                        <SelectValue placeholder="Sub-service..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="NONE">All / Service Level</SelectItem>
                        {filteredSubServices.map((ss) => (
                          <SelectItem key={ss.id} value={ss.id}>
                            {ss.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ) : targetType === "vendor_department" ? (
                <div>
                  <Label className="text-xs">Default Vendor Department</Label>
                  <Select
                    value={defaultDepartmentId}
                    onValueChange={(id) => {
                      setDefaultDepartmentId(id)
                      const dept = activeDepartments.find((d) => d.id === id)
                      if (dept) setDefaultIssueCategory(dept.defaultIssueCategory)
                    }}
                  >
                    <SelectTrigger className="mt-1">
                      <SelectValue placeholder="Pick department..." />
                    </SelectTrigger>
                    <SelectContent>
                      {activeDepartments.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">Company</Label>
                    <Select
                      value={defaultCompanyId}
                      onValueChange={(cid) => {
                        setDefaultCompanyId(cid)
                        setDefaultBuildingId("ALL")
                      }}
                    >
                      <SelectTrigger className="mt-1">
                        <SelectValue placeholder="Company..." />
                      </SelectTrigger>
                      <SelectContent>
                        {companies.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Building</Label>
                    <Select value={defaultBuildingId} onValueChange={setDefaultBuildingId}>
                      <SelectTrigger className="mt-1">
                        <SelectValue placeholder="Building..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ALL">All / Company Level</SelectItem>
                        {companyBuildings.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            {b.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </>
          )}
          {(mode === "opening" || mode === "purchase") && rows.length > 0 && (
            <div className="md:col-span-2 flex flex-wrap items-center gap-2 justify-end">
              <Badge variant="secondary">Total: {summary.total}</Badge>
              <Badge variant="outline">{summary.distinctDates} day(s)</Badge>
              <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">
                Matched: {summary.matched}
              </Badge>
              {summary.unmatched > 0 && (
                <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">
                  Unmatched: {summary.unmatched}
                </Badge>
              )}
            </div>
          )}
        </div>

        {uploadedFile && mode !== "workbook" && availableSheets.length > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 py-2 px-3 bg-indigo-50/60 border border-indigo-200 rounded-md text-xs shrink-0">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-indigo-600" />
              <span className="font-medium text-indigo-950">
                Multi-Tab Excel Detected ({availableSheets.length} tabs):
              </span>
              <Select
                value={selectedSheetOption}
                onValueChange={(val) => {
                  setSelectedSheetOption(val)
                  if (uploadedFile) void parseWithSelection(uploadedFile, val)
                }}
              >
                <SelectTrigger className="h-7 text-xs w-72 bg-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-64">
                  <SelectItem value="__AUTO__">Auto-Select Best / Dated Tabs</SelectItem>
                  <SelectItem value="__ALL_DATA__">All Daily Tabs Combined (Skip Summaries)</SelectItem>
                  {availableSheets.map((s) => (
                    <SelectItem key={s.name} value={s.name}>
                      {s.name} {s.inferredDate ? `(${s.inferredDate})` : ""} · {s.rowCount} rows
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <span className="text-[11px] text-indigo-700">
              {summary.distinctDates} date(s) · {summary.matched} matched
            </span>
          </div>
        )}

        {rows.length > 0 ? (
          <div className="flex-1 min-h-0 flex flex-col gap-2 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="relative w-64">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <Input
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter item, date, or dept..."
                  className="pl-8 h-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {mode === "workbook" && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant={bucketFilter === "all" ? "default" : "outline"}
                      onClick={() => setBucketFilter("all")}
                      className="h-8 text-xs"
                    >
                      All ({summary.total})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={bucketFilter === "opening" ? "default" : "outline"}
                      onClick={() => setBucketFilter("opening")}
                      className="h-8 text-xs"
                    >
                      Opening ({summary.openCount})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={bucketFilter === "purchase" ? "default" : "outline"}
                      onClick={() => setBucketFilter("purchase")}
                      className="h-8 text-xs"
                    >
                      Purchases ({summary.purchCount})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={bucketFilter === "issue" ? "default" : "outline"}
                      onClick={() => setBucketFilter("issue")}
                      className="h-8 text-xs"
                    >
                      Issues ({summary.issueCount})
                    </Button>
                  </>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant={showOnlyUnmatched ? "default" : "outline"}
                  onClick={() => setShowOnlyUnmatched((v) => !v)}
                  className="h-8 text-xs"
                >
                  Unmatched Only ({summary.unmatched})
                </Button>
              </div>
            </div>

            <div className="flex-1 overflow-auto border rounded-md">
              <Table>
                <TableHeader className="bg-slate-50 sticky top-0 z-10">
                  <TableRow>
                    <TableHead className="w-12 text-xs">Row</TableHead>
                    <TableHead className="text-xs w-28">Date</TableHead>
                    {mode === "workbook" && <TableHead className="text-xs w-20">Type</TableHead>}
                    <TableHead className="text-xs">Uploaded Item Name</TableHead>
                    <TableHead className="text-xs">Dept / Party</TableHead>
                    <TableHead className="text-xs">Raw Qty / Unit</TableHead>
                    <TableHead className="text-xs">Main ERP Ingredient</TableHead>
                    <TableHead className="text-xs w-28">ERP Qty</TableHead>
                    <TableHead className="text-xs w-24">Match</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleRows.slice(0, 200).map((r) => (
                    <TableRow key={r.rowIndex}>
                      <TableCell className="text-xs text-slate-500">{r.rowIndex}</TableCell>
                      <TableCell className="text-xs font-mono text-slate-700">{r.rawDate || entryDate}</TableCell>
                      {mode === "workbook" && (
                        <TableCell className="text-[10px]">
                          <Badge
                            variant="outline"
                            className={
                              r.bucket === "purchase"
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : r.bucket === "opening"
                                ? "bg-slate-100 text-slate-700"
                                : "bg-rose-50 text-rose-700 border-rose-200"
                            }
                          >
                            {r.bucket}
                          </Badge>
                        </TableCell>
                      )}
                      <TableCell className="text-xs font-medium">
                        <div>{r.rawName}</div>
                        {r.conversionNote && (
                          <div className="text-[11px] text-indigo-600">{r.conversionNote}</div>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-slate-600">
                        {r.rawSupplierOrRecipient || "Default"}
                      </TableCell>
                      <TableCell className="text-xs text-slate-600">
                        {r.rawQty} {r.rawUnit}
                      </TableCell>
                      <TableCell className="text-xs">
                        <Select
                          value={r.matchedIngredientId || ""}
                          onValueChange={(val) => updateRowIngredient(r.rowIndex, val)}
                        >
                          <SelectTrigger className="h-8 text-xs min-w-[230px]">
                            <SelectValue placeholder="Pick Main ERP Ingredient..." />
                          </SelectTrigger>
                          <SelectContent className="max-h-64">
                            {r.candidates.length > 0 && (
                              <>
                                {r.candidates.map((c) => (
                                  <SelectItem key={`cand-${c.id}`} value={c.id}>
                                    ★ {c.name} ({c.unit})
                                  </SelectItem>
                                ))}
                              </>
                            )}
                            {sortedIngredients.map((ing) => (
                              <SelectItem key={ing.id} value={ing.id}>
                                {ing.name} ({getCanonicalIngredientUnit(ing)})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell className="text-xs">
                        <div className="flex items-center gap-1">
                          <Input
                            type="number"
                            step="any"
                            value={r.convertedQty}
                            onChange={(e) => updateRowQty(r.rowIndex, e.target.value)}
                            className="h-8 text-xs w-20"
                          />
                          <span className="text-[11px] text-slate-500">{r.canonicalUnit}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">
                        {r.matchedIngredientId ? (
                          <Badge
                            variant="outline"
                            className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200 gap-1"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            {r.matchedBy.replace("_", " ")}
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="text-[10px] bg-amber-50 text-amber-700 border-amber-200 gap-1"
                          >
                            <AlertCircle className="h-3 w-3" />
                            unmatched
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {visibleRows.length > 200 && (
                <p className="p-2 text-xs text-slate-500 text-center">
                  Showing first 200 rows out of {visibleRows.length}. All matched rows will be saved on import.
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center py-12 text-center text-slate-500 gap-2 border rounded-md bg-slate-50/60 my-3">
            {parsing ? (
              <>
                <Loader2 className="h-7 w-7 animate-spin text-indigo-600" />
                <p className="text-sm font-medium">Parsing sheet and matching 3-Way ERP ingredients...</p>
              </>
            ) : (
              <>
                <Upload className="h-8 w-8 text-slate-400" />
                <p className="text-sm font-medium text-slate-700">
                  Select an Excel (.xlsx / .xls) or CSV file above
                </p>
                <p className="text-xs max-w-lg text-slate-500">
                  Works with your <strong>Linked Multi-Date Master Workbook</strong>, multi-tab daily workbooks (e.g. <code>01-Dec-26</code>..<code>31-Dec-26</code>), Sweet/Bakery split columns, and wide date-matrix sheets. Store &amp; Old SQL item names map automatically.
                </p>
                {onDownloadTemplate && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void onDownloadTemplate()}
                    className="mt-2 gap-1.5 text-xs bg-white"
                  >
                    <Download className="h-3.5 w-3.5 text-emerald-700" />
                    Download Linked Multi-Date Excel Template (.xlsx)
                  </Button>
                )}
              </>
            )}
          </div>
        )}

        <DialogFooter className="border-t pt-3 shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving || summary.matched === 0}>
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Import {summary.matched} Matched {meta.badge} Rows
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
