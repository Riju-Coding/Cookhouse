"use client"

import React, { useState, useEffect, useMemo } from "react"
import Link from "next/link"
import * as XLSX from "xlsx"
import {
  collection,
  getDocs,
  addDoc,
  updateDoc,
  doc,
  writeBatch,
  serverTimestamp,
} from "firebase/firestore"
import { db } from "@/lib/firebase"
import {
  companiesService,
  buildingsService,
  servicesService,
  subServicesService,
  mealPlansService,
  subMealPlansService,
  menuItemsService,
  mealPlanStructureAssignmentsService,
  clearCacheKey,
  type Company,
  type Building,
  type MealPlanStructureAssignment,
} from "@/lib/services"
import type { Service, SubService, MealPlan, SubMealPlan, MenuItem } from "@/lib/types"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { toast } from "@/hooks/use-toast"
import {
  ArrowLeft,
  Upload,
  FileSpreadsheet,
  Sparkles,
  Loader2,
  Building2,
  Calendar,
  CheckCircle2,
  AlertCircle,
  Search,
  X,
  GitMerge,
  Layers,
  Trash2,
  Eye,
  Plus,
  RefreshCw,
  ArrowRight,
  Wand2,
} from "lucide-react"

interface LoadedExcelSheet {
  id: string
  fileName: string
  sheetName: string
  hintServiceId: string // "AUTO" or serviceId
  rows: any[][]
  rowCount: number
  colCount: number
}

interface ParsedDishEntry {
  tempId: string
  date: string
  serviceId: string
  serviceName: string
  subServiceId: string
  subServiceName: string
  mealPlanId: string
  mealPlanName: string
  subMealPlanId: string
  subMealPlanName: string
  rawDishName: string
  matchedMenuItemId: string | null
  matchedMenuItemName: string
  isNewItem: boolean
  confidence: "exact" | "fuzzy" | "new"
  reasoning: string
  sourceSheet: string
}

interface CompanyMenuDoc {
  id: string
  companyId: string
  companyName: string
  buildingId: string
  buildingName: string
  startDate: string
  endDate: string
  status: string
  combinedMenuId?: string
  menuData?: Record<string, any>
}

export default function ExcelCompanyMenuUploadPage() {
  const [activeTab, setActiveTab] = useState<"upload" | "reverse">("upload")
  const [loadingMaster, setLoadingMaster] = useState(true)

  // Master data
  const [companies, setCompanies] = useState<Company[]>([])
  const [buildings, setBuildings] = useState<Building[]>([])
  const [services, setServices] = useState<Service[]>([])
  const [subServices, setSubServices] = useState<SubService[]>([])
  const [mealPlans, setMealPlans] = useState<MealPlan[]>([])
  const [subMealPlans, setSubMealPlans] = useState<SubMealPlan[]>([])
  const [menuItems, setMenuItems] = useState<MenuItem[]>([])
  const [structureAssignments, setStructureAssignments] = useState<MealPlanStructureAssignment[]>([])

  // Upload Tab State
  const [selectedCompanyId, setSelectedCompanyId] = useState("")
  const [selectedBuildingId, setSelectedBuildingId] = useState("")
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>([])
  const [monthHint, setMonthHint] = useState(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
  })
  const [loadedSheets, setLoadedSheets] = useState<LoadedExcelSheet[]>([])
  const [isParsingAi, setIsParsingAi] = useState(false)

  // Company Preview Modal State
  const [previewOpen, setPreviewOpen] = useState(false)
  const [parsedItems, setParsedItems] = useState<ParsedDishEntry[]>([])
  const [previewDates, setPreviewDates] = useState<string[]>([])
  const [previewMeta, setPreviewMeta] = useState<any>(null)
  const [previewSearch, setPreviewSearch] = useState("")
  const [mergeExistingMode, setMergeExistingMode] = useState<"merge" | "new">("merge")
  const [existingMatchingMenu, setExistingMatchingMenu] = useState<CompanyMenuDoc | null>(null)
  const [isFinalUploading, setIsFinalUploading] = useState(false)

  // Inline item editor inside Preview Modal
  const [editingEntry, setEditingEntry] = useState<ParsedDishEntry | null>(null)
  const [itemSearchInEdit, setItemSearchInEdit] = useState("")

  // Reverse Engineering Tab State
  const [allCompanyMenus, setAllCompanyMenus] = useState<CompanyMenuDoc[]>([])
  const [loadingCompanyMenus, setLoadingCompanyMenus] = useState(false)
  const [revStartDate, setRevStartDate] = useState(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`
  })
  const [revEndDate, setRevEndDate] = useState(() => {
    const now = new Date()
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(last).padStart(2, "0")}`
  })
  const [selectedReverseMenuIds, setSelectedReverseMenuIds] = useState<string[]>([])
  const [revPreviewOpen, setRevPreviewOpen] = useState(false)
  const [revCombinedMenuData, setRevCombinedMenuData] = useState<Record<string, any>>({})
  const [revItemBuildingCounts, setRevItemBuildingCounts] = useState<Record<string, number>>({})
  const [revDates, setRevDates] = useState<string[]>([])
  const [revSearch, setRevSearch] = useState("")
  const [isPublishingCombined, setIsPublishingCombined] = useState(false)

  useEffect(() => {
    loadInitialData()
  }, [])

  const loadInitialData = async () => {
    try {
      setLoadingMaster(true)
      const [comps, blds, srvs, subSrvs, mps, smps, items, structs] = await Promise.all([
        companiesService.getAll(),
        buildingsService.getAll(),
        servicesService.getAll(),
        subServicesService.getAll(),
        mealPlansService.getAll(),
        subMealPlansService.getAll(),
        menuItemsService.getAll(),
        mealPlanStructureAssignmentsService.getAll(),
      ])

      const activeComps = comps.filter((c: any) => !c.status || c.status === "active").sort((a, b) => a.name.localeCompare(b.name))
      const activeBlds = blds.filter((b: any) => !b.status || b.status === "active").sort((a, b) => a.name.localeCompare(b.name))
      const activeSrvs = srvs.filter((s: any) => !s.status || s.status === "active").sort((a: any, b: any) => (a.order || 999) - (b.order || 999))
      const activeMps = mps.filter((m: any) => !m.status || m.status === "active").sort((a: any, b: any) => (a.order || 999) - (b.order || 999))
      const activeSmps = smps.filter((s: any) => !s.status || s.status === "active").sort((a: any, b: any) => (a.order || 999) - (b.order || 999))

      setCompanies(activeComps)
      setBuildings(activeBlds)
      setServices(activeSrvs)
      setSubServices(subSrvs)
      setMealPlans(activeMps)
      setSubMealPlans(activeSmps)
      setMenuItems(items)
      setStructureAssignments(structs.filter((s: any) => !s.status || s.status === "active"))
    } catch (err) {
      console.error("Failed to load master data:", err)
      toast({ title: "Load Error", description: "Could not load companies, buildings, or meal structures.", variant: "destructive" })
    } finally {
      setLoadingMaster(false)
    }
  }

  const loadCompanyMenusForReverse = async () => {
    try {
      setLoadingCompanyMenus(true)
      const snap = await getDocs(collection(db, "companyMenus"))
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }) as CompanyMenuDoc)
        .filter((m) => !m.status || m.status === "active")
        .sort((a, b) => (b.startDate || "").localeCompare(a.startDate || ""))
      setAllCompanyMenus(list)
    } catch (err) {
      console.error("Error loading companyMenus:", err)
    } finally {
      setLoadingCompanyMenus(false)
    }
  }

  useEffect(() => {
    if (activeTab === "reverse" && allCompanyMenus.length === 0) {
      loadCompanyMenusForReverse()
    }
  }, [activeTab])

  const filteredBuildings = useMemo(() => {
    if (!selectedCompanyId) return []
    return buildings.filter((b) => b.companyId === selectedCompanyId)
  }, [buildings, selectedCompanyId])

  const activeBuildingStructure = useMemo(() => {
    if (!selectedCompanyId || !selectedBuildingId) return null
    return (
      structureAssignments.find(
        (s) => s.companyId === selectedCompanyId && s.buildingId === selectedBuildingId
      ) || null
    )
  }, [structureAssignments, selectedCompanyId, selectedBuildingId])

  // Auto-select services available in the building's MealPlanStructure when building changes
  useEffect(() => {
    if (activeBuildingStructure?.weekStructure) {
      const svcIds = new Set<string>()
      Object.values(activeBuildingStructure.weekStructure).forEach((dayArr) => {
        if (!Array.isArray(dayArr)) return
        dayArr.forEach((s: any) => {
          if (s.serviceId) svcIds.add(s.serviceId)
        })
      })
      if (svcIds.size > 0) {
        setSelectedServiceIds(Array.from(svcIds))
      }
    }
  }, [activeBuildingStructure])

  const toggleServiceSelection = (serviceId: string) => {
    setSelectedServiceIds((prev) =>
      prev.includes(serviceId) ? prev.filter((id) => id !== serviceId) : [...prev, serviceId]
    )
  }

  const handleExcelFilesAdded = async (files: FileList | null, hintServiceId = "AUTO") => {
    if (!files || files.length === 0) return

    const newSheets: LoadedExcelSheet[] = []
    for (const file of Array.from(files)) {
      try {
        const buffer = await file.arrayBuffer()
        const wb = XLSX.read(buffer, { type: "array" })
        for (const sheetName of wb.SheetNames) {
          const ws = wb.Sheets[sheetName]
          const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: "" })
          const nonEmpty = rows.filter((r) => Array.isArray(r) && r.some((c) => String(c || "").trim() !== ""))
          if (nonEmpty.length === 0) continue

          // Infer service hint from sheetName or fileName if AUTO
          let resolvedHint = hintServiceId
          if (resolvedHint === "AUTO") {
            const combo = `${file.name} ${sheetName}`.toLowerCase()
            const matchedSvc = services.find((s) => {
              const sn = s.name.toLowerCase()
              if (combo.includes(sn)) return true
              if (sn.includes("breakfast") && /\bbf\b/.test(combo)) return true
              if (sn.includes("snack") && combo.includes("high tea")) return true
              return false
            })
            if (matchedSvc) resolvedHint = matchedSvc.id
          }

          const maxCols = nonEmpty.reduce((m, r) => Math.max(m, r.length), 0)
          newSheets.push({
            id: `${file.name}_${sheetName}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            fileName: file.name,
            sheetName,
            hintServiceId: resolvedHint,
            rows: nonEmpty,
            rowCount: nonEmpty.length,
            colCount: maxCols,
          })
        }
      } catch (err: any) {
        toast({ title: "Excel Read Error", description: `Could not read ${file.name}: ${err.message}`, variant: "destructive" })
      }
    }

    if (newSheets.length > 0) {
      setLoadedSheets((prev) => [...prev, ...newSheets])
      toast({
        title: "Excel Loaded",
        description: `Loaded ${newSheets.length} sheet(s) ready for AI parsing.`,
      })
    }
  }

  const handleAnalyzeWithAI = async () => {
    if (!selectedCompanyId || !selectedBuildingId) {
      toast({ title: "Select Company & Building", description: "Please choose both company and building first.", variant: "destructive" })
      return
    }
    if (selectedServiceIds.length === 0) {
      toast({ title: "Select Meal Times", description: "Please select at least one Meal Time (e.g., Breakfast, Lunch, Dinner).", variant: "destructive" })
      return
    }
    if (loadedSheets.length === 0) {
      toast({ title: "Upload Excel File", description: "Please upload at least one Excel sheet.", variant: "destructive" })
      return
    }

    const compObj = companies.find((c) => c.id === selectedCompanyId)
    const bldObj = buildings.find((b) => b.id === selectedBuildingId)

    setIsParsingAi(true)
    try {
      const resp = await fetch("/api/ai/parse-company-menu-excel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sheets: loadedSheets.map((s) => ({
            fileName: s.fileName,
            sheetName: s.sheetName,
            hintServiceId: s.hintServiceId === "AUTO" ? undefined : s.hintServiceId,
            rows: s.rows,
          })),
          companyId: selectedCompanyId,
          companyName: compObj?.name || "",
          buildingId: selectedBuildingId,
          buildingName: bldObj?.name || "",
          selectedServiceIds,
          monthHint,
          buildingStructure: activeBuildingStructure?.weekStructure || null,
          services: services.map((s) => ({ id: s.id, name: s.name })),
          subServices: subServices.map((s) => ({ id: s.id, name: s.name, serviceId: s.serviceId })),
          mealPlans: mealPlans.map((m) => ({ id: m.id, name: m.name })),
          subMealPlans: subMealPlans.map((s) => ({ id: s.id, name: s.name, mealPlanId: s.mealPlanId })),
          menuItems: menuItems.map((m) => ({ id: m.id, name: m.name })),
        }),
      })

      const data = await resp.json()
      if (!resp.ok) {
        throw new Error(data.error || "AI parsing failed")
      }

      if (!data.items || data.items.length === 0) {
        toast({
          title: "No Menu Items Detected",
          description: "Could not find date + dish cells in the uploaded sheets. Check date formatting or Month Hint.",
          variant: "destructive",
        })
        return
      }

      setParsedItems(data.items)
      setPreviewDates(data.dates || [])
      setPreviewMeta(data.meta || null)

      // Check if existing companyMenu exists for this building & date range
      const snap = await getDocs(collection(db, "companyMenus"))
      const existing = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }) as CompanyMenuDoc)
        .find(
          (m) =>
            m.companyId === selectedCompanyId &&
            m.buildingId === selectedBuildingId &&
            (!m.status || m.status === "active") &&
            m.startDate <= data.endDate &&
            m.endDate >= data.startDate
        )
      setExistingMatchingMenu(existing || null)
      setMergeExistingMode(existing ? "merge" : "new")
      setPreviewOpen(true)

      toast({
        title: "AI Menu Mapping Complete!",
        description: `Extracted ${data.items.length} dish entries across ${data.dates.length} date(s). Review in the preview modal before final upload.`,
      })
    } catch (err: any) {
      console.error("AI analysis failed:", err)
      toast({ title: "AI Parse Error", description: err.message || "Failed to parse Excel.", variant: "destructive" })
    } finally {
      setIsParsingAi(false)
    }
  }

  // Group parsed items by Service -> MealPlan -> SubMealPlan for Company Menu Preview Modal
  const previewServiceGroups = useMemo(() => {
    const q = previewSearch.trim().toLowerCase()
    const svcIdsInParsed = new Set(parsedItems.map((p) => p.serviceId))
    const activeOrderServices = services.filter((s) => svcIdsInParsed.has(s.id) || selectedServiceIds.includes(s.id))

    return activeOrderServices
      .map((svc) => {
        const svcEntries = parsedItems.filter((p) => p.serviceId === svc.id)
        if (svcEntries.length === 0) return null

        // Collect (mealPlanId, subMealPlanId) rows present in parsedEntries OR building structure
        const mpGroups = mealPlans
          .map((mp) => {
            const mpEntries = svcEntries.filter((p) => p.mealPlanId === mp.id)
            if (mpEntries.length === 0) return null
            const smpIds = new Set(mpEntries.map((p) => p.subMealPlanId))
            const smps = subMealPlans
              .filter((smp) => smpIds.has(smp.id))
              .filter((smp) => {
                if (!q) return true
                if (mp.name.toLowerCase().includes(q) || smp.name.toLowerCase().includes(q)) return true
                return mpEntries.some(
                  (e) => e.subMealPlanId === smp.id && e.matchedMenuItemName.toLowerCase().includes(q)
                )
              })
            if (smps.length === 0) return null
            return { mealPlan: mp, subMealPlans: smps }
          })
          .filter(Boolean) as Array<{ mealPlan: MealPlan; subMealPlans: SubMealPlan[] }>

        if (mpGroups.length === 0) return null
        return { service: svc, mealPlanGroups: mpGroups }
      })
      .filter(Boolean) as Array<{ service: Service; mealPlanGroups: Array<{ mealPlan: MealPlan; subMealPlans: SubMealPlan[] }> }>
  }, [parsedItems, services, mealPlans, subMealPlans, selectedServiceIds, previewSearch])

  const handleFinalUploadCompanyMenu = async () => {
    if (parsedItems.length === 0 || !selectedCompanyId || !selectedBuildingId) return

    setIsFinalUploading(true)
    try {
      const compObj = companies.find((c) => c.id === selectedCompanyId)
      const bldObj = buildings.find((b) => b.id === selectedBuildingId)

      // 1. Auto-create any new MenuItems cleanly in Firestore so every entry has a real ID
      const uniqueNewNames = Array.from(
        new Set(parsedItems.filter((p) => p.isNewItem && !p.matchedMenuItemId).map((p) => p.matchedMenuItemName.trim()))
      )
      const createdMap = new Map<string, string>()

      if (uniqueNewNames.length > 0) {
        for (let i = 0; i < uniqueNewNames.length; i += 200) {
          const chunk = uniqueNewNames.slice(i, i + 200)
          const batch = writeBatch(db)
          chunk.forEach((name) => {
            const newRef = doc(collection(db, "menuItems"))
            createdMap.set(name.toUpperCase(), newRef.id)
            batch.set(newRef, {
              name,
              category: "",
              description: "Auto-created during Excel Company Menu Upload",
              price: 0,
              isVegetarian: !/(CHICKEN|MUTTON|EGG|FISH|PRAWN|NON VEG)/i.test(name),
              isVegan: false,
              isGlutenFree: false,
              spiceLevel: "medium",
              availability: "always",
              status: "active",
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          })
          await batch.commit()
        }
        clearCacheKey("menuItems")
      }

      // 2. Build 5-level menuData: [date][serviceId][subServiceId][mealPlanId][subMealPlanId] = { menuItemIds }
      const builtMenuData: Record<string, any> =
        mergeExistingMode === "merge" && existingMatchingMenu?.menuData
          ? JSON.parse(JSON.stringify(existingMatchingMenu.menuData))
          : {}

      for (const entry of parsedItems) {
        const finalId =
          entry.matchedMenuItemId || createdMap.get(entry.matchedMenuItemName.trim().toUpperCase())
        if (!finalId) continue

        if (!builtMenuData[entry.date]) builtMenuData[entry.date] = {}
        if (!builtMenuData[entry.date][entry.serviceId]) builtMenuData[entry.date][entry.serviceId] = {}
        if (!builtMenuData[entry.date][entry.serviceId][entry.subServiceId]) {
          builtMenuData[entry.date][entry.serviceId][entry.subServiceId] = {}
        }
        if (!builtMenuData[entry.date][entry.serviceId][entry.subServiceId][entry.mealPlanId]) {
          builtMenuData[entry.date][entry.serviceId][entry.subServiceId][entry.mealPlanId] = {}
        }
        if (!builtMenuData[entry.date][entry.serviceId][entry.subServiceId][entry.mealPlanId][entry.subMealPlanId]) {
          builtMenuData[entry.date][entry.serviceId][entry.subServiceId][entry.mealPlanId][entry.subMealPlanId] = {
            menuItemIds: [],
          }
        }
        const cell =
          builtMenuData[entry.date][entry.serviceId][entry.subServiceId][entry.mealPlanId][entry.subMealPlanId]
        if (!cell.menuItemIds.includes(finalId)) {
          cell.menuItemIds.push(finalId)
        }
      }

      const allDates = Object.keys(builtMenuData).sort()
      const finalStart = allDates[0] || previewDates[0]
      const finalEnd = allDates[allDates.length - 1] || previewDates[previewDates.length - 1]

      if (mergeExistingMode === "merge" && existingMatchingMenu?.id) {
        await updateDoc(doc(db, "companyMenus", existingMatchingMenu.id), {
          startDate: finalStart,
          endDate: finalEnd,
          menuData: builtMenuData,
          updatedAt: serverTimestamp(),
        })
        toast({
          title: "Company Menu Merged & Updated!",
          description: `Updated "${compObj?.name} - ${bldObj?.name}" (${finalStart} to ${finalEnd}). ${uniqueNewNames.length} new menu item(s) added.`,
        })
      } else {
        await addDoc(collection(db, "companyMenus"), {
          companyId: selectedCompanyId,
          companyName: compObj?.name || "",
          buildingId: selectedBuildingId,
          buildingName: bldObj?.name || "",
          startDate: finalStart,
          endDate: finalEnd,
          status: "active",
          combinedMenuId: `excel_${selectedCompanyId}_${finalStart}_${finalEnd}`,
          sourceType: "excel_ai_upload",
          menuData: builtMenuData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
        toast({
          title: "Company Menu Uploaded Successfully!",
          description: `Saved menu for "${compObj?.name} - ${bldObj?.name}" (${finalStart} to ${finalEnd}). ${uniqueNewNames.length} new item(s) created.`,
        })
      }

      clearCacheKey("companyMenus-")
      setPreviewOpen(false)
      setLoadedSheets([])
      setParsedItems([])
      // Pre-fill reverse tab dates and refresh companyMenus
      setRevStartDate(finalStart)
      setRevEndDate(finalEnd)
      loadCompanyMenusForReverse()
    } catch (err: any) {
      console.error("Final upload error:", err)
      toast({ title: "Upload Failed", description: err.message || "Error saving company menu.", variant: "destructive" })
    } finally {
      setIsFinalUploading(false)
    }
  }

  // ─── Reverse Engineering Logic: Company Menus -> Combined Menu ──────────────
  const candidateMenusForReverse = useMemo(() => {
    return allCompanyMenus.filter((m) => {
      if (!m.startDate || !m.endDate) return false
      return m.startDate <= revEndDate && m.endDate >= revStartDate
    })
  }, [allCompanyMenus, revStartDate, revEndDate])

  useEffect(() => {
    setSelectedReverseMenuIds(candidateMenusForReverse.map((m) => m.id))
  }, [candidateMenusForReverse])

  const handleRunReverseEngineering = () => {
    const selectedMenus = candidateMenusForReverse.filter((m) => selectedReverseMenuIds.includes(m.id))
    if (selectedMenus.length === 0) {
      toast({ title: "No Company Menus Selected", description: "Select at least one company menu to reverse engineer.", variant: "destructive" })
      return
    }

    const combined: Record<string, any> = {}
    const buildingTrackers: Record<string, Set<string>> = {} // key: `${date}|${sId}|${mpId}|${smpId}|${itemId}` -> Set<buildingKey>
    const datesSet = new Set<string>()

    for (const cm of selectedMenus) {
      const bKey = `${cm.companyId}_${cm.buildingId}`
      const md = cm.menuData || {}
      for (const date of Object.keys(md)) {
        if (date < revStartDate || date > revEndDate) continue
        datesSet.add(date)
        const dayObj = md[date] || {}
        for (const sId of Object.keys(dayObj)) {
          const svcObj = dayObj[sId] || {}
          for (const ssId of Object.keys(svcObj)) {
            const ssObj = svcObj[ssId] || {}
            for (const mpId of Object.keys(ssObj)) {
              const mpObj = ssObj[mpId] || {}
              for (const smpId of Object.keys(mpObj)) {
                const cell = mpObj[smpId]
                const ids: string[] = cell?.menuItemIds || []
                if (ids.length === 0) continue

                if (!combined[date]) combined[date] = {}
                if (!combined[date][sId]) combined[date][sId] = {}
                if (!combined[date][sId][ssId]) combined[date][sId][ssId] = {}
                if (!combined[date][sId][ssId][mpId]) combined[date][sId][ssId][mpId] = {}
                if (!combined[date][sId][ssId][mpId][smpId]) {
                  combined[date][sId][ssId][mpId][smpId] = { menuItemIds: [] }
                }
                const targetArr: string[] = combined[date][sId][ssId][mpId][smpId].menuItemIds
                for (const itemId of ids) {
                  if (!targetArr.includes(itemId)) targetArr.push(itemId)
                  const tKey = `${date}|${sId}|${mpId}|${smpId}|${itemId}`
                  if (!buildingTrackers[tKey]) buildingTrackers[tKey] = new Set()
                  buildingTrackers[tKey].add(bKey)
                }
              }
            }
          }
        }
      }
    }

    const counts: Record<string, number> = {}
    Object.entries(buildingTrackers).forEach(([k, set]) => {
      counts[k] = set.size
    })

    const sortedDates = Array.from(datesSet).sort()
    if (sortedDates.length === 0) {
      toast({
        title: "No Menu Dates Found in Range",
        description: `Selected company menus did not have dish entries between ${revStartDate} and ${revEndDate}.`,
        variant: "destructive",
      })
      return
    }

    setRevCombinedMenuData(combined)
    setRevItemBuildingCounts(counts)
    setRevDates(sortedDates)
    setRevPreviewOpen(true)
  }

  const revServiceGroups = useMemo(() => {
    const q = revSearch.trim().toLowerCase()
    return services
      .map((svc) => {
        const mpGroups = mealPlans
          .map((mp) => {
            const smps = subMealPlans
              .filter((smp) => smp.mealPlanId === mp.id)
              .filter((smp) => {
                // Check if this (svc, mp, smp) has any items in revCombinedMenuData
                let hasAny = false
                let matchesSearch = !q || mp.name.toLowerCase().includes(q) || smp.name.toLowerCase().includes(q)
                for (const dt of revDates) {
                  const svcObj = revCombinedMenuData[dt]?.[svc.id] || {}
                  for (const ssId of Object.keys(svcObj)) {
                    const ids: string[] = svcObj[ssId]?.[mp.id]?.[smp.id]?.menuItemIds || []
                    if (ids.length > 0) {
                      hasAny = true
                      if (q && !matchesSearch) {
                        for (const id of ids) {
                          const nm = menuItems.find((mi) => mi.id === id)?.name || ""
                          if (nm.toLowerCase().includes(q)) matchesSearch = true
                        }
                      }
                    }
                  }
                }
                return hasAny && matchesSearch
              })
            if (smps.length === 0) return null
            return { mealPlan: mp, subMealPlans: smps }
          })
          .filter(Boolean) as Array<{ mealPlan: MealPlan; subMealPlans: SubMealPlan[] }>
        if (mpGroups.length === 0) return null
        return { service: svc, mealPlanGroups: mpGroups }
      })
      .filter(Boolean) as Array<{ service: Service; mealPlanGroups: Array<{ mealPlan: MealPlan; subMealPlans: SubMealPlan[] }> }>
  }, [services, mealPlans, subMealPlans, revDates, revCombinedMenuData, revSearch, menuItems])

  const handlePublishReverseCombinedMenu = async () => {
    const selectedMenus = candidateMenusForReverse.filter((m) => selectedReverseMenuIds.includes(m.id))
    if (selectedMenus.length === 0 || revDates.length === 0) return

    setIsPublishingCombined(true)
    try {
      const startDate = revDates[0]
      const endDate = revDates[revDates.length - 1]

      const newCombinedRef = await addDoc(collection(db, "combinedMenus"), {
        startDate,
        endDate,
        status: "active",
        sourceType: "reverse_engineered_from_company_menus",
        sourceCompanyMenuIds: selectedMenus.map((m) => m.id),
        menuData: revCombinedMenuData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })

      // Link all contributing companyMenus to this new combinedMenuId
      const batch = writeBatch(db)
      selectedMenus.forEach((m) => {
        batch.update(doc(db, "companyMenus", m.id), {
          combinedMenuId: newCombinedRef.id,
          updatedAt: serverTimestamp(),
        })
      })
      await batch.commit()

      clearCacheKey("companyMenus-")
      setRevPreviewOpen(false)
      loadCompanyMenusForReverse()

      toast({
        title: "Combined Menu Reverse Engineered & Published!",
        description: `Created Combined Menu (${startDate} to ${endDate}) and linked ${selectedMenus.length} Company Menu(s).`,
      })
    } catch (err: any) {
      console.error("Failed publishing reverse combined menu:", err)
      toast({ title: "Publish Error", description: err.message || "Could not publish combined menu.", variant: "destructive" })
    } finally {
      setIsPublishingCombined(false)
    }
  }

  const getMenuItemName = (id: string) => menuItems.find((m) => m.id === id)?.name || id

  const formatDateHeader = (dateStr: string) => {
    const d = new Date(`${dateStr}T00:00:00`)
    return {
      short: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      day: d.toLocaleDateString("en-US", { weekday: "long" }),
    }
  }

  if (loadingMaster) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        <p className="text-sm text-slate-500 font-medium">Loading Companies, Meal Plan Structures &amp; Menu Catalog...</p>
      </div>
    )
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Link href="/admin/company-menus">
            <Button variant="outline" size="sm">
              <ArrowLeft className="h-4 w-4 mr-2" /> Back to Company Menus
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
              <FileSpreadsheet className="h-6 w-6 text-indigo-600" />
              Excel Company Menu Upload &amp; Reverse Combined Sync
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload client/legacy Excel menus by Company, Building &amp; Meal Time — AI resolves Dates, Meal Plans &amp; Sub-Meal-Plans automatically, then Reverse Engineers the Master Combined Menu.
            </p>
          </div>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as "upload" | "reverse")} className="space-y-6">
        <TabsList className="grid w-full max-w-2xl grid-cols-2 h-11 p-1 bg-slate-100 rounded-xl">
          <TabsTrigger value="upload" className="rounded-lg font-bold text-xs gap-2 data-[state=active]:bg-white data-[state=active]:text-indigo-700 data-[state=active]:shadow-sm">
            <Sparkles className="h-4 w-4" />
            1. AI Excel Upload (Company Wise)
          </TabsTrigger>
          <TabsTrigger value="reverse" className="rounded-lg font-bold text-xs gap-2 data-[state=active]:bg-white data-[state=active]:text-emerald-700 data-[state=active]:shadow-sm">
            <GitMerge className="h-4 w-4" />
            2. Reverse Engineer Combined Menu
          </TabsTrigger>
        </TabsList>

        {/* ════════════════════════════════════════════════════════════════════════
            TAB 1: AI EXCEL MENU UPLOAD (COMPANY & BUILDING WISE)
           ════════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="upload" className="space-y-6 m-0">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Column: Selection & Meal Times */}
            <Card className="lg:col-span-5 border-slate-200 shadow-sm">
              <CardHeader className="pb-4 border-b bg-slate-50/50">
                <CardTitle className="text-base font-bold flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-indigo-600" />
                  Step 1: Company, Building &amp; Meal Times
                </CardTitle>
                <CardDescription className="text-xs">
                  Select target building and one or multiple Meal Times (Services) present in your Excel files.
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-5 space-y-5">
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-700">Company</Label>
                  <Select
                    value={selectedCompanyId}
                    onValueChange={(v) => {
                      setSelectedCompanyId(v)
                      setSelectedBuildingId("")
                    }}
                  >
                    <SelectTrigger className="h-10">
                      <SelectValue placeholder="Select a company..." />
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

                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-700">Building</Label>
                  <Select
                    value={selectedBuildingId}
                    onValueChange={setSelectedBuildingId}
                    disabled={!selectedCompanyId}
                  >
                    <SelectTrigger className="h-10">
                      <SelectValue placeholder={selectedCompanyId ? "Select a building..." : "Select company first"} />
                    </SelectTrigger>
                    <SelectContent>
                      {filteredBuildings.map((b) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {selectedBuildingId && (
                    <div className={`mt-2 p-2.5 rounded-lg border text-xs flex items-center gap-2 ${activeBuildingStructure ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-amber-50 border-amber-200 text-amber-800"}`}>
                      {activeBuildingStructure ? (
                        <>
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                          <span>Active Meal Plan Structure linked — AI will map strictly to this building&apos;s Sub-Meal-Plans.</span>
                        </>
                      ) : (
                        <>
                          <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
                          <span>No explicit Meal Plan Structure saved for this building yet — AI will use global Meal Plan catalog.</span>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-bold text-slate-700">Meal Times (Multi-Select)</Label>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedServiceIds(
                          selectedServiceIds.length === services.length ? [] : services.map((s) => s.id)
                        )
                      }
                      className="text-[11px] font-semibold text-indigo-600 hover:underline"
                    >
                      {selectedServiceIds.length === services.length ? "Clear All" : "Select All"}
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {services.map((svc) => {
                      const checked = selectedServiceIds.includes(svc.id)
                      return (
                        <div
                          key={svc.id}
                          onClick={() => toggleServiceSelection(svc.id)}
                          className={`flex items-center gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-all ${
                            checked
                              ? "bg-indigo-50 border-indigo-500 text-indigo-900 shadow-2xs"
                              : "bg-white border-slate-200 text-slate-600 hover:border-slate-300"
                          }`}
                        >
                          <Checkbox checked={checked} onCheckedChange={() => {}} />
                          <span className="text-xs font-bold">{svc.name}</span>
                        </div>
                      )
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-700">Month / Year Hint (for partial Excel dates like &quot;01-Dec&quot;)</Label>
                  <Input
                    type="month"
                    value={monthHint}
                    onChange={(e) => setMonthHint(e.target.value)}
                    className="h-9 text-xs"
                  />
                </div>
              </CardContent>
            </Card>

            {/* Right Column: Excel Dropzones (Combined OR Meal-Time Wise) */}
            <Card className="lg:col-span-7 border-slate-200 shadow-sm flex flex-col">
              <CardHeader className="pb-4 border-b bg-slate-50/50">
                <CardTitle className="text-base font-bold flex items-center gap-2">
                  <Upload className="h-4 w-4 text-indigo-600" />
                  Step 2: Upload Excel Menu Files (Combined or Meal-Time Wise)
                </CardTitle>
                <CardDescription className="text-xs">
                  Upload 1 master Excel containing all meal times, OR upload separate Excels under each selected Meal Time below.
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-5 space-y-5 flex-1 flex flex-col justify-between">
                <div className="space-y-4">
                  {/* Universal Combined Excel Dropzone */}
                  <label className="flex flex-col items-center justify-center border-2 border-dashed border-indigo-300 bg-indigo-50/30 hover:bg-indigo-50/70 rounded-xl p-5 cursor-pointer transition-all">
                    <FileSpreadsheet className="h-8 w-8 text-indigo-600 mb-2" />
                    <span className="text-sm font-bold text-indigo-950">Drop Combined / Multi-Sheet Excel (.xlsx, .xls, .csv)</span>
                    <span className="text-[11px] text-slate-500 mt-0.5">AI automatically detects Meal Times, Dates, Meal Plans &amp; Sub-Meal-Plans</span>
                    <input
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        handleExcelFilesAdded(e.target.files, "AUTO")
                        e.target.value = ""
                      }}
                    />
                  </label>

                  {/* Meal-Time Wise Separate Dropzones */}
                  {selectedServiceIds.length > 0 && (
                    <div className="space-y-2">
                      <Label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Or Upload Meal-Time Specific Excel Files:
                      </Label>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                        {services
                          .filter((s) => selectedServiceIds.includes(s.id))
                          .map((svc) => (
                            <label
                              key={svc.id}
                              className="flex flex-col items-center justify-center border border-dashed border-slate-300 hover:border-indigo-400 hover:bg-slate-50 rounded-lg p-3 cursor-pointer text-center transition-all"
                            >
                              <Upload className="h-4 w-4 text-slate-500 mb-1" />
                              <span className="text-xs font-bold text-slate-800">{svc.name} Excel</span>
                              <span className="text-[10px] text-slate-400">Pins to {svc.name}</span>
                              <input
                                type="file"
                                accept=".xlsx,.xls,.csv"
                                multiple
                                className="hidden"
                                onChange={(e) => {
                                  handleExcelFilesAdded(e.target.files, svc.id)
                                  e.target.value = ""
                                }}
                              />
                            </label>
                          ))}
                      </div>
                    </div>
                  )}

                  {/* Loaded Sheets Queue */}
                  {loadedSheets.length > 0 && (
                    <div className="space-y-2 pt-2">
                      <div className="flex items-center justify-between">
                        <Label className="text-xs font-bold text-slate-700">
                          Loaded Sheets ({loadedSheets.length})
                        </Label>
                        <button
                          type="button"
                          onClick={() => setLoadedSheets([])}
                          className="text-[11px] text-rose-600 font-semibold hover:underline"
                        >
                          Clear All Sheets
                        </button>
                      </div>
                      <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                        {loadedSheets.map((sh) => (
                          <div key={sh.id} className="flex items-center justify-between gap-3 p-2.5 bg-white border rounded-lg shadow-2xs">
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-bold text-slate-800 truncate">{sh.fileName} &rsaquo; {sh.sheetName}</div>
                              <div className="text-[10px] text-slate-500">{sh.rowCount} rows &times; {sh.colCount} cols</div>
                            </div>
                            <Select
                              value={sh.hintServiceId}
                              onValueChange={(v) =>
                                setLoadedSheets((prev) => prev.map((x) => (x.id === sh.id ? { ...x, hintServiceId: v } : x)))
                              }
                            >
                              <SelectTrigger className="w-36 h-8 text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="AUTO">Auto-Detect AI</SelectItem>
                                {services.map((s) => (
                                  <SelectItem key={s.id} value={s.id}>
                                    {s.name}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-rose-500 hover:bg-rose-50"
                              onClick={() => setLoadedSheets((prev) => prev.filter((x) => x.id !== sh.id))}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Primary CTA */}
                <div className="pt-4 border-t flex items-center justify-end gap-3">
                  <Button
                    type="button"
                    size="lg"
                    disabled={isParsingAi || loadedSheets.length === 0 || !selectedBuildingId || selectedServiceIds.length === 0}
                    onClick={handleAnalyzeWithAI}
                    className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold gap-2 shadow-sm"
                  >
                    {isParsingAi ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
                    {isParsingAi ? "AI Agent Parsing & Mapping SMP..." : "Analyze Excel & Open Preview Modal"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ════════════════════════════════════════════════════════════════════════
            TAB 2: REVERSE ENGINEERING (COMPANY MENUS -> COMBINED MENU)
           ════════════════════════════════════════════════════════════════════════ */}
        <TabsContent value="reverse" className="space-y-6 m-0">
          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="border-b bg-emerald-50/40 pb-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <GitMerge className="h-5 w-5 text-emerald-600" />
                    Reverse Engineer Master Combined Menu from Company Menus
                  </CardTitle>
                  <CardDescription className="text-xs mt-1">
                    After uploading your Company-Wise Menus, aggregate all selected buildings across a date range to automatically synthesize and link the Master Combined Menu.
                  </CardDescription>
                </div>
                <Button variant="outline" size="sm" onClick={loadCompanyMenusForReverse} disabled={loadingCompanyMenus} className="gap-1.5">
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingCompanyMenus ? "animate-spin" : ""}`} />
                  Refresh Company Menus
                </Button>
              </div>
            </CardHeader>
            <CardContent className="pt-5 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-700">Combined Start Date</Label>
                  <Input type="date" value={revStartDate} onChange={(e) => setRevStartDate(e.target.value)} className="h-10" />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-700">Combined End Date</Label>
                  <Input type="date" value={revEndDate} onChange={(e) => setRevEndDate(e.target.value)} className="h-10" />
                </div>
                <Button
                  size="lg"
                  onClick={handleRunReverseEngineering}
                  disabled={selectedReverseMenuIds.length === 0}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold gap-2 h-10"
                >
                  <Layers className="h-4 w-4" />
                  Reverse Engineer ({selectedReverseMenuIds.length} Menus) &amp; Preview
                </Button>
              </div>

              {/* Candidate Company Menus List */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-600">
                    Company Menus Covering Selected Range ({candidateMenusForReverse.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedReverseMenuIds(
                        selectedReverseMenuIds.length === candidateMenusForReverse.length
                          ? []
                          : candidateMenusForReverse.map((m) => m.id)
                      )
                    }
                    className="text-xs font-semibold text-indigo-600 hover:underline"
                  >
                    {selectedReverseMenuIds.length === candidateMenusForReverse.length ? "Deselect All" : "Select All"}
                  </button>
                </div>

                {loadingCompanyMenus ? (
                  <div className="py-12 flex justify-center">
                    <Loader2 className="h-6 w-6 animate-spin text-emerald-600" />
                  </div>
                ) : candidateMenusForReverse.length === 0 ? (
                  <div className="p-8 text-center border rounded-xl bg-slate-50 text-sm text-slate-500">
                    No active Company Menus found overlapping {revStartDate} to {revEndDate}. Adjust dates or upload Company Menus in Tab 1.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[420px] overflow-y-auto p-1">
                    {candidateMenusForReverse.map((cm) => {
                      const checked = selectedReverseMenuIds.includes(cm.id)
                      const dateCount = Object.keys(cm.menuData || {}).filter((d) => d >= revStartDate && d <= revEndDate).length
                      return (
                        <div
                          key={cm.id}
                          onClick={() =>
                            setSelectedReverseMenuIds((prev) =>
                              prev.includes(cm.id) ? prev.filter((x) => x !== cm.id) : [...prev, cm.id]
                            )
                          }
                          className={`p-3 rounded-xl border cursor-pointer transition-all flex items-start gap-3 ${
                            checked ? "bg-emerald-50/50 border-emerald-500 shadow-2xs" : "bg-white border-slate-200 hover:border-slate-300"
                          }`}
                        >
                          <Checkbox checked={checked} onCheckedChange={() => {}} className="mt-0.5" />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-black text-slate-900 truncate">{cm.companyName}</div>
                            <div className="text-xs font-semibold text-indigo-700 truncate">{cm.buildingName}</div>
                            <div className="text-[10px] text-slate-500 mt-1 flex items-center gap-2">
                              <span>{cm.startDate} &rarr; {cm.endDate}</span>
                              <Badge variant="outline" className="text-[9px] px-1.5 py-0">{dateCount}d</Badge>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* ════════════════════════════════════════════════════════════════════════
          MODAL 1: COMPANY-WISE MENU PREVIEW MODAL (MIRRORS MenuViewModal 1:1)
         ════════════════════════════════════════════════════════════════════════ */}
      {previewOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg w-full h-full flex flex-col overflow-hidden shadow-2xl">
            {/* Header matching MenuViewModal */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b bg-white shrink-0 z-10 shadow-sm">
              <div>
                <h2 className="text-xl font-bold flex items-center gap-2 text-slate-900">
                  Company Menu View (AI Excel Preview)
                  <Badge className="bg-indigo-100 text-indigo-700 border-indigo-200 text-xs">
                    {previewDates.length} Dates
                  </Badge>
                  {previewMeta?.matchedCount !== undefined && (
                    <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200 text-xs">
                      {previewMeta.matchedCount} Matched
                    </Badge>
                  )}
                  {parsedItems.filter((p) => p.isNewItem && !p.matchedMenuItemId).length > 0 && (
                    <Badge className="bg-amber-100 text-amber-800 border-amber-200 text-xs">
                      +{Array.from(new Set(parsedItems.filter((p) => p.isNewItem && !p.matchedMenuItemId).map((p) => p.matchedMenuItemName))).length} New Items
                    </Badge>
                  )}
                </h2>
                <p className="text-sm text-gray-500">
                  Period: {previewDates[0]} &ndash; {previewDates[previewDates.length - 1]}
                </p>
              </div>

              <div className="flex flex-wrap gap-2 items-center">
                <div className="relative w-56">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
                  <Input
                    placeholder="Search meals or items..."
                    className="pl-8 h-9 text-sm"
                    value={previewSearch}
                    onChange={(e) => setPreviewSearch(e.target.value)}
                  />
                </div>

                {existingMatchingMenu && (
                  <Select value={mergeExistingMode} onValueChange={(v) => setMergeExistingMode(v as "merge" | "new")}>
                    <SelectTrigger className="w-52 h-9 text-xs font-semibold bg-amber-50 border-amber-300 text-amber-900">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="merge">Merge into Existing Menu</SelectItem>
                      <SelectItem value="new">Create Separate New Menu</SelectItem>
                    </SelectContent>
                  </Select>
                )}

                <Button
                  size="sm"
                  disabled={isFinalUploading || parsedItems.length === 0}
                  onClick={handleFinalUploadCompanyMenu}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold h-9 gap-1.5"
                >
                  {isFinalUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  {isFinalUploading ? "Uploading Final..." : "Final Upload to Company Menus"}
                </Button>

                <button onClick={() => setPreviewOpen(false)} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
                  <X className="h-5 w-5 text-gray-500" />
                </button>
              </div>
            </div>

            {/* Body matching MenuViewModal */}
            <div className="flex-1 overflow-auto bg-gray-50 pb-10">
              <div className="max-w-[98%] mx-auto py-6">
                {/* Company + Building Banner */}
                <div className="mb-6 p-4 bg-white rounded-lg border shadow-sm flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-6">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-gray-400 font-bold mb-1">Company</p>
                      <p className="font-bold text-gray-800">{companies.find((c) => c.id === selectedCompanyId)?.name}</p>
                    </div>
                    <div className="h-8 w-px bg-gray-200" />
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-gray-400 font-bold mb-1">Building</p>
                      <p className="font-semibold text-gray-700">{buildings.find((b) => b.id === selectedBuildingId)?.name}</p>
                    </div>
                    <div className="h-8 w-px bg-gray-200" />
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-gray-400 font-bold mb-1">AI Tip</p>
                      <p className="text-xs text-slate-600">Click any dish pill below to re-map its Sub-Meal-Plan or link to an existing Menu Item.</p>
                    </div>
                  </div>
                </div>

                {previewServiceGroups.map(({ service, mealPlanGroups }) => (
                  <div key={service.id} className="mb-10">
                    <div className="flex items-center gap-3 mb-4">
                      <h2 className="text-lg font-black bg-slate-800 text-white px-4 py-2 rounded-lg shadow-sm tracking-tight uppercase">
                        {service.name}
                      </h2>
                      <div className="h-px bg-gray-300 flex-1" />
                    </div>

                    <div className="overflow-x-auto rounded-xl border border-gray-400 bg-white shadow-md">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr className="bg-slate-50">
                            <th className="border-b border-r border-l border-gray-400 p-4 sticky left-0 z-20 bg-slate-50 min-w-[180px] text-left text-xs font-black uppercase text-slate-500">
                              Meal Plan
                            </th>
                            <th
                              className="border-b border-r border-gray-400 p-4 sticky left-0 z-20 bg-slate-50 min-w-[180px] text-left text-xs font-black uppercase text-slate-500"
                              style={{ left: "180px" }}
                            >
                              Sub-Category
                            </th>
                            {previewDates.map((dt) => {
                              const hdr = formatDateHeader(dt)
                              return (
                                <th key={dt} className="border-b border-r border-gray-400 p-4 min-w-[220px] text-left">
                                  <div className="font-bold text-slate-800">{hdr.short}</div>
                                  <div className="text-[10px] font-bold text-indigo-600 uppercase tracking-tighter">
                                    {hdr.day}
                                  </div>
                                </th>
                              )
                            })}
                          </tr>
                        </thead>
                        <tbody>
                          {mealPlanGroups.map(({ mealPlan, subMealPlans: smps }) =>
                            smps.map((smp, idx) => (
                              <tr key={`${mealPlan.id}-${smp.id}`} className="transition-colors hover:bg-slate-50/40">
                                <td className="border-b border-r border-l border-gray-400 p-4 sticky left-0 z-10 bg-white">
                                  {idx === 0 && <div className="font-black text-indigo-700 text-sm">{mealPlan.name}</div>}
                                </td>
                                <td
                                  className="border-b border-r border-gray-400 p-4 sticky left-0 z-10 bg-white text-sm font-medium text-slate-600"
                                  style={{ left: "180px" }}
                                >
                                  {smp.name}
                                </td>
                                {previewDates.map((dt) => {
                                  const cellEntries = parsedItems.filter(
                                    (e) =>
                                      e.date === dt &&
                                      e.serviceId === service.id &&
                                      e.mealPlanId === mealPlan.id &&
                                      e.subMealPlanId === smp.id
                                  )
                                  return (
                                    <td key={dt} className="border-b border-r border-gray-400 p-3 align-top">
                                      <div className="flex flex-col gap-2">
                                        {cellEntries.length > 0 ? (
                                          cellEntries.map((entry) => (
                                            <div
                                              key={entry.tempId}
                                              onClick={() => {
                                                setEditingEntry(entry)
                                                setItemSearchInEdit("")
                                              }}
                                              title={`AI Reason: ${entry.reasoning} (${entry.sourceSheet}) — Click to edit`}
                                              className={`p-2 rounded border text-sm font-semibold cursor-pointer transition-all hover:shadow-sm ${
                                                entry.isNewItem && !entry.matchedMenuItemId
                                                  ? "bg-amber-50 border-amber-300 text-amber-900"
                                                  : "bg-indigo-50/50 border-indigo-100 text-slate-700"
                                              }`}
                                            >
                                              <div className="flex items-center justify-between gap-1">
                                                <span>{entry.matchedMenuItemName}</span>
                                                {entry.isNewItem && !entry.matchedMenuItemId && (
                                                  <Badge className="bg-amber-200 text-amber-900 text-[9px] px-1 py-0 shrink-0">
                                                    New
                                                  </Badge>
                                                )}
                                              </div>
                                              <div className="text-[10px] font-normal text-slate-400 mt-0.5 truncate">
                                                {entry.subServiceName} &bull; {entry.reasoning}
                                              </div>
                                            </div>
                                          ))
                                        ) : (
                                          <div className="text-xs text-slate-300 italic py-2">No items set</div>
                                        )}
                                      </div>
                                    </td>
                                  )
                                })}
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quick Edit Dish Entry Dialog inside Preview */}
      <Dialog open={!!editingEntry} onOpenChange={(o) => !o && setEditingEntry(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">Adjust AI Mapping for Dish</DialogTitle>
          </DialogHeader>
          {editingEntry && (
            <div className="space-y-4 py-2">
              <div className="p-3 bg-slate-50 rounded-lg border text-xs">
                <div><strong>Excel Dish Text:</strong> {editingEntry.rawDishName}</div>
                <div className="text-slate-500 mt-1"><strong>Date:</strong> {editingEntry.date} &bull; <strong>Source:</strong> {editingEntry.sourceSheet}</div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-bold">Sub-Meal-Plan Assignment</Label>
                <Select
                  value={editingEntry.subMealPlanId}
                  onValueChange={(newSmpId) => {
                    const smpObj = subMealPlans.find((s) => s.id === newSmpId)
                    const mpObj = mealPlans.find((m) => m.id === smpObj?.mealPlanId)
                    if (!smpObj) return
                    setEditingEntry({
                      ...editingEntry,
                      subMealPlanId: smpObj.id,
                      subMealPlanName: smpObj.name,
                      mealPlanId: smpObj.mealPlanId,
                      mealPlanName: mpObj?.name || editingEntry.mealPlanName,
                    })
                  }}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {subMealPlans.map((s) => {
                      const mp = mealPlans.find((m) => m.id === s.mealPlanId)
                      return (
                        <SelectItem key={s.id} value={s.id}>
                          {mp?.name} &rsaquo; {s.name}
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-bold">Map to Existing Menu Item (or keep as New)</Label>
                <Input
                  placeholder="Search menuItems catalog..."
                  value={itemSearchInEdit}
                  onChange={(e) => setItemSearchInEdit(e.target.value)}
                  className="h-8 text-xs mb-1.5"
                />
                <div className="max-h-40 overflow-y-auto border rounded-lg divide-y">
                  {menuItems
                    .filter((m) => !itemSearchInEdit.trim() || m.name.toLowerCase().includes(itemSearchInEdit.toLowerCase()))
                    .slice(0, 25)
                    .map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          setEditingEntry({
                            ...editingEntry,
                            matchedMenuItemId: m.id,
                            matchedMenuItemName: m.name,
                            isNewItem: false,
                            confidence: "exact",
                          })
                        }
                        className={`w-full text-left px-3 py-1.5 text-xs hover:bg-indigo-50 flex items-center justify-between ${
                          editingEntry.matchedMenuItemId === m.id ? "bg-indigo-50 font-bold text-indigo-800" : ""
                        }`}
                      >
                        <span>{m.name}</span>
                        {editingEntry.matchedMenuItemId === m.id && <CheckCircle2 className="h-3.5 w-3.5 text-indigo-600" />}
                      </button>
                    ))}
                </div>
              </div>
            </div>
          )}
          <DialogFooter className="flex justify-between sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-rose-600 hover:bg-rose-50"
              onClick={() => {
                if (editingEntry) {
                  setParsedItems((prev) => prev.filter((p) => p.tempId !== editingEntry.tempId))
                  setEditingEntry(null)
                }
              }}
            >
              Remove Dish
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setEditingEntry(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  if (editingEntry) {
                    setParsedItems((prev) => prev.map((p) => (p.tempId === editingEntry.tempId ? editingEntry : p)))
                    setEditingEntry(null)
                  }
                }}
              >
                Apply Change
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ════════════════════════════════════════════════════════════════════════
          MODAL 2: REVERSE-ENGINEERED COMBINED MENU PREVIEW MODAL
         ════════════════════════════════════════════════════════════════════════ */}
      {revPreviewOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg w-full h-full flex flex-col overflow-hidden shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b bg-white shrink-0 z-10 shadow-sm">
              <div>
                <h2 className="text-xl font-bold flex items-center gap-2 text-slate-900">
                  Combined Menu Master (Reverse Engineered Preview)
                  <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200 text-xs">
                    {selectedReverseMenuIds.length} Company Menus Merged
                  </Badge>
                </h2>
                <p className="text-sm text-gray-500">
                  Period: {revDates[0]} &ndash; {revDates[revDates.length - 1]}
                </p>
              </div>

              <div className="flex gap-2 items-center">
                <div className="relative w-64">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
                  <Input
                    placeholder="Search combined meals..."
                    className="pl-8 h-9 text-sm"
                    value={revSearch}
                    onChange={(e) => setRevSearch(e.target.value)}
                  />
                </div>
                <Button
                  size="sm"
                  disabled={isPublishingCombined}
                  onClick={handlePublishReverseCombinedMenu}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold h-9 gap-1.5"
                >
                  {isPublishingCombined ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitMerge className="h-4 w-4" />}
                  {isPublishingCombined ? "Publishing Combined..." : "Publish Combined Menu & Link All"}
                </Button>
                <button onClick={() => setRevPreviewOpen(false)} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
                  <X className="h-5 w-5 text-gray-500" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-gray-50 pb-10">
              <div className="max-w-[98%] mx-auto py-6">
                {revServiceGroups.map(({ service, mealPlanGroups }) => (
                  <div key={service.id} className="mb-10">
                    <div className="flex items-center gap-3 mb-4">
                      <h2 className="text-lg font-black bg-slate-800 text-white px-4 py-2 rounded-lg shadow-sm tracking-tight uppercase">
                        {service.name}
                      </h2>
                      <div className="h-px bg-gray-300 flex-1" />
                    </div>

                    <div className="overflow-x-auto rounded-xl border border-gray-400 bg-white shadow-md">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr className="bg-slate-50">
                            <th className="border-b border-r border-l border-gray-400 p-4 sticky left-0 z-20 bg-slate-50 min-w-[180px] text-left text-xs font-black uppercase text-slate-500">
                              Meal Plan
                            </th>
                            <th
                              className="border-b border-r border-gray-400 p-4 sticky left-0 z-20 bg-slate-50 min-w-[180px] text-left text-xs font-black uppercase text-slate-500"
                              style={{ left: "180px" }}
                            >
                              Sub-Category
                            </th>
                            {revDates.map((dt) => {
                              const hdr = formatDateHeader(dt)
                              return (
                                <th key={dt} className="border-b border-r border-gray-400 p-4 min-w-[220px] text-left">
                                  <div className="font-bold text-slate-800">{hdr.short}</div>
                                  <div className="text-[10px] font-bold text-indigo-600 uppercase tracking-tighter">
                                    {hdr.day}
                                  </div>
                                </th>
                              )
                            })}
                          </tr>
                        </thead>
                        <tbody>
                          {mealPlanGroups.map(({ mealPlan, subMealPlans: smps }) =>
                            smps.map((smp, idx) => (
                              <tr key={`${mealPlan.id}-${smp.id}`}>
                                <td className="border-b border-r border-l border-gray-400 p-4 sticky left-0 z-10 bg-white">
                                  {idx === 0 && <div className="font-black text-indigo-700 text-sm">{mealPlan.name}</div>}
                                </td>
                                <td
                                  className="border-b border-r border-gray-400 p-4 sticky left-0 z-10 bg-white text-sm font-medium text-slate-600"
                                  style={{ left: "180px" }}
                                >
                                  {smp.name}
                                </td>
                                {revDates.map((dt) => {
                                  const svcObj = revCombinedMenuData[dt]?.[service.id] || {}
                                  const combinedIds = new Set<string>()
                                  Object.keys(svcObj).forEach((ssId) => {
                                    ;(svcObj[ssId]?.[mealPlan.id]?.[smp.id]?.menuItemIds || []).forEach((id: string) =>
                                      combinedIds.add(id)
                                    )
                                  })
                                  const idsArr = Array.from(combinedIds)

                                  return (
                                    <td key={dt} className="border-b border-r border-gray-400 p-3 align-top">
                                      <div className="flex flex-col gap-2">
                                        {idsArr.length > 0 ? (
                                          idsArr.map((id) => {
                                            const bCount = revItemBuildingCounts[`${dt}|${service.id}|${mealPlan.id}|${smp.id}|${id}`] || 1
                                            return (
                                              <div
                                                key={id}
                                                className="p-2 rounded bg-indigo-50/50 border border-indigo-100 text-sm font-semibold text-slate-700 flex items-center justify-between gap-2"
                                              >
                                                <span>{getMenuItemName(id)}</span>
                                                <Badge variant="outline" className="text-[9px] bg-white text-emerald-700 border-emerald-200 shrink-0">
                                                  {bCount} bld{bCount > 1 ? "s" : ""}
                                                </Badge>
                                              </div>
                                            )
                                          })
                                        ) : (
                                          <div className="text-xs text-slate-300 italic py-2">No items set</div>
                                        )}
                                      </div>
                                    </td>
                                  )
                                })}
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
