"use client"

import React, { createContext, useContext, useMemo, useState } from "react"
import { Loader2, ShieldAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "@/hooks/use-toast"
import { getEffectiveIngredientPrice, type Ingredient, type Supplier } from "@/lib/firestore"
import {
  stockService,
  type StockBuildingRef,
  type StockCompanyRef,
  type StockServiceRef,
  type StockSubServiceRef,
} from "@/lib/firestore/stockService"
import {
  convertStockUnitQty,
  getCanonicalIngredientUnit,
  roundAmt,
  STOCK_ISSUE_CATEGORIES,
  type StockDepartmentType,
  type StockIssueCategory,
  type StockIssueDepartment,
  type StockIssueEntry,
  type StockPurchaseEntry,
} from "@/lib/stock-management"
import { isStockChangePending, type StockEntryKind } from "@/lib/stock-change-client"
import { reportStockWriteError } from "@/components/admin/stock-reason-prompt"

export const DEPT_TYPE_LABELS: Record<StockDepartmentType, string> = {
  kitchen_section: "Kitchen Section",
  client_company: "Client Company",
  internal_dept: "Internal Dept",
  staff_vip: "Staff / VIP",
  utility: "Packing & Utility",
}

export const ENTRY_UNITS = ["Kg", "Gm", "Ltr", "Ml", "Pcs", "Tray", "Tin", "Dozen", "Packet", "Bottle", "Box"]

// ─── Reference data shared by every stock entry form on the page ───────────────

export interface StockEntryRefs {
  ingredientsById: Map<string, Ingredient>
  services: StockServiceRef[]
  subServices: StockSubServiceRef[]
  departments: StockIssueDepartment[]
  companies: StockCompanyRef[]
  buildings: StockBuildingRef[]
  suppliers: Supplier[]
  /** Supplier names already used on purchases, for suggestions. */
  knownSuppliers: string[]
  isApprover: boolean
  userLabel: string
}

const RefsContext = createContext<StockEntryRefs | null>(null)

export function StockEntryRefsProvider({ value, children }: { value: StockEntryRefs; children: React.ReactNode }) {
  return <RefsContext.Provider value={value}>{children}</RefsContext.Provider>
}

export function useStockEntryRefs(): StockEntryRefs {
  const refs = useContext(RefsContext)
  if (!refs) throw new Error("StockEntryRefsProvider is missing")
  return refs
}

// ─── Where an issue goes: the same collections as the Record Issue form ─────────

/** Kitchen meal → services; Department / Personal → stock departments; Sister concern / company → companies. */
export type IssueDestination = "meal" | "department" | "personal" | "client"

export const DESTINATION_LABELS: Record<IssueDestination, string> = {
  meal: "Kitchen meal",
  department: "Department",
  personal: "Personal / staff",
  client: "Sister concern / company",
}

const DESTINATION_STYLE: Record<IssueDestination, string> = {
  meal: "bg-amber-600 text-white border-amber-600",
  department: "bg-sky-600 text-white border-sky-600",
  personal: "bg-fuchsia-600 text-white border-fuchsia-600",
  client: "bg-violet-600 text-white border-violet-600",
}

export function destinationOf(iss: Partial<StockIssueEntry>, departments: StockIssueDepartment[]): IssueDestination {
  if (iss.targetType === "meal_service" || (iss.serviceId && !iss.targetType)) return "meal"
  if (iss.targetType === "client_site" || (iss.companyId && !iss.targetType)) return "client"
  const dept = departments.find((d) => d.id === iss.departmentId || d.name === iss.departmentName)
  if (iss.issueCategory === "Staff / Internal" || dept?.type === "staff_vip") return "personal"
  return "department"
}

// ─── What the form is doing ──────────────────────────────────────────────────────

export type StockFormTarget =
  | { mode: "edit" | "delete"; kind: StockEntryKind; entry: Record<string, any> }
  | { mode: "add"; kind: "purchase" | "issue"; ingredientId: string; date: string; destination?: IssueDestination }

function istToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date()
  )
}

function dayBefore(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

const inr = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const qtyFmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 })

const KIND_LABEL: Record<StockEntryKind, string> = {
  opening: "opening stock",
  purchase: "purchase",
  consumption: "consumption",
  issue: "issue",
}

interface Props {
  target: StockFormTarget
  onCancel: () => void
  /** Called after the entry was saved, deleted or sent for approval. */
  onDone: () => Promise<void> | void
}

/**
 * The one form for changing stock entries: add or edit a purchase (date, quantity in any unit,
 * rate, supplier, bill), add or edit an issue (date, quantity, rate, and where it went: kitchen
 * meal, department, personal/staff or sister concern/company, with category and slip), edit an
 * opening count, or delete any of them. Uses the same collections and rules as the Record
 * Purchase and Record Issue forms. Asks why when the entry is dated before today, and says when
 * the change goes to an approver.
 */
export function StockEntryForm({ target, onCancel, onDone }: Props) {
  const refs = useStockEntryRefs()
  const entry = target.mode === "add" ? null : target.entry
  const kind = target.kind
  const ingredientId = target.mode === "add" ? target.ingredientId : String(entry?.ingredientId || "")
  const ing = refs.ingredientsById.get(ingredientId) || null
  const canonicalUnit = ing ? getCanonicalIngredientUnit(ing) : String(entry?.unit || "Kg")
  const ingredientName = ing?.name || String(entry?.ingredientName || "")

  const originalDate = entry ? String(kind === "opening" ? entry.effectiveDate : entry.date) : ""
  const originalQty = entry ? Number(kind === "opening" ? entry.openingQty : entry.qty) || 0 : 0

  const [date, setDate] = useState(target.mode === "add" ? target.date : originalDate)
  const [qty, setQty] = useState(entry ? String(originalQty) : "")
  const [unit, setUnit] = useState(entry ? String(entry.unit || canonicalUnit) : canonicalUnit)
  const [rate, setRate] = useState(() => {
    if (entry) return String(Number(entry.rate) || 0)
    return ing ? String(getEffectiveIngredientPrice(ing, target.mode === "add" ? target.date : "").price || 0) : "0"
  })
  const [changeReason, setChangeReason] = useState("")
  const [saving, setSaving] = useState(false)

  // Purchase fields
  const [supplierName, setSupplierName] = useState(String(entry?.supplierName || ""))
  const [invoiceNo, setInvoiceNo] = useState(String(entry?.invoiceNo || ""))
  const [notes, setNotes] = useState(String(entry?.notes || ""))

  // Issue fields
  const activeDepartments = useMemo(() => refs.departments.filter((d) => d.isActive), [refs.departments])
  const initialDestination: IssueDestination =
    target.mode === "add" ? target.destination || "meal" : destinationOf(entry as StockIssueEntry, refs.departments)
  const [destination, setDestination] = useState<IssueDestination>(initialDestination)
  const [serviceId, setServiceId] = useState(String(entry?.serviceId || refs.services[0]?.id || ""))
  const [subServiceId, setSubServiceId] = useState(String(entry?.subServiceId || "NONE"))
  const [companyId, setCompanyId] = useState(() => {
    if (entry?.companyId) return String(entry.companyId)
    const byName = refs.companies.find((c) => c.name === entry?.companyName)
    return byName?.id || refs.companies[0]?.id || ""
  })
  const [buildingId, setBuildingId] = useState(String(entry?.buildingId || "ALL"))
  const [departmentId, setDepartmentId] = useState(() => {
    if (entry?.departmentId) return String(entry.departmentId)
    const byName = refs.departments.find((d) => d.name === entry?.departmentName)
    return byName?.id || ""
  })
  const [category, setCategory] = useState<StockIssueCategory>((entry?.issueCategory as StockIssueCategory) || "Ad-hoc Kitchen")
  const [slipNo, setSlipNo] = useState(String(entry?.slipNo || ""))
  const [issueNote, setIssueNote] = useState(String(entry?.reason || ""))

  const departmentChoices = useMemo(() => {
    const list =
      destination === "personal"
        ? activeDepartments.filter((d) => d.type === "staff_vip")
        : activeDepartments.filter((d) => d.type !== "staff_vip" && d.type !== "client_company")
    const current = refs.departments.find((d) => d.id === departmentId)
    return current && !list.some((d) => d.id === current.id) ? [current, ...list] : list
  }, [activeDepartments, destination, departmentId, refs.departments])

  const subServices = refs.subServices.filter((s) => s.serviceId === serviceId)
  const buildings = refs.buildings.filter((b) => b.companyId === companyId)

  const pickDestination = (d: IssueDestination) => {
    setDestination(d)
    if (d === "personal") {
      const first = activeDepartments.find((x) => x.type === "staff_vip")
      setDepartmentId(first?.id || "")
      setCategory("Staff / Internal")
    } else if (d === "department") {
      const first = activeDepartments.find((x) => x.type !== "staff_vip" && x.type !== "client_company")
      setDepartmentId(first?.id || "")
      setCategory(first?.defaultIssueCategory || "Ad-hoc Kitchen")
    } else if (d === "client") {
      setCategory("Transfer Out")
    } else {
      setCategory("Ad-hoc Kitchen")
    }
  }

  // Quantity in the item's own unit (stock is always kept in that unit)
  const rawQty = Number(qty)
  const conv = useMemo(() => {
    if (!Number.isFinite(rawQty) || rawQty < 0) return { qty: NaN, factor: 1, conversionNote: undefined as string | undefined }
    if (unit === canonicalUnit || rawQty === 0) return { qty: rawQty, factor: 1, conversionNote: undefined }
    return convertStockUnitQty(rawQty, unit, canonicalUnit, ing)
  }, [rawQty, unit, canonicalUnit, ing])
  const rateNum = Number(rate)
  const amount = Number.isFinite(conv.qty * rateNum) ? roundAmt(conv.qty * rateNum) : 0

  const today = istToday()
  const cutoff = dayBefore(today)
  const datesTouched = [originalDate, date].filter(Boolean)
  const isEdit = target.mode !== "add"
  const reasonRequired = isEdit
    ? datesTouched.some((d) => d < today) && !refs.isApprover
    : !refs.isApprover && date < cutoff
  const needsApproval = !refs.isApprover && datesTouched.some((d) => d < cutoff)

  const buildIssueDestination = (): Partial<StockIssueEntry> | null => {
    const blank = {
      serviceId: "",
      serviceName: "",
      subServiceId: "",
      subServiceName: "",
      departmentId: "",
      departmentName: "",
      companyId: "",
      companyName: "",
      buildingId: "",
      buildingName: "",
    }
    if (destination === "meal") {
      const svc = refs.services.find((s) => s.id === serviceId)
      if (!svc) return null
      const sub = subServiceId !== "NONE" ? subServices.find((s) => s.id === subServiceId) || null : null
      return {
        ...blank,
        targetType: "meal_service",
        issueCategory: "Ad-hoc Kitchen",
        issuedTo: sub ? `${svc.name} · ${sub.name}` : svc.name,
        serviceId: svc.id,
        serviceName: svc.name,
        subServiceId: sub?.id || "",
        subServiceName: sub?.name || "",
      }
    }
    if (destination === "client") {
      const company = refs.companies.find((c) => c.id === companyId)
      if (!company) return null
      const building = buildingId !== "ALL" ? buildings.find((b) => b.id === buildingId) || null : null
      return {
        ...blank,
        targetType: "client_site",
        issueCategory: category === "Ad-hoc Kitchen" ? "Transfer Out" : category,
        issuedTo: building ? `${company.name} · ${building.name}` : company.name,
        companyId: company.id,
        companyName: company.name,
        buildingId: building?.id || "",
        buildingName: building?.name || "",
      }
    }
    const dept = refs.departments.find((d) => d.id === departmentId)
    if (!dept) return null
    return {
      ...blank,
      targetType: "vendor_department",
      issueCategory: destination === "personal" ? "Staff / Internal" : category,
      issuedTo: dept.name,
      departmentId: dept.id,
      departmentName: dept.name,
    }
  }

  const save = async () => {
    if (reasonRequired && !changeReason.trim()) {
      toast({
        title: "Reason needed",
        description: isEdit ? "Say why this entry is being changed." : "Say why an entry this old is being added.",
        variant: "destructive",
      })
      return
    }
    const opts = { reason: changeReason.trim() || undefined }
    const by = refs.userLabel || "stock-manager"

    if (target.mode === "delete") {
      setSaving(true)
      try {
        if (kind === "opening") await stockService.deleteOpeningSnapshot(entry!.id, opts)
        else if (kind === "purchase") await stockService.deletePurchase(entry!.id, opts)
        else if (kind === "consumption") await stockService.deleteConsumption(entry!.id, opts)
        else await stockService.deleteIssue(entry!.id, opts)
        toast({ title: "Entry deleted", description: "Recorded in the item's change history." })
        await onDone()
      } catch (err) {
        reportStockWriteError(err, "Delete failed")
        if (isStockChangePending(err)) await onDone()
      } finally {
        setSaving(false)
      }
      return
    }

    if (!date) {
      toast({ title: "Pick a date", variant: "destructive" })
      return
    }
    if (!Number.isFinite(conv.qty) || conv.qty <= 0 || !Number.isFinite(rateNum) || rateNum < 0) {
      toast({ title: "Check the numbers", description: "Quantity must be more than zero and rate zero or more.", variant: "destructive" })
      return
    }
    const qtyFields = {
      qty: conv.qty,
      unit: canonicalUnit,
      inputQty: rawQty,
      inputUnit: unit,
      rate: rateNum,
      amount,
    }

    setSaving(true)
    try {
      if (kind === "opening") {
        await stockService.updateOpeningSnapshot(
          entry!.id,
          { openingQty: conv.qty, unit: canonicalUnit, rate: rateNum, openingAmount: amount, notes: notes.trim() },
          opts
        )
      } else if (kind === "consumption") {
        await stockService.updateConsumption(entry!.id, { ...qtyFields, date }, opts)
      } else if (kind === "purchase") {
        const fields: Partial<StockPurchaseEntry> = {
          ...qtyFields,
          date,
          supplierName: supplierName.trim(),
          invoiceNo: invoiceNo.trim(),
          notes: notes.trim() || conv.conversionNote || "",
        }
        if (target.mode === "add") {
          await stockService.addPurchase(
            {
              ...(fields as StockPurchaseEntry),
              ingredientId,
              ingredientName,
              supplierId: ing?.supplier1Id || "",
              source: "manual",
              createdBy: by,
            },
            opts
          )
        } else {
          await stockService.updatePurchase(entry!.id, fields, opts)
        }
      } else {
        const where = buildIssueDestination()
        if (!where) {
          toast({ title: `Choose the ${DESTINATION_LABELS[destination].toLowerCase()}`, variant: "destructive" })
          setSaving(false)
          return
        }
        const fields: Partial<StockIssueEntry> = {
          ...qtyFields,
          ...where,
          date,
          slipNo: slipNo.trim(),
          reason: issueNote.trim() || `${where.issuedTo} issue`,
        }
        if (target.mode === "add") {
          await stockService.addIssue(
            { ...(fields as StockIssueEntry), ingredientId, ingredientName, createdBy: by },
            opts
          )
        } else {
          await stockService.updateIssue(entry!.id, fields, opts)
        }
      }
      toast({
        title: target.mode === "add" ? `${KIND_LABEL[kind][0].toUpperCase()}${KIND_LABEL[kind].slice(1)} added` : "Entry updated",
        description: `${ingredientName}: ${qtyFmt.format(conv.qty)} ${canonicalUnit}. Recorded in the change history.`,
      })
      await onDone()
    } catch (err) {
      reportStockWriteError(err, target.mode === "add" ? "Could not add the entry" : "Update failed")
      if (isStockChangePending(err)) await onDone()
    } finally {
      setSaving(false)
    }
  }

  const title =
    target.mode === "add"
      ? `New ${kind === "issue" ? "issue" : "purchase"} · ${ingredientName}`
      : `${target.mode === "delete" ? "Delete" : "Edit"} ${KIND_LABEL[kind]} · ${ingredientName} · ${originalDate}`

  const frame =
    target.mode === "delete"
      ? "border-rose-300 bg-rose-50/50"
      : target.mode === "add"
      ? "border-emerald-300 bg-emerald-50/40"
      : "border-indigo-300 bg-indigo-50/40"

  return (
    <div
      className={`rounded-lg border-2 ${frame} p-4 space-y-4`}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel()
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-900">{title}</div>
        {needsApproval && (
          <div className="inline-flex items-center gap-1.5 rounded-md bg-amber-100 px-2 py-1 text-xs text-amber-900">
            <ShieldAlert className="h-3.5 w-3.5" />
            Older than yesterday: goes to an approver and applies after approval
          </div>
        )}
      </div>

      {target.mode === "delete" ? (
        <div className="text-sm text-slate-700">
          {qtyFmt.format(originalQty)} {entry?.unit} at ₹{inr.format(Number(entry?.rate) || 0)}
          {kind === "issue" && entry?.issuedTo ? ` issued to ${entry.issuedTo}` : ""}
          {kind === "purchase" && entry?.supplierName ? ` from ${entry.supplierName}` : ""} will be removed from the stock.
        </div>
      ) : (
        <>
          {/* Quantity and value */}
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <div>
              <Label className="text-[11px] text-slate-600">{kind === "opening" ? "Count date" : "Date"}</Label>
              <Input
                type="date"
                className="mt-1 h-9 text-xs bg-white"
                value={date}
                disabled={kind === "opening"}
                max={today}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-[11px] text-slate-600">Quantity</Label>
              <Input
                type="number"
                min="0"
                step="any"
                autoFocus
                className="mt-1 h-9 text-xs text-right tabular-nums bg-white"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-[11px] text-slate-600">Unit</Label>
              <Select value={unit} onValueChange={setUnit}>
                <SelectTrigger className="mt-1 h-9 text-xs bg-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[...new Set([canonicalUnit, ...ENTRY_UNITS])].map((u) => (
                    <SelectItem key={u} value={u}>
                      {u}
                      {u === canonicalUnit ? " (stock unit)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-[11px] text-slate-600">Rate (₹ per {canonicalUnit})</Label>
              <Input
                type="number"
                min="0"
                step="any"
                className="mt-1 h-9 text-xs text-right tabular-nums bg-white"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
              />
            </div>
            <div className="md:col-span-2">
              <Label className="text-[11px] text-slate-600">Stock effect</Label>
              <div className="mt-1 h-9 flex items-center rounded-md border bg-white px-3 text-xs tabular-nums">
                <span className={kind === "issue" ? "text-rose-700 font-semibold" : "text-emerald-700 font-semibold"}>
                  {kind === "issue" ? "−" : kind === "opening" ? "" : "+"}
                  {Number.isFinite(conv.qty) ? qtyFmt.format(conv.qty) : "—"} {canonicalUnit}
                </span>
                <span className="mx-2 text-slate-300">|</span>₹{inr.format(amount)}
                {isEdit && Number.isFinite(conv.qty) && conv.qty !== originalQty && (
                  <span className="ml-2 text-slate-500">
                    (was {qtyFmt.format(originalQty)})
                  </span>
                )}
              </div>
              {conv.conversionNote && <div className="text-[10px] text-slate-500 mt-0.5">{conv.conversionNote}</div>}
            </div>
          </div>

          {kind === "purchase" && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <Label className="text-[11px] text-slate-600">Supplier</Label>
                <Input
                  className="mt-1 h-9 text-xs bg-white"
                  list="stock-supplier-names"
                  value={supplierName}
                  placeholder="e.g. Amul Dairy"
                  onChange={(e) => setSupplierName(e.target.value)}
                />
                <datalist id="stock-supplier-names">
                  {refs.knownSuppliers.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </div>
              <div>
                <Label className="text-[11px] text-slate-600">Bill / invoice no.</Label>
                <Input className="mt-1 h-9 text-xs bg-white" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
              </div>
              <div>
                <Label className="text-[11px] text-slate-600">Note</Label>
                <Input className="mt-1 h-9 text-xs bg-white" value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
            </div>
          )}

          {kind === "opening" && (
            <div className="max-w-md">
              <Label className="text-[11px] text-slate-600">Note</Label>
              <Input className="mt-1 h-9 text-xs bg-white" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          )}

          {kind === "issue" && (
            <div className="space-y-3 rounded-md border bg-white p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Label className="text-xs font-semibold text-slate-800 mr-1">Issued to</Label>
                {(Object.keys(DESTINATION_LABELS) as IssueDestination[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => pickDestination(d)}
                    className={`px-3 py-1.5 text-xs rounded-md border font-medium transition ${
                      destination === d ? DESTINATION_STYLE[d] : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {DESTINATION_LABELS[d]}
                  </button>
                ))}
              </div>

              {destination === "meal" && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <Label className="text-[11px] text-slate-600">Meal (services)</Label>
                    <Select
                      value={serviceId}
                      onValueChange={(v) => {
                        setServiceId(v)
                        setSubServiceId("NONE")
                      }}
                    >
                      <SelectTrigger className="mt-1 h-9 text-xs">
                        <SelectValue placeholder="Breakfast, Lunch, Snacks, Dinner…" />
                      </SelectTrigger>
                      <SelectContent>
                        {refs.services.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-[11px] text-slate-600">Sub-service</Label>
                    <Select value={subServiceId} onValueChange={setSubServiceId}>
                      <SelectTrigger className="mt-1 h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="NONE">Whole meal (no sub-service)</SelectItem>
                        {subServices.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}

              {(destination === "department" || destination === "personal") && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <Label className="text-[11px] text-slate-600">
                        {destination === "personal" ? "Person (Staff / VIP departments)" : "Department"}
                      </Label>
                      <Select
                        value={departmentId}
                        onValueChange={(v) => {
                          setDepartmentId(v)
                          const d = refs.departments.find((x) => x.id === v)
                          if (d && destination === "department") setCategory(d.defaultIssueCategory)
                        }}
                      >
                        <SelectTrigger className="mt-1 h-9 text-xs">
                          <SelectValue placeholder={destination === "personal" ? "Choose the person" : "Choose the department"} />
                        </SelectTrigger>
                        <SelectContent>
                          {departmentChoices.map((d) => (
                            <SelectItem key={d.id} value={d.id}>
                              {d.name} · {DEPT_TYPE_LABELS[d.type] || d.type}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {destination === "department" && (
                      <div>
                        <Label className="text-[11px] text-slate-600">Category</Label>
                        <Select value={category} onValueChange={(v) => setCategory(v as StockIssueCategory)}>
                          <SelectTrigger className="mt-1 h-9 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {STOCK_ISSUE_CATEGORIES.filter((c) => c !== "Transfer Out" && c !== "Staff / Internal").map((c) => (
                              <SelectItem key={c} value={c}>
                                {c}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                  {departmentChoices.length === 0 && (
                    <div className="text-[11px] text-amber-800">
                      {destination === "personal"
                        ? "No Staff / VIP entries yet. Add one with + Add Dept to Collection (type Staff / VIP) on the Issues tab."
                        : "No departments yet. Add one with + Add Dept to Collection on the Issues tab."}
                    </div>
                  )}
                </div>
              )}

              {destination === "client" && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <Label className="text-[11px] text-slate-600">Sister concern / company</Label>
                    <Select
                      value={companyId}
                      onValueChange={(v) => {
                        setCompanyId(v)
                        setBuildingId("ALL")
                      }}
                    >
                      <SelectTrigger className="mt-1 h-9 text-xs">
                        <SelectValue placeholder="Food Sauda, SBI…" />
                      </SelectTrigger>
                      <SelectContent>
                        {refs.companies.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name} {c.code ? `(${c.code})` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-[11px] text-slate-600">Building / site</Label>
                    <Select value={buildingId} onValueChange={setBuildingId}>
                      <SelectTrigger className="mt-1 h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ALL">Whole company</SelectItem>
                        {buildings.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            {b.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-[11px] text-slate-600">Category</Label>
                    <Select value={category === "Ad-hoc Kitchen" ? "Transfer Out" : category} onValueChange={(v) => setCategory(v as StockIssueCategory)}>
                      <SelectTrigger className="mt-1 h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Transfer Out">Transfer Out</SelectItem>
                        <SelectItem value="Event / VIP">Event / VIP</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <Label className="text-[11px] text-slate-600">Slip no.</Label>
                  <Input className="mt-1 h-9 text-xs" value={slipNo} onChange={(e) => setSlipNo(e.target.value)} />
                </div>
                <div className="md:col-span-2">
                  <Label className="text-[11px] text-slate-600">Note on the issue</Label>
                  <Input className="mt-1 h-9 text-xs" value={issueNote} onChange={(e) => setIssueNote(e.target.value)} />
                </div>
              </div>
            </div>
          )}
        </>
      )}

      <div className="flex flex-wrap items-end gap-3 border-t pt-3">
        {(reasonRequired || isEdit || needsApproval) && (
          <div className="flex-1 min-w-[260px]">
            <Label className="text-[11px] text-slate-600">
              {target.mode === "add" ? "Why is this being added late?" : "Reason for this change"}{" "}
              {reasonRequired ? <span className="text-rose-600">(required)</span> : "(optional)"}
            </Label>
            <Input
              className="mt-1 h-9 text-xs bg-white"
              value={changeReason}
              maxLength={500}
              placeholder="e.g. slip shows 2 kg, 5 kg was entered"
              onChange={(e) => setChangeReason(e.target.value)}
            />
          </div>
        )}
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" className="h-9" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            size="sm"
            className="h-9 min-w-[120px]"
            variant={target.mode === "delete" ? "destructive" : "default"}
            disabled={saving}
            onClick={save}
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
            {needsApproval
              ? "Send for approval"
              : target.mode === "delete"
              ? "Delete entry"
              : target.mode === "add"
              ? "Add entry"
              : "Save changes"}
          </Button>
        </div>
      </div>
    </div>
  )
}
