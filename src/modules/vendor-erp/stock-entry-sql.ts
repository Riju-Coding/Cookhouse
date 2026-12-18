/**
 * SQL for the four stock entry tables (opening snapshots, purchases, consumptions, issues).
 * No permission checks here: callers go through legacy-erp-stock.service / stock-change-audit.service,
 * which check permissions, apply the back-date approval rule and tell the change-log trigger who is writing.
 */
import type { SqlClient } from "@/src/core/db/types";
import { ValidationError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";

export type StockEntryKind = "opening" | "purchase" | "consumption" | "issue";
export const STOCK_ENTRY_KINDS: readonly StockEntryKind[] = ["opening", "purchase", "consumption", "issue"];

export const STOCK_ENTRY_TABLES: Record<StockEntryKind, { table: string; dateCol: string; qtyCol: string }> = {
  opening: { table: "erp_supply.legacy_stock_opening_snapshots", dateCol: "effective_date", qtyCol: "opening_qty" },
  purchase: { table: "erp_supply.legacy_stock_purchases", dateCol: "tx_date", qtyCol: "qty" },
  consumption: { table: "erp_supply.legacy_stock_consumptions", dateCol: "tx_date", qtyCol: "qty" },
  issue: { table: "erp_supply.legacy_stock_issues", dateCol: "tx_date", qtyCol: "qty" },
};

export function assertStockEntryKind(kind: string): StockEntryKind {
  if (!(STOCK_ENTRY_KINDS as readonly string[]).includes(kind)) {
    throw new ValidationError(`Unknown stock entry kind: ${kind}`);
  }
  return kind as StockEntryKind;
}

export function toIsoDate(val: unknown, fallback = "2026-12-01"): string {
  if (typeof val === "string") {
    const m = val.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
    const parsed = new Date(val);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  }
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val.toISOString().slice(0, 10);
  if (typeof (val as { seconds?: number })?.seconds === "number") {
    return new Date((val as { seconds: number }).seconds * 1000).toISOString().slice(0, 10);
  }
  return fallback;
}

export function toNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/** Ids a batch of new entries will get: the given id, or a new one. */
export function newEntryIds(kind: StockEntryKind, entries: Array<Record<string, any>>): string[] {
  if (kind === "opening") {
    return entries.map((e) => `${toIsoDate(e.effectiveDate)}__${String(e.ingredientId || "")}`);
  }
  return entries.map((e) =>
    typeof e.id === "string" && e.id.trim() ? e.id.trim() : uuidv7().replace(/-/g, "").slice(0, 20)
  );
}

/** The date an entry (as sent by the client) is booked on. */
export function entryDateOf(kind: StockEntryKind, entry: Record<string, any>): string {
  return toIsoDate(kind === "opening" ? entry.effectiveDate : entry.date);
}

export interface StoredStockRow {
  id: string;
  date: string;
  row: Record<string, any>;
}

/** Current rows (without timestamps) for the given ids, keyed by id. */
export async function loadStockRows(
  client: SqlClient,
  kind: StockEntryKind,
  ids: string[]
): Promise<Map<string, StoredStockRow>> {
  const out = new Map<string, StoredStockRow>();
  if (!ids.length) return out;
  const { table, dateCol } = STOCK_ENTRY_TABLES[kind];
  const res = await client.query<{ id: string; d: string; row: Record<string, any> }>(
    `SELECT legacy_fs_id AS id, ${dateCol}::text AS d, to_jsonb(t) - 'created_at' - 'updated_at' AS row
     FROM ${table} t WHERE legacy_fs_id = ANY($1::text[])`,
    [ids]
  );
  for (const r of res.rows) out.set(r.id, { id: r.id, date: r.d, row: r.row });
  return out;
}

export async function sqlUpsertOpenings(client: SqlClient, entries: Array<Record<string, any>>, ids: string[]) {
  await client.query(
    `INSERT INTO erp_supply.legacy_stock_opening_snapshots (
       legacy_fs_id, effective_date, ingredient_id, ingredient_name, opening_qty, unit, rate, opening_amount, payload, updated_at
     )
     SELECT * FROM UNNEST(
       $1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::numeric[], $9::jsonb[], $10::timestamptz[]
     )
     ON CONFLICT (legacy_fs_id) DO UPDATE SET
       effective_date = EXCLUDED.effective_date,
       ingredient_id = EXCLUDED.ingredient_id,
       ingredient_name = EXCLUDED.ingredient_name,
       opening_qty = EXCLUDED.opening_qty,
       unit = EXCLUDED.unit,
       rate = EXCLUDED.rate,
       opening_amount = EXCLUDED.opening_amount,
       payload = EXCLUDED.payload,
       updated_at = now()`,
    [
      ids,
      entries.map((e) => toIsoDate(e.effectiveDate)),
      entries.map((e) => String(e.ingredientId || "")),
      entries.map((e) => String(e.ingredientName || "")),
      entries.map((e) => toNum(e.openingQty, 0)),
      entries.map((e) => String(e.unit || "Kg")),
      entries.map((e) => toNum(e.rate, 0)),
      entries.map((e) => toNum(e.openingAmount, 0)),
      entries.map((e) => JSON.stringify(e)),
      entries.map(() => new Date().toISOString()),
    ]
  );
}

async function sqlAddPurchases(client: SqlClient, entries: Array<Record<string, any>>, ids: string[]) {
  await client.query(
    `INSERT INTO erp_supply.legacy_stock_purchases (
       legacy_fs_id, tx_date, ingredient_id, ingredient_name, qty, unit, rate, amount,
       supplier_id, supplier_name, invoice_no, payload
     )
     SELECT * FROM UNNEST(
       $1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::numeric[],
       $9::text[], $10::text[], $11::text[], $12::jsonb[]
     )
     ON CONFLICT (legacy_fs_id) DO UPDATE SET
       tx_date = EXCLUDED.tx_date,
       ingredient_id = EXCLUDED.ingredient_id,
       ingredient_name = EXCLUDED.ingredient_name,
       qty = EXCLUDED.qty,
       unit = EXCLUDED.unit,
       rate = EXCLUDED.rate,
       amount = EXCLUDED.amount,
       supplier_id = EXCLUDED.supplier_id,
       supplier_name = EXCLUDED.supplier_name,
       invoice_no = EXCLUDED.invoice_no,
       payload = EXCLUDED.payload,
       updated_at = now()`,
    [
      ids,
      entries.map((e) => toIsoDate(e.date)),
      entries.map((e) => String(e.ingredientId || "")),
      entries.map((e) => String(e.ingredientName || "")),
      entries.map((e) => toNum(e.qty, 0)),
      entries.map((e) => String(e.unit || "Kg")),
      entries.map((e) => toNum(e.rate, 0)),
      entries.map((e) => toNum(e.amount, 0)),
      entries.map((e) => (e.supplierId ? String(e.supplierId) : null)),
      entries.map((e) => (e.supplierName ? String(e.supplierName) : null)),
      entries.map((e) => (e.invoiceNo ? String(e.invoiceNo) : null)),
      entries.map((e) => JSON.stringify(e)),
    ]
  );
}

async function sqlAddConsumptions(client: SqlClient, entries: Array<Record<string, any>>, ids: string[]) {
  await client.query(
    `INSERT INTO erp_supply.legacy_stock_consumptions (
       legacy_fs_id, tx_date, ingredient_id, ingredient_name, qty, unit, rate, amount, source, payload
     )
     SELECT * FROM UNNEST(
       $1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::numeric[], $9::text[], $10::jsonb[]
     )
     ON CONFLICT (legacy_fs_id) DO UPDATE SET
       tx_date = EXCLUDED.tx_date,
       ingredient_id = EXCLUDED.ingredient_id,
       ingredient_name = EXCLUDED.ingredient_name,
       qty = EXCLUDED.qty,
       unit = EXCLUDED.unit,
       rate = EXCLUDED.rate,
       amount = EXCLUDED.amount,
       source = EXCLUDED.source,
       payload = EXCLUDED.payload,
       updated_at = now()`,
    [
      ids,
      entries.map((e) => toIsoDate(e.date)),
      entries.map((e) => String(e.ingredientId || "")),
      entries.map((e) => String(e.ingredientName || "")),
      entries.map((e) => toNum(e.qty, 0)),
      entries.map((e) => String(e.unit || "Kg")),
      entries.map((e) => toNum(e.rate, 0)),
      entries.map((e) => toNum(e.amount, 0)),
      entries.map((e) => (e.source ? String(e.source) : null)),
      entries.map((e) => JSON.stringify(e)),
    ]
  );
}

async function sqlAddIssues(client: SqlClient, entries: Array<Record<string, any>>, ids: string[]) {
  await client.query(
    `INSERT INTO erp_supply.legacy_stock_issues (
       legacy_fs_id, tx_date, ingredient_id, ingredient_name, qty, unit, rate, amount,
       target_type, issue_category, department_id, department_name, service_id, service_name,
       company_id, company_name, issued_to, slip_no, payload
     )
     SELECT * FROM UNNEST(
       $1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::numeric[],
       $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[],
       $15::text[], $16::text[], $17::text[], $18::text[], $19::jsonb[]
     )
     ON CONFLICT (legacy_fs_id) DO UPDATE SET
       tx_date = EXCLUDED.tx_date,
       ingredient_id = EXCLUDED.ingredient_id,
       ingredient_name = EXCLUDED.ingredient_name,
       qty = EXCLUDED.qty,
       unit = EXCLUDED.unit,
       rate = EXCLUDED.rate,
       amount = EXCLUDED.amount,
       target_type = EXCLUDED.target_type,
       issue_category = EXCLUDED.issue_category,
       department_id = EXCLUDED.department_id,
       department_name = EXCLUDED.department_name,
       service_id = EXCLUDED.service_id,
       service_name = EXCLUDED.service_name,
       company_id = EXCLUDED.company_id,
       company_name = EXCLUDED.company_name,
       issued_to = EXCLUDED.issued_to,
       slip_no = EXCLUDED.slip_no,
       payload = EXCLUDED.payload,
       updated_at = now()`,
    [
      ids,
      entries.map((e) => toIsoDate(e.date)),
      entries.map((e) => String(e.ingredientId || "")),
      entries.map((e) => String(e.ingredientName || "")),
      entries.map((e) => toNum(e.qty, 0)),
      entries.map((e) => String(e.unit || "Kg")),
      entries.map((e) => toNum(e.rate, 0)),
      entries.map((e) => toNum(e.amount, 0)),
      entries.map((e) => (e.targetType ? String(e.targetType) : null)),
      entries.map((e) => (e.issueCategory ? String(e.issueCategory) : null)),
      entries.map((e) => (e.departmentId ? String(e.departmentId) : null)),
      entries.map((e) => (e.departmentName ? String(e.departmentName) : null)),
      entries.map((e) => (e.serviceId ? String(e.serviceId) : null)),
      entries.map((e) => (e.serviceName ? String(e.serviceName) : null)),
      entries.map((e) => (e.companyId ? String(e.companyId) : null)),
      entries.map((e) => (e.companyName ? String(e.companyName) : null)),
      entries.map((e) => (e.issuedTo ? String(e.issuedTo) : null)),
      entries.map((e) => (e.slipNo ? String(e.slipNo) : null)),
      entries.map((e) => JSON.stringify(e)),
    ]
  );
}

/** Inserts new entries (an existing id is overwritten, as the Excel re-import has always done). */
export async function sqlAddEntries(
  client: SqlClient,
  kind: StockEntryKind,
  entries: Array<Record<string, any>>,
  ids: string[]
): Promise<void> {
  if (!entries.length) return;
  if (kind === "opening") return sqlUpsertOpenings(client, entries, ids);
  if (kind === "purchase") return sqlAddPurchases(client, entries, ids);
  if (kind === "consumption") return sqlAddConsumptions(client, entries, ids);
  return sqlAddIssues(client, entries, ids);
}

const str = (v: unknown) => (v !== undefined ? String(v) : null);
const num = (v: unknown) => (v !== undefined ? toNum(v, 0) : null);
const date = (v: unknown) => (v !== undefined ? toIsoDate(v) : null);

/** Updates one entry with the given fields; returns false when the entry does not exist. */
export async function sqlUpdateEntry(
  client: SqlClient,
  kind: StockEntryKind,
  id: string,
  data: Record<string, any>
): Promise<boolean> {
  const patch = { ...data };
  delete patch.id;
  if (kind === "opening") {
    const res = await client.query(
      `UPDATE erp_supply.legacy_stock_opening_snapshots
       SET ingredient_name = COALESCE($2, ingredient_name),
           opening_qty = COALESCE($3::numeric, opening_qty),
           unit = COALESCE($4, unit),
           rate = COALESCE($5::numeric, rate),
           opening_amount = COALESCE($6::numeric, opening_amount),
           payload = payload || $7::jsonb,
           updated_at = now()
       WHERE legacy_fs_id = $1`,
      [id, str(data.ingredientName), num(data.openingQty), str(data.unit), num(data.rate), num(data.openingAmount), JSON.stringify(patch)]
    );
    return (res.rowCount ?? 0) > 0;
  }
  if (kind === "purchase") {
    const res = await client.query(
      `UPDATE erp_supply.legacy_stock_purchases
       SET tx_date = COALESCE($2::date, tx_date),
           ingredient_id = COALESCE($3, ingredient_id),
           ingredient_name = COALESCE($4, ingredient_name),
           qty = COALESCE($5::numeric, qty),
           unit = COALESCE($6, unit),
           rate = COALESCE($7::numeric, rate),
           amount = COALESCE($8::numeric, amount),
           supplier_id = COALESCE($9, supplier_id),
           supplier_name = COALESCE($10, supplier_name),
           invoice_no = COALESCE($11, invoice_no),
           payload = payload || $12::jsonb,
           updated_at = now()
       WHERE legacy_fs_id = $1`,
      [
        id,
        date(data.date),
        str(data.ingredientId),
        str(data.ingredientName),
        num(data.qty),
        str(data.unit),
        num(data.rate),
        num(data.amount),
        str(data.supplierId),
        str(data.supplierName),
        str(data.invoiceNo),
        JSON.stringify(patch),
      ]
    );
    return (res.rowCount ?? 0) > 0;
  }
  if (kind === "consumption") {
    const res = await client.query(
      `UPDATE erp_supply.legacy_stock_consumptions
       SET tx_date = COALESCE($2::date, tx_date),
           ingredient_id = COALESCE($3, ingredient_id),
           ingredient_name = COALESCE($4, ingredient_name),
           qty = COALESCE($5::numeric, qty),
           unit = COALESCE($6, unit),
           rate = COALESCE($7::numeric, rate),
           amount = COALESCE($8::numeric, amount),
           source = COALESCE($9, source),
           payload = payload || $10::jsonb,
           updated_at = now()
       WHERE legacy_fs_id = $1`,
      [
        id,
        date(data.date),
        str(data.ingredientId),
        str(data.ingredientName),
        num(data.qty),
        str(data.unit),
        num(data.rate),
        num(data.amount),
        str(data.source),
        JSON.stringify(patch),
      ]
    );
    return (res.rowCount ?? 0) > 0;
  }
  const res = await client.query(
    `UPDATE erp_supply.legacy_stock_issues
     SET tx_date = COALESCE($2::date, tx_date),
         ingredient_id = COALESCE($3, ingredient_id),
         ingredient_name = COALESCE($4, ingredient_name),
         qty = COALESCE($5::numeric, qty),
         unit = COALESCE($6, unit),
         rate = COALESCE($7::numeric, rate),
         amount = COALESCE($8::numeric, amount),
         target_type = COALESCE($9, target_type),
         issue_category = COALESCE($10, issue_category),
         department_id = COALESCE($11, department_id),
         department_name = COALESCE($12, department_name),
         service_id = COALESCE($13, service_id),
         service_name = COALESCE($14, service_name),
         company_id = COALESCE($15, company_id),
         company_name = COALESCE($16, company_name),
         issued_to = COALESCE($17, issued_to),
         slip_no = COALESCE($18, slip_no),
         payload = payload || $19::jsonb,
         updated_at = now()
     WHERE legacy_fs_id = $1`,
    [
      id,
      date(data.date),
      str(data.ingredientId),
      str(data.ingredientName),
      num(data.qty),
      str(data.unit),
      num(data.rate),
      num(data.amount),
      str(data.targetType),
      str(data.issueCategory),
      str(data.departmentId),
      str(data.departmentName),
      str(data.serviceId),
      str(data.serviceName),
      str(data.companyId),
      str(data.companyName),
      str(data.issuedTo),
      str(data.slipNo),
      JSON.stringify(patch),
    ]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function sqlDeleteEntry(client: SqlClient, kind: StockEntryKind, id: string): Promise<void> {
  await client.query(`DELETE FROM ${STOCK_ENTRY_TABLES[kind].table} WHERE legacy_fs_id = $1`, [id]);
}
