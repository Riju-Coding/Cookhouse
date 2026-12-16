"use client"

import React, { useCallback, useEffect, useMemo, useState } from "react"
import { legacyIamFetch } from "@/lib/legacy-iam-client"
import { useSiteLocale } from "@/hooks/use-site-locale"
import { toast } from "@/hooks/use-toast"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Search, Sparkles, TrendingUp } from "lucide-react"

interface VarianceRow {
  ingredientId: string
  ingredientName: string
  unit: string
  theoreticalQty: number
  theoreticalAmount: number
  actualIssuedQty: number
  actualIssuedAmount: number
  varianceQty: number
  varianceAmount: number
  variancePct: number | null
  status: "matched" | "over_issued" | "under_issued" | "unissued" | "ad_hoc_only"
  usedInDishes: string[]
  rate: number
}

interface VarianceReport {
  fromDate: string
  toDate: string
  dispatchDocsCount: number
  totals: {
    theoreticalAmount: number
    actualIssuedAmount: number
    varianceAmount: number
    variancePct: number | null
    overIssuedCount: number
    underIssuedCount: number
    unissuedCount: number
    adHocCount: number
    matchedCount: number
  }
  rows: VarianceRow[]
}

interface DispatchVarianceTabProps {
  fromDate: string
  toDate: string
  companies: Array<{ id: string; name: string; regionPreset?: string; timeZone?: string; currency?: string }>
  onCommitted?: () => void
}

export function DispatchVarianceTab({
  fromDate,
  toDate,
  companies,
  onCommitted,
}: DispatchVarianceTabProps) {
  const [companyId, setCompanyId] = useState("ALL")
  const selectedCompany = useMemo(
    () => (companyId !== "ALL" ? companies.find((c) => c.id === companyId) : undefined),
    [companyId, companies]
  )
  const { formatMoney: fmtInr } = useSiteLocale(selectedCompany)
  const [statusFilter, setStatusFilter] = useState("ALL")
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [report, setReport] = useState<VarianceReport | null>(null)

  const loadVariance = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({ fromDate, toDate })
      if (companyId !== "ALL") qs.set("companyId", companyId)
      const data = await legacyIamFetch<VarianceReport>(
        `/api/v1/vendor/stock/dispatch-variance?${qs.toString()}`
      )
      setReport(data)
    } catch (err: any) {
      console.error("Failed to load dispatch variance:", err)
      toast({
        title: "Variance Load Failed",
        description: err?.message || "Could not compute dispatch variance",
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }, [fromDate, toDate, companyId])

  useEffect(() => {
    loadVariance()
  }, [loadVariance])

  const handleCommitConsumption = async () => {
    if (!report || report.rows.every((r) => r.theoreticalQty <= 0)) {
      toast({
        title: "No Theoretical Usage",
        description: "No saved dispatch recipes found in this date range to commit.",
        variant: "destructive",
      })
      return
    }
    setCommitting(true)
    try {
      const res = await legacyIamFetch<VarianceReport & { committedConsumptions?: { count: number } }>(
        "/api/v1/vendor/stock/dispatch-variance",
        {
          method: "POST",
          body: JSON.stringify({
            fromDate,
            toDate,
            ...(companyId !== "ALL" ? { companyId } : {}),
            commitConsumption: true,
          }),
        }
      )
      setReport(res)
      toast({
        title: "Dispatch Consumption Committed",
        description: `Synced ${res.committedConsumptions?.count || 0} recipe-calculated ingredient lines to Stock Consumption.`,
      })
      onCommitted?.()
    } catch (err: any) {
      toast({
        title: "Commit Failed",
        description: err?.message || "Failed to commit consumption",
        variant: "destructive",
      })
    } finally {
      setCommitting(false)
    }
  }

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (report?.rows || []).filter((r) => {
      if (statusFilter !== "ALL" && r.status !== statusFilter) return false
      if (!q) return true
      return (
        r.ingredientName.toLowerCase().includes(q) ||
        r.usedInDishes.some((d) => d.toLowerCase().includes(q))
      )
    })
  }, [report, statusFilter, search])

  const renderStatusBadge = (status: VarianceRow["status"]) => {
    switch (status) {
      case "over_issued":
        return <Badge className="bg-red-100 text-red-700 border-red-200 text-[10px]">Over-Issued</Badge>
      case "under_issued":
        return <Badge className="bg-amber-100 text-amber-800 border-amber-200 text-[10px]">Under-Issued</Badge>
      case "unissued":
        return <Badge className="bg-orange-100 text-orange-800 border-orange-200 text-[10px]">Unissued</Badge>
      case "ad_hoc_only":
        return <Badge className="bg-purple-100 text-purple-700 border-purple-200 text-[10px]">Ad-hoc Issue</Badge>
      default:
        return <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200 text-[10px]">Matched</Badge>
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <Card className="border-slate-200">
          <CardContent className="p-4">
            <div className="text-[11px] font-medium text-slate-500 uppercase">Theoretical Recipe Cost</div>
            <div className="text-xl font-bold text-slate-900 mt-1">
              {fmtInr(report?.totals.theoreticalAmount || 0)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              From {report?.dispatchDocsCount || 0} dispatch day(s)
            </div>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardContent className="p-4">
            <div className="text-[11px] font-medium text-slate-500 uppercase">Actual Store Issued</div>
            <div className="text-xl font-bold text-indigo-700 mt-1">
              {fmtInr(report?.totals.actualIssuedAmount || 0)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">From Store Issue Slips</div>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardContent className="p-4">
            <div className="text-[11px] font-medium text-slate-500 uppercase">Kitchen Cost Variance</div>
            <div
              className={`text-xl font-bold mt-1 ${
                (report?.totals.varianceAmount || 0) > 0 ? "text-red-600" : "text-emerald-600"
              }`}
            >
              {(report?.totals.varianceAmount || 0) > 0 ? "+" : ""}
              {fmtInr(report?.totals.varianceAmount || 0)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {report?.totals.variancePct != null ? `${report.totals.variancePct}% vs recipe BOM` : "No recipe baseline"}
            </div>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardContent className="p-4">
            <div className="text-[11px] font-medium text-slate-500 uppercase">Variance Breakdown</div>
            <div className="flex items-center gap-2 mt-1.5 text-xs">
              <span className="inline-flex items-center gap-1 text-red-700 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5" /> {report?.totals.overIssuedCount || 0} over
              </span>
              <span className="text-slate-300">|</span>
              <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                <CheckCircle2 className="h-3.5 w-3.5" /> {report?.totals.matchedCount || 0} matched
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              {report?.totals.unissuedCount || 0} unissued · {report?.totals.adHocCount || 0} ad-hoc
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3 border-b space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-emerald-600" />
                Dispatch vs Store Issue Variance ({fromDate} to {toDate})
              </CardTitle>
              <CardDescription className="text-xs">
                Compares Recipe-exploded Daily Dispatch requirements against actual Store Issue slips without altering Dispatch entries.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={loadVariance} disabled={loading} className="h-8 text-xs">
                {loading ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1" />}
                Recalculate
              </Button>
              <Button
                size="sm"
                onClick={handleCommitConsumption}
                disabled={committing || loading}
                className="h-8 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {committing ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 mr-1" />}
                Commit Dispatch Consumption
              </Button>
            </div>
          </div>

          <div className="flex flex-col md:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ingredient or dispatched dish..."
                className="pl-8 h-8 text-xs"
              />
            </div>
            <Select value={companyId} onValueChange={setCompanyId}>
              <SelectTrigger className="w-full md:w-[200px] h-8 text-xs">
                <SelectValue placeholder="All Companies" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Companies</SelectItem>
                {companies.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-full md:w-[170px] h-8 text-xs">
                <SelectValue placeholder="All Statuses" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Statuses</SelectItem>
                <SelectItem value="over_issued">Over-Issued Only</SelectItem>
                <SelectItem value="under_issued">Under-Issued Only</SelectItem>
                <SelectItem value="unissued">Unissued Only</SelectItem>
                <SelectItem value="ad_hoc_only">Ad-hoc Issues</SelectItem>
                <SelectItem value="matched">Matched (&lt;= 3%)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="bg-slate-50 text-[11px]">
                <TableHead>Ingredient</TableHead>
                <TableHead>Dispatched Dishes</TableHead>
                <TableHead className="text-right">Expected Qty</TableHead>
                <TableHead className="text-right">Expected Amt</TableHead>
                <TableHead className="text-right">Actual Issued</TableHead>
                <TableHead className="text-right">Actual Amt</TableHead>
                <TableHead className="text-right">Variance Qty</TableHead>
                <TableHead className="text-right">Variance Amt</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && filteredRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-8 text-xs text-slate-500">
                    Computing recipe BOM vs store issue variance...
                  </TableCell>
                </TableRow>
              ) : filteredRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-8 text-xs text-slate-500">
                    No dispatch or issue movements found in this range. Save a Daily Dispatch or adjust filters.
                  </TableCell>
                </TableRow>
              ) : (
                filteredRows.map((r) => (
                  <TableRow key={r.ingredientId} className="text-xs">
                    <TableCell className="font-medium text-slate-900">
                      {r.ingredientName}
                      <span className="ml-1 text-[10px] text-slate-400">({r.unit})</span>
                    </TableCell>
                    <TableCell className="max-w-[200px] truncate text-[11px] text-slate-500" title={r.usedInDishes.join(", ")}>
                      {r.usedInDishes.length > 0 ? r.usedInDishes.join(", ") : "—"}
                    </TableCell>
                    <TableCell className="text-right font-mono">{r.theoreticalQty}</TableCell>
                    <TableCell className="text-right font-mono">{fmtInr(r.theoreticalAmount)}</TableCell>
                    <TableCell className="text-right font-mono">{r.actualIssuedQty}</TableCell>
                    <TableCell className="text-right font-mono">{fmtInr(r.actualIssuedAmount)}</TableCell>
                    <TableCell
                      className={`text-right font-mono font-semibold ${
                        r.varianceQty > 0 ? "text-red-600" : r.varianceQty < 0 ? "text-amber-700" : "text-slate-600"
                      }`}
                    >
                      {r.varianceQty > 0 ? `+${r.varianceQty}` : r.varianceQty}
                    </TableCell>
                    <TableCell
                      className={`text-right font-mono font-semibold ${
                        r.varianceAmount > 0 ? "text-red-600" : r.varianceAmount < 0 ? "text-amber-700" : "text-slate-600"
                      }`}
                    >
                      {r.varianceAmount > 0 ? `+${fmtInr(r.varianceAmount)}` : fmtInr(r.varianceAmount)}
                    </TableCell>
                    <TableCell>{renderStatusBadge(r.status)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
