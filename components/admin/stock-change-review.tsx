"use client"

import React, { useCallback, useEffect, useState } from "react"
import { CheckCircle2, Loader2, RefreshCw, ShieldAlert, XCircle } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { toast } from "@/hooks/use-toast"
import {
  stockChangeApi,
  type StockChangeRequestView,
  type StockChangeView,
} from "@/lib/stock-change-client"
import { describeChange } from "@/components/admin/stock-item-trail-dialog"

const STATUS_STYLE: Record<string, string> = {
  PENDING: "bg-amber-50 text-amber-800 border-amber-300",
  APPROVED: "bg-emerald-50 text-emerald-700 border-emerald-300",
  REJECTED: "bg-rose-50 text-rose-700 border-rose-300",
  CANCELLED: "bg-slate-50 text-slate-600 border-slate-300",
  FAILED: "bg-rose-50 text-rose-700 border-rose-300",
}

const ACTION_LABEL = { INSERT: "Added", UPDATE: "Edited", DELETE: "Deleted" } as const

interface Props {
  isApprover: boolean
  /** Reload the stock data (an approved request changes entries). */
  onChanged: () => Promise<void> | void
  /** Refresh the tab badge counts. */
  onCountsChanged?: () => void
}

export function StockChangeReview({ isApprover, onChanged, onCountsChanged }: Props) {
  const [requests, setRequests] = useState<StockChangeRequestView[]>([])
  const [changes, setChanges] = useState<StockChangeView[]>([])
  const [reviewFilter, setReviewFilter] = useState<"PENDING" | "REVIEWED" | "ALL">("PENDING")
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [note, setNote] = useState("")
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [reqs, chs] = await Promise.all([
        stockChangeApi.requests("ALL"),
        isApprover ? stockChangeApi.reviewQueue(reviewFilter) : Promise.resolve([] as StockChangeView[]),
      ])
      setRequests(reqs)
      setChanges(chs)
      setSelected(new Set())
    } catch (err) {
      toast({ title: "Could not load changes", description: (err as Error).message, variant: "destructive" })
    } finally {
      setLoading(false)
    }
  }, [isApprover, reviewFilter])

  useEffect(() => {
    void load()
  }, [load])

  const decide = async (request: StockChangeRequestView, action: "APPROVE" | "REJECT" | "CANCEL") => {
    const n = (decisionNotes[request.id] || "").trim()
    if (action === "REJECT" && !n) {
      toast({ title: "Add a note", description: "Say why the request is rejected; the requester gets it by email.", variant: "destructive" })
      return
    }
    setBusy(request.id)
    try {
      await stockChangeApi.decide(action, request.id, n || undefined)
      toast({
        title:
          action === "APPROVE"
            ? `${request.requestNo} approved and applied`
            : action === "REJECT"
            ? `${request.requestNo} rejected`
            : `${request.requestNo} withdrawn`,
      })
      if (action === "APPROVE") await onChanged()
      await load()
      onCountsChanged?.()
    } catch (err) {
      toast({ title: "Action failed", description: (err as Error).message, variant: "destructive" })
    } finally {
      setBusy(null)
    }
  }

  const markReviewed = async () => {
    if (!selected.size) return
    setBusy("review")
    try {
      const res = await stockChangeApi.markReviewed([...selected], note.trim() || undefined)
      toast({ title: `${res.reviewed} change(s) marked as reviewed` })
      setNote("")
      await load()
      onCountsChanged?.()
    } catch (err) {
      toast({ title: "Could not mark as reviewed", description: (err as Error).message, variant: "destructive" })
    } finally {
      setBusy(null)
    }
  }

  const pendingChanges = changes.filter((c) => c.reviewStatus === "PENDING")
  const allSelected = pendingChanges.length > 0 && pendingChanges.every((c) => selected.has(c.id))

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-amber-600" />
                Change requests
              </CardTitle>
              <CardDescription className="text-xs">
                Changes to entries older than yesterday wait here until {isApprover ? "you approve them" : "an approver approves them"}.
                Nothing changes in the stock until then.
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" onClick={load} disabled={loading}>
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {requests.length === 0 && <div className="text-xs text-slate-500">No change requests.</div>}
          {requests.map((r) => (
            <div key={r.id} className={`rounded-md border p-3 ${r.status === "PENDING" ? "border-amber-300 bg-amber-50/30" : ""}`}>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">{r.requestNo}</span>
                <Badge variant="outline" className={`text-[10px] ${STATUS_STYLE[r.status]}`}>
                  {r.status.toLowerCase()}
                </Badge>
                <span className="text-xs text-slate-600">
                  by {r.requestedByLabel} · {new Date(r.createdAt).toLocaleString("en-IN")} · dates {r.entryDates.join(", ")}
                </span>
              </div>
              <div className="text-xs mt-1.5">
                <span className="font-medium">Reason:</span> {r.reason}
              </div>
              <ul className="mt-1.5 text-xs text-slate-700 list-disc pl-5 space-y-0.5">
                {r.operations.map((o, i) => (
                  <li key={i}>{o.summary}</li>
                ))}
              </ul>
              {r.status !== "PENDING" && (r.decidedByLabel || r.decisionNote) && (
                <div className="text-xs text-slate-600 mt-1.5">
                  {r.status.toLowerCase()} by {r.decidedByLabel || "—"}
                  {r.decidedAt ? ` on ${new Date(r.decidedAt).toLocaleString("en-IN")}` : ""}
                  {r.decisionNote ? ` · “${r.decisionNote}”` : ""}
                </div>
              )}
              {r.status === "PENDING" && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {isApprover && (
                    <>
                      <Input
                        className="h-8 max-w-xs text-xs"
                        placeholder="Note (needed to reject)"
                        maxLength={500}
                        value={decisionNotes[r.id] || ""}
                        onChange={(e) => setDecisionNotes({ ...decisionNotes, [r.id]: e.target.value })}
                      />
                      <Button size="sm" className="h-8" disabled={busy === r.id} onClick={() => decide(r, "APPROVE")}>
                        <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Approve and apply
                      </Button>
                      <Button size="sm" variant="destructive" className="h-8" disabled={busy === r.id} onClick={() => decide(r, "REJECT")}>
                        <XCircle className="h-3.5 w-3.5 mr-1" /> Reject
                      </Button>
                    </>
                  )}
                  {r.mine && (
                    <Button size="sm" variant="outline" className="h-8" disabled={busy === r.id} onClick={() => decide(r, "CANCEL")}>
                      Withdraw
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {isApprover && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">Back-dated changes</CardTitle>
                <CardDescription className="text-xs">
                  Edits and deletions of entries dated before today, and new entries more than a day old, made without approval.
                  Each one was emailed to the approvers. Check them and mark them as reviewed.
                </CardDescription>
              </div>
              <Select value={reviewFilter} onValueChange={(v) => setReviewFilter(v as typeof reviewFilter)}>
                <SelectTrigger className="h-8 w-[160px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="PENDING">Awaiting review</SelectItem>
                  <SelectItem value="REVIEWED">Reviewed</SelectItem>
                  <SelectItem value="ALL">All flagged</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {pendingChanges.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  className="h-8 max-w-sm text-xs"
                  placeholder="Review note (optional)"
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
                <Button size="sm" className="h-8" disabled={!selected.size || busy === "review"} onClick={markReviewed}>
                  Mark {selected.size || ""} as reviewed
                </Button>
              </div>
            )}
            <div className="border rounded-md overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8">
                      <Checkbox
                        checked={allSelected}
                        disabled={!pendingChanges.length}
                        onCheckedChange={(v) => setSelected(v ? new Set(pendingChanges.map((c) => c.id)) : new Set())}
                      />
                    </TableHead>
                    <TableHead className="text-xs">When</TableHead>
                    <TableHead className="text-xs">Who</TableHead>
                    <TableHead className="text-xs">Change</TableHead>
                    <TableHead className="text-xs">Item</TableHead>
                    <TableHead className="text-xs">Entry date</TableHead>
                    <TableHead className="text-xs">What changed</TableHead>
                    <TableHead className="text-xs">Reason</TableHead>
                    <TableHead className="text-xs">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {changes.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center text-xs text-slate-500 py-6">
                        Nothing here.
                      </TableCell>
                    </TableRow>
                  )}
                  {changes.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell>
                        <Checkbox
                          checked={selected.has(c.id)}
                          disabled={c.reviewStatus !== "PENDING"}
                          onCheckedChange={(v) => {
                            const next = new Set(selected)
                            if (v) next.add(c.id)
                            else next.delete(c.id)
                            setSelected(next)
                          }}
                        />
                      </TableCell>
                      <TableCell className="text-[11px] whitespace-nowrap">{new Date(c.changedAt).toLocaleString("en-IN")}</TableCell>
                      <TableCell className="text-[11px]">{c.changedByLabel || "outside the app"}</TableCell>
                      <TableCell className="text-[11px]">
                        {ACTION_LABEL[c.action]} {c.entryKind}
                      </TableCell>
                      <TableCell className="text-[11px] font-medium">{c.ingredientName || c.ingredientId}</TableCell>
                      <TableCell className="text-[11px] whitespace-nowrap">
                        {c.oldEntryDate ? `${c.oldEntryDate} → ${c.entryDate}` : c.entryDate}
                      </TableCell>
                      <TableCell className="text-[11px]">{describeChange(c)}</TableCell>
                      <TableCell className="text-[11px] text-slate-600 max-w-[220px]">{c.reason || "—"}</TableCell>
                      <TableCell className="text-[11px]">
                        {c.reviewStatus === "PENDING" ? (
                          <Badge variant="outline" className="text-[10px] text-amber-800 border-amber-300">
                            awaiting review
                          </Badge>
                        ) : (
                          <span title={c.reviewNote || ""} className="text-emerald-700">
                            reviewed by {c.reviewedBy}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
