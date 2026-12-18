/**
 * Browser side of the stock change audit (ENG-0022): the reason prompt, the "sent for approval"
 * signal, and calls to /api/v1/stock/changes.
 */
import { legacyIamFetch } from "./legacy-iam-client"

export type StockEntryKind = "opening" | "purchase" | "consumption" | "issue"

export interface PendingStockRequest {
  id: string
  requestNo: string
  summary: string
}

export interface StockWriteOpts {
  /** Why the entry is changed; asked for automatically when the server needs one. */
  reason?: string
  source?: "screen" | "import"
}

/** The write was not applied: it waits for an approver as a change request. */
export class StockChangePendingError extends Error {
  constructor(readonly request: PendingStockRequest) {
    super(`Sent for approval as ${request.requestNo}. Entries older than yesterday change only after an approver approves.`)
    this.name = "StockChangePendingError"
  }
}

export function isStockChangePending(err: unknown): err is StockChangePendingError {
  return err instanceof StockChangePendingError
}

/** The person closed the reason prompt: nothing was sent. */
export class StockReasonCancelledError extends Error {
  constructor() {
    super("Cancelled: no reason given, nothing was changed.")
    this.name = "StockReasonCancelledError"
  }
}

type ReasonPrompt = (message: string) => Promise<string | null>
let reasonPrompt: ReasonPrompt | null = null

/** The stock workspace registers its reason dialog here; returns the unregister function. */
export function registerStockReasonPrompt(fn: ReasonPrompt): () => void {
  reasonPrompt = fn
  return () => {
    if (reasonPrompt === fn) reasonPrompt = null
  }
}

export async function requestStockReason(message: string): Promise<string | null> {
  if (reasonPrompt) return reasonPrompt(message)
  if (typeof window !== "undefined") {
    const r = window.prompt(message)
    return r && r.trim() ? r.trim() : null
  }
  return null
}

export interface StockChangeView {
  id: number
  entryKind: StockEntryKind
  entryId: string
  action: "INSERT" | "UPDATE" | "DELETE"
  entryDate: string | null
  oldEntryDate: string | null
  ingredientId: string | null
  ingredientName: string | null
  before: Record<string, any> | null
  after: Record<string, any> | null
  changedFields: string[]
  qtyBefore: number | null
  qtyAfter: number | null
  changedByLabel: string | null
  reason: string | null
  source: string
  backdated: boolean
  changeRequestId: string | null
  changedAt: string
  reviewStatus: "NOT_NEEDED" | "PENDING" | "REVIEWED"
  reviewedBy: string | null
  reviewedAt: string | null
  reviewNote: string | null
}

export interface StockChangeRequestView {
  id: string
  requestNo: string
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "FAILED"
  requestedBy: string
  requestedByLabel: string
  reason: string
  summary: string
  operations: Array<{ op: string; kind: string; summary: string; count: number }>
  entryDates: string[]
  decidedByLabel: string | null
  decidedAt: string | null
  decisionNote: string | null
  createdAt: string
  mine: boolean
}

export interface StockReviewSummary {
  isApprover: boolean
  pendingReview: number
  pendingRequests: number
  today: string
  cutoff: string
}

const BASE = "/api/v1/stock/changes"

export const stockChangeApi = {
  summary(): Promise<StockReviewSummary> {
    return legacyIamFetch(`${BASE}?view=summary`)
  },
  async entryHistory(kind: StockEntryKind, id: string): Promise<StockChangeView[]> {
    const res = await legacyIamFetch<{ changes: StockChangeView[] }>(
      `${BASE}?view=entry&kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`
    )
    return res.changes
  },
  async ingredientChanges(ingredientId: string, from?: string, to?: string): Promise<StockChangeView[]> {
    const q = new URLSearchParams({ view: "ingredient", ingredientId })
    if (from) q.set("from", from)
    if (to) q.set("to", to)
    const res = await legacyIamFetch<{ changes: StockChangeView[] }>(`${BASE}?${q.toString()}`)
    return res.changes
  },
  async reviewQueue(status: "PENDING" | "REVIEWED" | "ALL" = "PENDING"): Promise<StockChangeView[]> {
    const res = await legacyIamFetch<{ changes: StockChangeView[] }>(`${BASE}?view=review&status=${status}`)
    return res.changes
  },
  async requests(status = "ALL"): Promise<StockChangeRequestView[]> {
    const res = await legacyIamFetch<{ requests: StockChangeRequestView[] }>(`${BASE}?view=requests&status=${status}`)
    return res.requests
  },
  markReviewed(ids: number[], note?: string): Promise<{ reviewed: number }> {
    return legacyIamFetch(BASE, { method: "POST", body: JSON.stringify({ action: "REVIEW", ids, note }) })
  },
  decide(action: "APPROVE" | "REJECT" | "CANCEL", requestId: string, note?: string): Promise<{ request: StockChangeRequestView }> {
    return legacyIamFetch(BASE, { method: "POST", body: JSON.stringify({ action, requestId, note }) })
  },
}
