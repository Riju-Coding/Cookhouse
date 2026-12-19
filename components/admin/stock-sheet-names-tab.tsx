"use client"

/**
 * Stock sheet names (ENG-0023): names from the stock Excel / Google sheets that are not linked to a
 * main ingredient. They live in the same link table as the store rate sheet (keys stock__*), so the
 * stock import and the ledger pick up a link as soon as it is saved. Nothing links automatically:
 * suggestions are only shown, a person picks.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react"
import { Ban, CheckCircle2, Link2, Loader2, RefreshCw, Search, Undo2 } from "lucide-react"
import { toast } from "@/hooks/use-toast"
import { legacyIamFetch } from "@/lib/legacy-iam-client"
import type { Ingredient } from "@/lib/firestore"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

const API = "/api/v1/erp/legacy/rate-mappings"

export interface StockSheetNameEntry {
  key: string
  status: "MATCHED" | "UNMATCHED" | "IGNORED"
  sheetItemName: string
  masterId?: string
  masterName?: string
  heldReason?: string
  heldWhy?: string
  rows?: number
  amount?: number
  dates?: string
  labels?: string
  updatedAt?: string
  updatedBy?: string
  [k: string]: unknown
}

type Filter = "todo" | "linked" | "ignored" | "all"

const REASON_LABEL: Record<string, string> = {
  unlinked: "No link",
  decide: "Needs decision",
  not_stock: "Ready / in-house food?",
  unit: "Unit does not convert",
  ambiguous: "Matches two items",
}

const norm = (s: string) =>
  (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(kg|kgs|pkt|pcs|pc|gm|g|box|bag|ltr|ml|fresh|mrp|rs)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()

/** Word-overlap score, used only to order suggestions. */
export function nameSimilarity(a: string, b: string): number {
  const na = norm(a)
  const nb = norm(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  const ta = na.split(" ").filter((t) => t.length > 1)
  const tb = nb.split(" ").filter((t) => t.length > 1)
  if (!ta.length || !tb.length) return 0
  const hits = ta.filter((t) => tb.some((u) => u === t || (t.length > 3 && (u.startsWith(t) || t.startsWith(u))))).length
  return (2 * hits) / (ta.length + tb.length)
}

const inr = (n?: number) => (n ? `₹${Math.round(n).toLocaleString("en-IN")}` : "—")

export function StockSheetNamesTab({
  isActive,
  ingredients,
  onPendingCount,
}: {
  isActive: boolean
  ingredients: Ingredient[]
  onPendingCount?: (n: number) => void
}) {
  const [entries, setEntries] = useState<StockSheetNameEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [filter, setFilter] = useState<Filter>("todo")
  const [search, setSearch] = useState("")
  const [target, setTarget] = useState<StockSheetNameEntry | null>(null)
  const [pickQuery, setPickQuery] = useState("")
  const [savingKey, setSavingKey] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await legacyIamFetch<{ mappings: Record<string, any> }>(API)
      const list: StockSheetNameEntry[] = Object.entries(res.mappings || {})
        .filter(([key]) => key.startsWith("stock__"))
        .map(([key, m]) => ({ ...m, key, status: m?.status || "UNMATCHED", sheetItemName: String(m?.sheetItemName || key.slice(7)) }))
      setEntries(list)
      setLoaded(true)
    } catch (err: any) {
      toast({ title: "Could not load stock sheet names", description: err?.message, variant: "destructive" })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    // Load once on mount so the tab badge shows the count; refresh when the tab is opened again.
    if (!loaded || isActive) load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive])

  const pending = useMemo(() => entries.filter((e) => e.status === "UNMATCHED"), [entries])
  useEffect(() => {
    onPendingCount?.(pending.length)
  }, [pending.length, onPendingCount])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return entries
      .filter((e) =>
        filter === "all" ? true : filter === "todo" ? e.status === "UNMATCHED" : filter === "linked" ? e.status === "MATCHED" : e.status === "IGNORED"
      )
      .filter((e) => !q || e.sheetItemName.toLowerCase().includes(q) || (e.masterName || "").toLowerCase().includes(q))
      .sort((a, b) => (b.amount || 0) - (a.amount || 0) || a.sheetItemName.localeCompare(b.sheetItemName))
  }, [entries, filter, search])

  const suggestions = useMemo(() => {
    if (!target) return []
    return ingredients
      .map((ing) => ({ ing, score: nameSimilarity(target.sheetItemName, ing.name) }))
      .filter((s) => s.score >= 0.34)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
  }, [target, ingredients])

  const searchResults = useMemo(() => {
    const q = pickQuery.trim().toLowerCase()
    if (q.length < 2) return []
    const words = q.split(/\s+/).filter(Boolean)
    return ingredients.filter((ing) => words.every((w) => ing.name.toLowerCase().includes(w))).slice(0, 40)
  }, [pickQuery, ingredients])

  const save = async (entry: StockSheetNameEntry, patch: Partial<StockSheetNameEntry>, done: string) => {
    setSavingKey(entry.key)
    const next: StockSheetNameEntry = {
      ...entry,
      ...patch,
      source: "stock_sheet",
      matchedBy: patch.status === "MATCHED" ? "manual" : entry.matchedBy,
      updatedAt: new Date().toISOString(),
    }
    if (next.status !== "MATCHED") {
      delete next.masterId
      delete next.masterName
    }
    const { key, ...mapping } = next
    try {
      await legacyIamFetch(API, { method: "PUT", body: JSON.stringify({ singleKey: key, mapping }) })
      setEntries((cur) => cur.map((e) => (e.key === key ? next : e)))
      toast({ title: done, description: entry.sheetItemName })
      setTarget(null)
    } catch (err: any) {
      toast({ title: "Could not save", description: err?.message, variant: "destructive" })
    } finally {
      setSavingKey("")
    }
  }

  const link = (entry: StockSheetNameEntry, ing: Ingredient) =>
    save(entry, { status: "MATCHED", masterId: ing.id, masterName: ing.name }, `Linked to ${ing.name}`)

  const counts = {
    todo: pending.length,
    linked: entries.filter((e) => e.status === "MATCHED").length,
    ignored: entries.filter((e) => e.status === "IGNORED").length,
    all: entries.length,
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-lg flex items-center gap-2">
              <Link2 className="h-5 w-5 text-indigo-600" /> Stock sheet names
            </CardTitle>
            <CardDescription className="max-w-3xl">
              Names from the stock sheets (purchase, kitchen, Sweet &amp; Bakery, Food Sauda, SBI) that are not linked to a
              main ingredient. Their rows are held out of stock until you link them. Pick the main ingredient for each name,
              or mark it as not a stock item. Linked rows are added at the next stock sync.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-1.5" />}
            Refresh
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-2">
          {(
            [
              ["todo", "To link"],
              ["linked", "Linked"],
              ["ignored", "Not stock"],
              ["all", "All"],
            ] as Array<[Filter, string]>
          ).map(([f, label]) => (
            <Button key={f} size="sm" variant={filter === f ? "default" : "outline"} className="h-8" onClick={() => setFilter(f)}>
              {label}
              <Badge variant="secondary" className="ml-1.5 text-[11px]">
                {counts[f]}
              </Badge>
            </Button>
          ))}
          <div className="relative ml-auto w-64">
            <Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-400" />
            <Input placeholder="Search names…" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 pl-8" />
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {loading && !loaded ? (
          <div className="py-10 text-center text-sm text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin inline mr-2" /> Loading…
          </div>
        ) : shown.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            {filter === "todo" ? "Nothing left to link." : "No names here."}
          </div>
        ) : (
          <div className="rounded-md border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name in sheet</TableHead>
                  <TableHead>Where / days</TableHead>
                  <TableHead className="text-right">Rows</TableHead>
                  <TableHead className="text-right">Value held</TableHead>
                  <TableHead>Why held</TableHead>
                  <TableHead>Main ingredient</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((e) => (
                  <TableRow key={e.key}>
                    <TableCell className="font-medium">{e.sheetItemName}</TableCell>
                    <TableCell className="text-xs text-slate-600">
                      <div>{e.labels || "—"}</div>
                      {e.dates && <div className="text-slate-400">Dec {e.dates}</div>}
                    </TableCell>
                    <TableCell className="text-right">{e.rows ?? "—"}</TableCell>
                    <TableCell className="text-right">{inr(e.amount)}</TableCell>
                    <TableCell className="text-xs">
                      {e.heldReason ? (
                        <Badge variant="outline" className="text-[11px]" title={e.heldWhy || ""}>
                          {REASON_LABEL[e.heldReason] || e.heldReason}
                        </Badge>
                      ) : (
                        "—"
                      )}
                      {e.heldReason === "unit" && e.heldWhy && <div className="text-slate-500 mt-1 max-w-[260px]">{e.heldWhy}</div>}
                    </TableCell>
                    <TableCell className="text-sm">
                      {e.status === "MATCHED" ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700">
                          <CheckCircle2 className="h-4 w-4" /> {e.masterName}
                        </span>
                      ) : e.status === "IGNORED" ? (
                        <span className="text-slate-500">Not a stock item</span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {savingKey === e.key ? (
                        <Loader2 className="h-4 w-4 animate-spin inline" />
                      ) : e.status === "UNMATCHED" ? (
                        <div className="flex justify-end gap-1">
                          <Button
                            size="sm"
                            className="h-8"
                            onClick={() => {
                              setTarget(e)
                              setPickQuery("")
                            }}
                          >
                            <Link2 className="h-3.5 w-3.5 mr-1" /> Link
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 text-slate-600"
                            title="Not a stock item (ready food, service, etc.)"
                            onClick={() => save(e, { status: "IGNORED" }, "Marked as not a stock item")}
                          >
                            <Ban className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8"
                          onClick={() => save(e, { status: "UNMATCHED" }, "Moved back to To link")}
                        >
                          <Undo2 className="h-3.5 w-3.5 mr-1" /> Undo
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      <Dialog open={!!target} onOpenChange={(o) => !o && setTarget(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Link “{target?.sheetItemName}”</DialogTitle>
            <DialogDescription>
              Pick the main ingredient this name means. Its stock rows ({target?.rows ?? 0}, {inr(target?.amount)}) will count
              against that ingredient.
            </DialogDescription>
          </DialogHeader>
          {target && (
            <div className="space-y-4">
              {suggestions.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-500 uppercase">Closest names (check before picking)</div>
                  {suggestions.map(({ ing }) => (
                    <button
                      key={ing.id}
                      type="button"
                      onClick={() => link(target, ing)}
                      className="w-full text-left rounded-md border px-3 py-2 text-sm hover:bg-indigo-50 hover:border-indigo-300"
                    >
                      {ing.name}
                    </button>
                  ))}
                </div>
              )}
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-500 uppercase">Search all ingredients</div>
                <Input autoFocus placeholder="Type part of the name…" value={pickQuery} onChange={(e) => setPickQuery(e.target.value)} />
                <div className="max-h-64 overflow-y-auto divide-y rounded-md border">
                  {pickQuery.trim().length < 2 ? (
                    <p className="p-3 text-xs text-slate-500">Type at least 2 letters.</p>
                  ) : searchResults.length === 0 ? (
                    <p className="p-3 text-xs text-slate-500">No ingredient matches. Create it in Ingredients Master first.</p>
                  ) : (
                    searchResults.map((ing) => (
                      <button
                        key={ing.id}
                        type="button"
                        onClick={() => link(target, ing)}
                        className="w-full text-left px-3 py-2 text-sm hover:bg-indigo-50"
                      >
                        {ing.name}
                      </button>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  )
}
