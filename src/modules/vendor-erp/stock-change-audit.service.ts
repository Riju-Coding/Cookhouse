/**
 * Stock change audit (ENG-0022).
 *
 * Every stock write goes through runStockWrite, which:
 *   1. applies the back-date rule: people without stock.change:approve cannot change entries dated
 *      before yesterday (IST) directly. The whole write is filed as a change request instead
 *      (SCR-0001, ...) and applied only when an approver approves it;
 *   2. asks for a reason when an entry dated before today is edited or deleted;
 *   3. tells the change-log trigger (migration 0031) who is writing, why, and from where, so the
 *      append-only log in erp_supply.stock_entry_changes records the before and after of every row;
 *   4. emails the approvers when a back-dated change was made or a change request was filed.
 */
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { SqlClient } from "@/src/core/db/types";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { callerCan, SUPER_ADMIN_EMAIL, type LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { sendMail } from "@/src/core/notify/mail.service";
import { appBaseUrl } from "@/src/core/iam/password-reset.service";
import { logger } from "@/src/core/observability/logger";
import { assertStockViewer } from "./stock-access";
import {
  assertStockEntryKind,
  entryDateOf,
  loadStockRows,
  sqlAddEntries,
  sqlDeleteEntry,
  sqlUpdateEntry,
  toIsoDate,
  type StockEntryKind,
  type StoredStockRow,
} from "./stock-entry-sql";

export const STOCK_APPROVE_PERMISSION = "stock.change:approve";

export type StockOperation =
  | { op: "add"; kind: StockEntryKind; entries: Array<Record<string, any>>; ids: string[] }
  | { op: "update"; kind: StockEntryKind; id: string; data: Record<string, any> }
  | { op: "delete"; kind: StockEntryKind; id: string };

export type StockWriteSource = "screen" | "import";

export interface StockWriteOptions {
  /** Why the entry is being changed. Needed to edit or delete an entry dated before today. */
  reason?: string | null;
  source?: StockWriteSource;
}

export interface PendingStockRequest {
  id: string;
  requestNo: string;
  summary: string;
}

export interface StockWriteResult {
  /** False when the write was filed as a change request instead of being applied. */
  applied: boolean;
  count: number;
  ids: string[];
  pendingRequest?: PendingStockRequest;
  /** Changes the approvers were alerted about. */
  flaggedForReview: number;
}

// ─── Dates ────────────────────────────────────────────────────────────────────

let clockOverride: string | null = null;

/** Tests pin "today" so fixed test dates do not age into the approval window. */
export function setStockClockForTest(today: string | null): void {
  clockOverride = today;
}

export function stockToday(): string {
  if (clockOverride) return clockOverride;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Entries dated before this day need an approver (today and yesterday stay open). */
export function stockApprovalCutoff(today = stockToday()): string {
  return addDays(today, -1);
}

// ─── Who is writing ──────────────────────────────────────────────────────────

export function isStockApprover(caller: LegacyCallerContext): boolean {
  return callerCan(caller, STOCK_APPROVE_PERMISSION);
}

function actorId(caller: LegacyCallerContext): string {
  return caller.coreUserId || caller.legacyUserId || caller.email || "unknown";
}

function actorLabel(caller: LegacyCallerContext): string {
  return caller.email || caller.legacyUserId || "unknown";
}

async function setAuditContext(
  client: SqlClient,
  ctx: {
    caller: LegacyCallerContext;
    reason: string | null;
    source: StockWriteSource | "approval";
    trusted: boolean;
    requestId?: string | null;
    today: string;
  }
): Promise<void> {
  await client.query(
    `SELECT set_config('app.stock_actor_id', $1, true),
            set_config('app.stock_actor_label', $2, true),
            set_config('app.stock_change_reason', $3, true),
            set_config('app.stock_change_source', $4, true),
            set_config('app.stock_trusted', $5, true),
            set_config('app.stock_change_request_id', $6, true),
            set_config('app.stock_today', $7, true)`,
    [
      actorId(ctx.caller),
      actorLabel(ctx.caller),
      ctx.reason ?? "",
      ctx.source,
      ctx.trusted ? "true" : "false",
      ctx.requestId ?? "",
      ctx.today,
    ]
  );
}

function reasonRequired(message: string): AppError {
  return new AppError({ status: 400, code: "REASON_REQUIRED", message });
}

function cleanReason(reason: unknown): string | null {
  const r = typeof reason === "string" ? reason.trim() : "";
  return r ? r.slice(0, 500) : null;
}

// ─── Planning a write ─────────────────────────────────────────────────────────

interface PlannedOperation {
  op: StockOperation;
  /** Rows as they are now, for every existing entry the operation touches. */
  before: Map<string, StoredStockRow>;
  /** Every booking date the operation touches (new and old). */
  dates: string[];
  /** Changes or removes an existing entry. */
  isEdit: boolean;
}

async function planOperations(client: SqlClient, ops: StockOperation[]): Promise<PlannedOperation[]> {
  const planned: PlannedOperation[] = [];
  for (const op of ops) {
    if (op.op === "add") {
      const before = await loadStockRows(client, op.kind, op.ids);
      const dates = [...op.entries.map((e) => entryDateOf(op.kind, e)), ...[...before.values()].map((r) => r.date)];
      planned.push({ op, before, dates, isEdit: before.size > 0 });
    } else if (op.op === "update") {
      const before = await loadStockRows(client, op.kind, [op.id]);
      const current = before.get(op.id);
      if (!current) throw new NotFoundError(`Stock ${op.kind} ${op.id} not found`);
      const dates = [current.date];
      if (op.kind !== "opening" && op.data.date !== undefined) dates.push(toIsoDate(op.data.date));
      planned.push({ op, before, dates, isEdit: true });
    } else {
      const before = await loadStockRows(client, op.kind, [op.id]);
      planned.push({ op, before, dates: [...before.values()].map((r) => r.date), isEdit: before.size > 0 });
    }
  }
  return planned;
}

async function applyOperations(client: SqlClient, ops: StockOperation[]): Promise<void> {
  for (const op of ops) {
    if (op.op === "add") {
      await sqlAddEntries(client, op.kind, op.entries, op.ids);
    } else if (op.op === "update") {
      const found = await sqlUpdateEntry(client, op.kind, op.id, op.data);
      if (!found) throw new NotFoundError(`Stock ${op.kind} ${op.id} not found`);
    } else {
      await sqlDeleteEntry(client, op.kind, op.id);
    }
  }
}

const KIND_LABEL: Record<StockEntryKind, string> = {
  opening: "opening stock",
  purchase: "purchase",
  consumption: "consumption",
  issue: "issue",
};

function fmtQty(v: unknown): string {
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : "?";
}

function describeOperation(p: PlannedOperation): string {
  const { op } = p;
  if (op.op === "add") {
    const dates = [...new Set(op.entries.map((e) => entryDateOf(op.kind, e)))].sort();
    const range = dates.length > 1 ? `${dates[0]} to ${dates[dates.length - 1]}` : dates[0] || "";
    if (op.entries.length === 1) {
      const e = op.entries[0];
      const qty = op.kind === "opening" ? e.openingQty : e.qty;
      return `${p.isEdit ? "Replace" : "Add"} ${KIND_LABEL[op.kind]} · ${e.ingredientName || e.ingredientId || "item"} · ${range} · qty ${fmtQty(qty)} ${e.unit || ""}`.trim();
    }
    return `${p.isEdit ? "Add or replace" : "Add"} ${op.entries.length} ${KIND_LABEL[op.kind]} entries · ${range}`;
  }
  const row = p.before.get(op.id)?.row ?? {};
  const name = row.ingredient_name || row.ingredient_id || op.id;
  const date = p.before.get(op.id)?.date ?? "";
  if (op.op === "delete") {
    const qty = op.kind === "opening" ? row.opening_qty : row.qty;
    return `Delete ${KIND_LABEL[op.kind]} · ${name} · ${date} · qty ${fmtQty(qty)} ${row.unit || ""}`.trim();
  }
  const parts: string[] = [];
  const qtyKey = op.kind === "opening" ? "openingQty" : "qty";
  const oldQty = op.kind === "opening" ? row.opening_qty : row.qty;
  if (op.data[qtyKey] !== undefined && Number(op.data[qtyKey]) !== Number(oldQty)) {
    parts.push(`qty ${fmtQty(oldQty)} → ${fmtQty(op.data[qtyKey])}`);
  }
  if (op.data.date !== undefined && toIsoDate(op.data.date) !== date) parts.push(`date ${date} → ${toIsoDate(op.data.date)}`);
  const other = Object.keys(op.data).filter((k) => !["id", qtyKey, "date", "amount", "updatedAt"].includes(k));
  if (other.length) parts.push(`also ${other.slice(0, 4).join(", ")}`);
  return `Edit ${KIND_LABEL[op.kind]} · ${name} · ${date}${parts.length ? ` · ${parts.join("; ")}` : ""}`;
}

// ─── The write path ───────────────────────────────────────────────────────────

interface FlaggedChange {
  id: number;
  entryKind: StockEntryKind;
  action: string;
  entryDate: string | null;
  oldEntryDate: string | null;
  ingredientName: string | null;
  qtyBefore: number | null;
  qtyAfter: number | null;
  changedFields: string[];
  reason: string | null;
}

/**
 * Applies stock operations for a caller, or files them as one change request when they reach
 * back further than the caller may go. Permission checks for the operations themselves are the
 * caller's job (legacy-erp-stock.service).
 */
export async function runStockWrite(
  caller: LegacyCallerContext,
  ops: StockOperation[],
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  await ensureCoreDbReady();
  const reason = cleanReason(options.reason);
  const source = options.source === "import" ? "import" : "screen";
  const approver = isStockApprover(caller);
  const today = stockToday();
  const cutoff = stockApprovalCutoff(today);
  const ids = ops.flatMap((o) => (o.op === "add" ? o.ids : [o.id]));

  const outcome = await withSystemTx(async (client) => {
    const planned = await planOperations(client, ops);
    const needsApproval = !approver && planned.some((p) => p.dates.some((d) => d < cutoff));
    const backdatedEdit = planned.some((p) => p.isEdit && p.dates.some((d) => d < today));

    if (needsApproval) {
      if (!reason) {
        throw reasonRequired(
          `Entries dated before ${cutoff} need approval. Give a reason so the approver knows why this change is needed.`
        );
      }
      const request = await fileChangeRequest(client, caller, planned, reason);
      return { kind: "request" as const, request };
    }
    if (backdatedEdit && !approver && !reason) {
      throw reasonRequired("Give a reason for changing an entry dated before today.");
    }

    await setAuditContext(client, { caller, reason, source, trusted: approver, today });
    await applyOperations(client, ops);
    const flagged = await client.query<Record<string, any>>(
      `SELECT id, entry_kind, action, entry_date::text AS entry_date, old_entry_date::text AS old_entry_date,
              ingredient_name, qty_before, qty_after, changed_fields, reason
       FROM erp_supply.stock_entry_changes
       WHERE changed_at = now() AND review_status = 'PENDING' AND changed_by IS NOT DISTINCT FROM $1
       ORDER BY id`,
      [actorId(caller)]
    );
    return {
      kind: "applied" as const,
      flagged: flagged.rows.map(
        (r): FlaggedChange => ({
          id: Number(r.id),
          entryKind: r.entry_kind,
          action: r.action,
          entryDate: r.entry_date,
          oldEntryDate: r.old_entry_date,
          ingredientName: r.ingredient_name,
          qtyBefore: r.qty_before == null ? null : Number(r.qty_before),
          qtyAfter: r.qty_after == null ? null : Number(r.qty_after),
          changedFields: r.changed_fields ?? [],
          reason: r.reason,
        })
      ),
    };
  });

  if (outcome.kind === "request") {
    await alertApproversOfRequest(caller, outcome.request).catch((err) =>
      logger.error("Stock change request email failed", { meta: { error: String(err) } })
    );
    return { applied: false, count: 0, ids: [], pendingRequest: outcome.request, flaggedForReview: 0 };
  }
  if (outcome.flagged.length) {
    await alertApproversOfChanges(caller, outcome.flagged).catch((err) =>
      logger.error("Stock change alert email failed", { meta: { error: String(err) } })
    );
  }
  return { applied: true, count: ids.length, ids, flaggedForReview: outcome.flagged.length };
}

// ─── Change requests ──────────────────────────────────────────────────────────

interface StoredOperation {
  op: StockOperation["op"];
  kind: StockEntryKind;
  id?: string;
  ids?: string[];
  entries?: Array<Record<string, any>>;
  data?: Record<string, any>;
  before: Record<string, Record<string, any>>;
  summary: string;
}

async function fileChangeRequest(
  client: SqlClient,
  caller: LegacyCallerContext,
  planned: PlannedOperation[],
  reason: string
): Promise<PendingStockRequest> {
  const operations: StoredOperation[] = planned.map((p) => {
    const before = Object.fromEntries([...p.before.entries()].map(([id, r]) => [id, r.row]));
    const summary = describeOperation(p);
    if (p.op.op === "add") return { op: "add", kind: p.op.kind, ids: p.op.ids, entries: p.op.entries, before, summary };
    if (p.op.op === "update") return { op: "update", kind: p.op.kind, id: p.op.id, data: p.op.data, before, summary };
    return { op: "delete", kind: p.op.kind, id: p.op.id, before, summary };
  });
  const lines = operations.map((o) => o.summary);
  const summary = (lines.length > 12 ? [...lines.slice(0, 12), `…and ${lines.length - 12} more`] : lines).join("\n");
  const dates = [...new Set(planned.flatMap((p) => p.dates))].sort();
  const id = uuidv7();
  const no = await client.query<{ no: string }>(
    `SELECT 'SCR-' || lpad(nextval('erp_supply.stock_change_request_seq')::text, 4, '0') AS no`
  );
  const requestNo = no.rows[0].no;
  await client.query(
    `INSERT INTO erp_supply.stock_change_requests
       (id, request_no, requested_by, requested_by_label, requested_by_email, reason, operations, summary, entry_dates)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::date[])`,
    [id, requestNo, actorId(caller), actorLabel(caller), caller.email || null, reason, JSON.stringify(operations), summary, dates]
  );
  return { id, requestNo, summary };
}

function toOperation(o: StoredOperation): StockOperation {
  if (o.op === "add") return { op: "add", kind: o.kind, entries: o.entries ?? [], ids: o.ids ?? [] };
  if (o.op === "update") return { op: "update", kind: o.kind, id: o.id!, data: o.data ?? {} };
  return { op: "delete", kind: o.kind, id: o.id! };
}

function sameRow(a: Record<string, any> | undefined, b: Record<string, any> | undefined): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

function normalize(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.map(normalize);
  if (typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, normalize((v as Record<string, unknown>)[k])])
    );
  }
  return v;
}

export interface StockChangeRequestView {
  id: string;
  requestNo: string;
  status: string;
  requestedBy: string;
  requestedByLabel: string;
  reason: string;
  summary: string;
  operations: Array<{ op: string; kind: string; summary: string; count: number }>;
  entryDates: string[];
  decidedByLabel: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  mine: boolean;
}

function mapRequest(r: Record<string, any>, caller: LegacyCallerContext): StockChangeRequestView {
  const ops: StoredOperation[] = Array.isArray(r.operations) ? r.operations : [];
  return {
    id: r.id,
    requestNo: r.request_no,
    status: r.status,
    requestedBy: r.requested_by,
    requestedByLabel: r.requested_by_label,
    reason: r.reason,
    summary: r.summary,
    operations: ops.map((o) => ({
      op: o.op,
      kind: o.kind,
      summary: o.summary,
      count: o.op === "add" ? (o.entries?.length ?? 0) : 1,
    })),
    entryDates: (r.entry_dates ?? []).map((d: unknown) => String(d).slice(0, 10)),
    decidedByLabel: r.decided_by_label ?? null,
    decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
    decisionNote: r.decision_note ?? null,
    createdAt: new Date(r.created_at).toISOString(),
    mine: r.requested_by === actorId(caller),
  };
}

function assertApprover(caller: LegacyCallerContext): void {
  if (!isStockApprover(caller)) {
    throw new ForbiddenError(
      `You do not have permission for this action (${STOCK_APPROVE_PERMISSION}).`,
      "MISSING_PERMISSION"
    );
  }
}

/** Approvers see every request; everyone else sees their own. */
export async function listStockChangeRequests(
  caller: LegacyCallerContext,
  filter: { status?: string } = {}
): Promise<StockChangeRequestView[]> {
  assertStockViewer(caller);
  await ensureCoreDbReady();
  const status = filter.status && filter.status !== "ALL" ? filter.status : null;
  const mineOnly = isStockApprover(caller) ? null : actorId(caller);
  return withSystemTx(async (client) => {
    const res = await client.query<Record<string, any>>(
      `SELECT * FROM erp_supply.stock_change_requests
       WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR requested_by = $2)
       ORDER BY (status = 'PENDING') DESC, created_at DESC
       LIMIT 200`,
      [status, mineOnly]
    );
    return res.rows.map((r) => mapRequest(r, caller));
  });
}

export async function approveStockChangeRequest(
  caller: LegacyCallerContext,
  requestId: string,
  note?: string | null
): Promise<StockChangeRequestView> {
  assertApprover(caller);
  await ensureCoreDbReady();
  const decided = await withSystemTx(async (client) => {
    const res = await client.query<Record<string, any>>(
      `SELECT * FROM erp_supply.stock_change_requests WHERE id = $1 FOR UPDATE`,
      [requestId]
    );
    const request = res.rows[0];
    if (!request) throw new NotFoundError("Change request not found");
    if (request.status !== "PENDING") throw new ConflictError(`${request.request_no} is already ${request.status.toLowerCase()}.`);

    const stored: StoredOperation[] = request.operations;
    for (const o of stored) {
      const ids = o.op === "add" ? (o.ids ?? []) : [o.id!];
      const now = await loadStockRows(client, o.kind, ids);
      for (const id of ids) {
        if (!sameRow(o.before[id], now.get(id)?.row)) {
          throw new ConflictError(
            `${request.request_no}: an entry in this request was changed after it was filed. Reject it and ask for a new request.`,
            "REQUEST_STALE"
          );
        }
      }
    }

    await setAuditContext(client, {
      caller,
      reason: `${request.request_no}: ${request.reason}`,
      source: "approval",
      trusted: true,
      requestId: request.id,
      today: stockToday(),
    });
    await applyOperations(client, stored.map(toOperation));
    const updated = await client.query<Record<string, any>>(
      `UPDATE erp_supply.stock_change_requests
       SET status = 'APPROVED', decided_by = $2, decided_by_label = $3, decided_at = now(), decision_note = $4, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [requestId, actorId(caller), actorLabel(caller), cleanReason(note)]
    );
    return updated.rows[0];
  });
  const view = mapRequest(decided, caller);
  await tellRequester(decided, view).catch((err) =>
    logger.error("Stock change decision email failed", { meta: { error: String(err) } })
  );
  return view;
}

export async function rejectStockChangeRequest(
  caller: LegacyCallerContext,
  requestId: string,
  note: string
): Promise<StockChangeRequestView> {
  assertApprover(caller);
  const why = cleanReason(note);
  if (!why) throw new ValidationError("Say why the request is rejected.");
  await ensureCoreDbReady();
  const decided = await withSystemTx(async (client) => {
    const res = await client.query<Record<string, any>>(
      `UPDATE erp_supply.stock_change_requests
       SET status = 'REJECTED', decided_by = $2, decided_by_label = $3, decided_at = now(), decision_note = $4, updated_at = now()
       WHERE id = $1 AND status = 'PENDING' RETURNING *`,
      [requestId, actorId(caller), actorLabel(caller), why]
    );
    if (!res.rows[0]) throw new ConflictError("This request is not waiting for a decision.");
    return res.rows[0];
  });
  const view = mapRequest(decided, caller);
  await tellRequester(decided, view).catch((err) =>
    logger.error("Stock change decision email failed", { meta: { error: String(err) } })
  );
  return view;
}

/** The person who filed a request (or an approver) can withdraw it while it is pending. */
export async function cancelStockChangeRequest(caller: LegacyCallerContext, requestId: string): Promise<StockChangeRequestView> {
  assertStockViewer(caller);
  await ensureCoreDbReady();
  const approver = isStockApprover(caller);
  const row = await withSystemTx(async (client) => {
    const res = await client.query<Record<string, any>>(
      `UPDATE erp_supply.stock_change_requests
       SET status = 'CANCELLED', decided_by = $2, decided_by_label = $3, decided_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'PENDING' AND ($4::boolean OR requested_by = $2) RETURNING *`,
      [requestId, actorId(caller), actorLabel(caller), approver]
    );
    if (!res.rows[0]) throw new ConflictError("Only a pending request you filed can be withdrawn.");
    return res.rows[0];
  });
  return mapRequest(row, caller);
}

// ─── Change log ───────────────────────────────────────────────────────────────

export interface StockChangeView {
  id: number;
  entryKind: StockEntryKind;
  entryId: string;
  action: "INSERT" | "UPDATE" | "DELETE";
  entryDate: string | null;
  oldEntryDate: string | null;
  ingredientId: string | null;
  ingredientName: string | null;
  before: Record<string, any> | null;
  after: Record<string, any> | null;
  changedFields: string[];
  qtyBefore: number | null;
  qtyAfter: number | null;
  changedByLabel: string | null;
  reason: string | null;
  source: string;
  backdated: boolean;
  changeRequestId: string | null;
  changedAt: string;
  reviewStatus: "NOT_NEEDED" | "PENDING" | "REVIEWED";
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}

const CHANGE_COLUMNS = `id, entry_kind, entry_id, action, entry_date::text AS entry_date, old_entry_date::text AS old_entry_date,
  ingredient_id, ingredient_name, before_data, after_data, changed_fields, qty_before, qty_after, changed_by_label,
  reason, source, backdated, change_request_id, changed_at, review_status, reviewed_by, reviewed_at, review_note`;

function mapChange(r: Record<string, any>): StockChangeView {
  return {
    id: Number(r.id),
    entryKind: r.entry_kind,
    entryId: r.entry_id,
    action: r.action,
    entryDate: r.entry_date,
    oldEntryDate: r.old_entry_date,
    ingredientId: r.ingredient_id,
    ingredientName: r.ingredient_name,
    before: r.before_data,
    after: r.after_data,
    changedFields: (r.changed_fields ?? []).filter((f: string) => f !== "payload"),
    qtyBefore: r.qty_before == null ? null : Number(r.qty_before),
    qtyAfter: r.qty_after == null ? null : Number(r.qty_after),
    changedByLabel: r.changed_by_label,
    reason: r.reason,
    source: r.source,
    backdated: Boolean(r.backdated),
    changeRequestId: r.change_request_id,
    changedAt: new Date(r.changed_at).toISOString(),
    reviewStatus: r.review_status,
    reviewedBy: r.reviewed_by,
    reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
    reviewNote: r.review_note,
  };
}

/** Every recorded change of one entry, oldest first. */
export async function listStockEntryHistory(
  caller: LegacyCallerContext,
  kind: string,
  entryId: string
): Promise<StockChangeView[]> {
  assertStockViewer(caller);
  const k = assertStockEntryKind(kind);
  await ensureCoreDbReady();
  return withSystemTx(async (client) => {
    const res = await client.query<Record<string, any>>(
      `SELECT ${CHANGE_COLUMNS} FROM erp_supply.stock_entry_changes
       WHERE entry_kind = $1 AND entry_id = $2 ORDER BY id`,
      [k, entryId]
    );
    return res.rows.map(mapChange);
  });
}

/** Changes to one item's entries booked between two dates (either side of a date move counts). */
export async function listStockChangesForIngredient(
  caller: LegacyCallerContext,
  ingredientId: string,
  range: { from?: string | null; to?: string | null } = {}
): Promise<StockChangeView[]> {
  assertStockViewer(caller);
  if (!ingredientId) throw new ValidationError("ingredientId is required");
  await ensureCoreDbReady();
  const from = range.from ? toIsoDate(range.from) : null;
  const to = range.to ? toIsoDate(range.to) : null;
  return withSystemTx(async (client) => {
    const res = await client.query<Record<string, any>>(
      `SELECT ${CHANGE_COLUMNS} FROM erp_supply.stock_entry_changes
       WHERE (ingredient_id = $1 OR before_data ->> 'ingredient_id' = $1)
         AND (
           ($2::date IS NULL AND $3::date IS NULL)
           OR (entry_date BETWEEN COALESCE($2::date, '-infinity'::date) AND COALESCE($3::date, 'infinity'::date))
           OR (old_entry_date BETWEEN COALESCE($2::date, '-infinity'::date) AND COALESCE($3::date, 'infinity'::date))
         )
       ORDER BY id DESC
       LIMIT 500`,
      [ingredientId, from, to]
    );
    return res.rows.map(mapChange);
  });
}

export async function listStockChangesForReview(
  caller: LegacyCallerContext,
  filter: { status?: string; limit?: number } = {}
): Promise<StockChangeView[]> {
  assertApprover(caller);
  await ensureCoreDbReady();
  const status = filter.status === "ALL" ? null : filter.status === "REVIEWED" ? "REVIEWED" : "PENDING";
  const limit = Math.min(Math.max(Number(filter.limit) || 200, 1), 500);
  return withSystemTx(async (client) => {
    const res = await client.query<Record<string, any>>(
      `SELECT ${CHANGE_COLUMNS} FROM erp_supply.stock_entry_changes
       WHERE ($1::text IS NULL AND review_status <> 'NOT_NEEDED') OR review_status = $1
       ORDER BY id DESC LIMIT $2`,
      [status, limit]
    );
    return res.rows.map(mapChange);
  });
}

export async function markStockChangesReviewed(
  caller: LegacyCallerContext,
  ids: unknown[],
  note?: string | null
): Promise<{ reviewed: number }> {
  assertApprover(caller);
  const clean = [...new Set(ids.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))];
  if (!clean.length) throw new ValidationError("Choose the changes to mark as reviewed.");
  await ensureCoreDbReady();
  return withSystemTx(async (client) => {
    const res = await client.query(
      `UPDATE erp_supply.stock_entry_changes
       SET review_status = 'REVIEWED', reviewed_by = $2, reviewed_at = now(), review_note = $3
       WHERE id = ANY($1::bigint[]) AND review_status = 'PENDING'`,
      [clean, actorLabel(caller), cleanReason(note)]
    );
    return { reviewed: res.rowCount ?? 0 };
  });
}

export async function getStockReviewSummary(caller: LegacyCallerContext): Promise<{
  isApprover: boolean;
  pendingReview: number;
  pendingRequests: number;
  today: string;
  cutoff: string;
}> {
  assertStockViewer(caller);
  await ensureCoreDbReady();
  const approver = isStockApprover(caller);
  const today = stockToday();
  return withSystemTx(async (client) => {
    const res = await client.query<{ review: string; requests: string }>(
      `SELECT
         (SELECT count(*) FROM erp_supply.stock_entry_changes WHERE review_status = 'PENDING' AND $1::boolean) AS review,
         (SELECT count(*) FROM erp_supply.stock_change_requests WHERE status = 'PENDING' AND ($1::boolean OR requested_by = $2)) AS requests`,
      [approver, actorId(caller)]
    );
    return {
      isApprover: approver,
      pendingReview: Number(res.rows[0]?.review ?? 0),
      pendingRequests: Number(res.rows[0]?.requests ?? 0),
      today,
      cutoff: stockApprovalCutoff(today),
    };
  });
}

// ─── Emails ───────────────────────────────────────────────────────────────────

/** Super admins plus everyone holding stock.change:approve. */
export async function stockApproverEmails(client: SqlClient): Promise<string[]> {
  const res = await client.query<{ email: string }>(
    `SELECT DISTINCT lower(email) AS email FROM (
       SELECT u.email FROM core_iam.users u
       JOIN core_iam.org_memberships m ON m.user_id = u.id AND m.status = 'ACTIVE'
       WHERE u.status = 'ACTIVE' AND (
         EXISTS (SELECT 1 FROM core_iam.membership_roles mr
                 JOIN core_iam.role_permissions rp ON rp.role_id = mr.role_id
                 WHERE mr.membership_id = m.id AND (mr.expires_at IS NULL OR mr.expires_at > now())
                   AND rp.permission_key = $1)
         OR EXISTS (SELECT 1 FROM core_iam.membership_roles mr
                    JOIN core_iam.role_permission_sets rps ON rps.role_id = mr.role_id
                    JOIN core_iam.permission_set_items psi ON psi.set_id = rps.set_id
                    WHERE mr.membership_id = m.id AND (mr.expires_at IS NULL OR mr.expires_at > now())
                      AND psi.permission_key = $1)
         OR EXISTS (SELECT 1 FROM core_iam.membership_permission_grants g
                    LEFT JOIN core_iam.permission_set_items psi ON psi.set_id = g.set_id
                    WHERE g.membership_id = m.id AND (g.expires_at IS NULL OR g.expires_at > now())
                      AND (g.permission_key = $1 OR psi.permission_key = $1))
       )
       UNION
       SELECT email FROM core_iam.legacy_user_profiles WHERE user_type = 'super_admin' AND status = 'active'
       UNION
       SELECT $2::text
     ) e
     WHERE email IS NOT NULL AND email <> ''`,
    [STOCK_APPROVE_PERMISSION, SUPER_ADMIN_EMAIL]
  );
  return res.rows.map((r) => r.email).slice(0, 40);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function reviewLink(): string {
  try {
    return `${appBaseUrl()}/admin/stock-management?tab=review`;
  } catch {
    return "";
  }
}

function wrapEmail(title: string, intro: string, rows: string[][], footer: string, link: string) {
  const table = rows.length
    ? `<table style="border-collapse:collapse;width:100%;font-size:13px">${rows
        .map(
          (cells, i) =>
            `<tr>${cells
              .map((c) =>
                i === 0
                  ? `<th style="text-align:left;border-bottom:2px solid #e2e8f0;padding:6px">${escapeHtml(c)}</th>`
                  : `<td style="border-bottom:1px solid #f1f5f9;padding:6px;vertical-align:top">${escapeHtml(c)}</td>`
              )
              .join("")}</tr>`
        )
        .join("")}</table>`
    : "";
  const button = link
    ? `<p style="margin:20px 0"><a href="${escapeHtml(link)}" style="background:#4f46e5;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Open the stock review</a></p>`
    : "";
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:680px;color:#0f172a">
    <h2 style="font-size:18px">${escapeHtml(title)}</h2>
    <p>${escapeHtml(intro)}</p>${table}${button}
    <p style="color:#64748b;font-size:12px">${escapeHtml(footer)}</p></div>`;
  const text = [title, "", intro, "", ...rows.slice(1).map((r) => r.join(" | ")), "", link, "", footer].join("\n");
  return { html, text };
}

async function alertApproversOfChanges(caller: LegacyCallerContext, changes: FlaggedChange[]): Promise<void> {
  const to = await withSystemTx((client) => stockApproverEmails(client));
  if (!to.length) return;
  const who = actorLabel(caller);
  const rows = [
    ["Change", "Item", "Entry date", "Qty", "Reason"],
    ...changes.slice(0, 40).map((c) => [
      `${c.action === "INSERT" ? "Added" : c.action === "DELETE" ? "Deleted" : "Edited"} ${KIND_LABEL[c.entryKind]}`,
      c.ingredientName || "",
      c.oldEntryDate ? `${c.oldEntryDate} → ${c.entryDate}` : c.entryDate || "",
      c.action === "UPDATE" ? `${fmtQty(c.qtyBefore)} → ${fmtQty(c.qtyAfter)}` : fmtQty(c.action === "DELETE" ? c.qtyBefore : c.qtyAfter),
      c.reason || "—",
    ]),
  ];
  const { html, text } = wrapEmail(
    `Back-dated stock change by ${who}`,
    `${who} changed ${changes.length} stock ${changes.length === 1 ? "entry" : "entries"} dated before today. Each change is recorded with its before and after values.`,
    rows,
    "You get this email because you can approve stock changes. Mark the changes as reviewed in Stock Management → Changes to review.",
    reviewLink()
  );
  await sendMail({
    to,
    subject: `Stock alert: ${who} changed ${changes.length} back-dated ${changes.length === 1 ? "entry" : "entries"}`,
    html,
    text,
    purpose: "stock_change_alert",
    requestedBy: caller.coreUserId,
  });
}

async function alertApproversOfRequest(caller: LegacyCallerContext, request: PendingStockRequest): Promise<void> {
  const to = await withSystemTx((client) => stockApproverEmails(client));
  if (!to.length) return;
  const who = actorLabel(caller);
  const rows = [["Change"], ...request.summary.split("\n").map((l) => [l])];
  const { html, text } = wrapEmail(
    `${request.requestNo}: ${who} asks to change old stock entries`,
    `${who} wants to change stock entries older than yesterday. Nothing has changed yet: approve or reject the request.`,
    rows,
    "You get this email because you can approve stock changes.",
    reviewLink()
  );
  await sendMail({
    to,
    subject: `Approval needed: ${request.requestNo} stock change by ${who}`,
    html,
    text,
    purpose: "stock_change_request",
    requestedBy: caller.coreUserId,
  });
}

async function tellRequester(row: Record<string, any>, view: StockChangeRequestView): Promise<void> {
  const email = row.requested_by_email;
  if (!email) return;
  const verb = view.status === "APPROVED" ? "approved" : "rejected";
  const { html, text } = wrapEmail(
    `${view.requestNo} was ${verb}`,
    `${view.decidedByLabel || "An approver"} ${verb} your stock change request.${view.decisionNote ? ` Note: ${view.decisionNote}` : ""}`,
    [["Change"], ...view.summary.split("\n").map((l) => [l])],
    view.status === "APPROVED" ? "The changes are now applied." : "Nothing was changed.",
    ""
  );
  await sendMail({
    to: email,
    subject: `${view.requestNo} ${verb}`,
    html,
    text,
    purpose: "stock_change_decision",
  });
}
