/**
 * Daily stock card (ENG-0023): download as Excel, email it to chosen people, and an optional
 * daily auto-send of yesterday's card (Vercel cron → /api/cron/stock-daily-card).
 */
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { ForbiddenError, ValidationError } from "@/src/core/errors/problem";
import { callerCan, SUPER_ADMIN_EMAIL, type LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { isValidEmail, MAX_RECIPIENTS, sendMail, type MailResult } from "@/src/core/notify/mail.service";
import { logger } from "@/src/core/observability/logger";
import { getCachedStockWorkspace } from "./stock-cache.service";
import { assertStockViewer, STOCK_VIEW_PERMISSIONS } from "./stock-access";
import {
  buildStockCardModel,
  buildStockCardWorkbook,
  hasStockCardValueColumn,
  normaliseStockCardColumns,
  stockCardFileName,
  stockCardTitle,
  stockCardTotals,
  STOCK_CARD_MODES,
  type StockCardColumn,
  type StockCardMode,
  type StockCardTotals,
} from "./stock-daily-card";

/** Who may email the card or change the daily schedule. */
export const STOCK_CARD_SEND_PERMISSIONS = ["stock.report:export", "stock.change:approve"] as const;
export const STOCK_CARD_MAX_DAYS = 31;
const SCHEDULE_KEY = "stock_daily_card";

export interface StockCardRequest {
  fromDate: string;
  toDate: string;
  mode: StockCardMode;
  /** Columns to show; S.No and Item name are always there. */
  columns: StockCardColumn[];
}

export interface StockCardSchedule {
  enabled: boolean;
  recipients: string[];
  mode: StockCardMode;
  columns: StockCardColumn[];
  updatedBy?: string;
  updatedAt?: string;
  lastSentDate?: string;
  lastResult?: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s: string): boolean {
  if (!ISO.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function parseStockCardColumns(raw: unknown): StockCardColumn[] {
  const columns = normaliseStockCardColumns(raw);
  if (!hasStockCardValueColumn(columns)) {
    throw new ValidationError("Choose at least one of Opening, Purchase, Consumption or Closing.");
  }
  return columns;
}

export function parseStockCardRequest(raw: {
  fromDate?: unknown;
  toDate?: unknown;
  mode?: unknown;
  columns?: unknown;
}): StockCardRequest {
  const fromDate = String(raw.fromDate || "").trim();
  const toDate = String(raw.toDate || fromDate).trim();
  if (!isRealDate(fromDate)) throw new ValidationError("Choose a valid date.");
  if (!isRealDate(toDate)) throw new ValidationError("Choose a valid end date.");
  if (toDate < fromDate) throw new ValidationError("The end date is before the start date.");
  const days = Math.round((Date.parse(toDate) - Date.parse(fromDate)) / 86_400_000) + 1;
  if (days > STOCK_CARD_MAX_DAYS) throw new ValidationError(`Choose at most ${STOCK_CARD_MAX_DAYS} days.`);
  const mode = String(raw.mode || "both") as StockCardMode;
  if (!STOCK_CARD_MODES.includes(mode)) throw new ValidationError("Mode must be qty, amount or both.");
  return { fromDate, toDate, mode, columns: parseStockCardColumns(raw.columns) };
}

export function parseRecipients(raw: unknown): string[] {
  const list = (Array.isArray(raw) ? raw : String(raw || "").split(/[,;\s]+/))
    .map((e) => String(e || "").trim().toLowerCase())
    .filter(Boolean);
  const unique = Array.from(new Set(list));
  const bad = unique.filter((e) => !isValidEmail(e));
  if (bad.length) throw new ValidationError(`Not a valid email address: ${bad.slice(0, 3).join(", ")}`);
  if (unique.length > MAX_RECIPIENTS) throw new ValidationError(`At most ${MAX_RECIPIENTS} recipients.`);
  return unique;
}

export function canSendStockCard(caller: LegacyCallerContext): boolean {
  return STOCK_CARD_SEND_PERMISSIONS.some((k) => callerCan(caller, k));
}

function assertCanSend(caller: LegacyCallerContext): void {
  if (!canSendStockCard(caller)) {
    throw new ForbiddenError("You do not have permission to email stock cards.", "MISSING_PERMISSION");
  }
}

function assertCanViewAmounts(caller: LegacyCallerContext, mode: StockCardMode): void {
  assertStockViewer(caller);
  if (mode !== "qty" && !callerCan(caller, "stock.ledger:view")) {
    throw new ForbiddenError("Amounts need the stock ledger permission; choose quantity only.", "MISSING_PERMISSION");
  }
}

export interface GeneratedStockCard {
  buffer: Buffer;
  fileName: string;
  title: string;
  totals: StockCardTotals;
  /** Days covered: more than 1 means the workbook has a Summary sheet plus one sheet per day. */
  days?: number;
}

/** GP names (Ingredients → GP): the card's categories. */
async function loadGps(): Promise<Array<{ id: string; name: string }>> {
  await ensureCoreDbReady();
  return withSystemTx(async (client) => {
    const res = await client.query<{ id: string; name: string }>(
      `SELECT legacy_fs_id AS id, coalesce(nullif(payload->>'name', ''), name) AS name
         FROM erp_catalog.legacy_catalog_entities WHERE entity_type = 'gps'`
    );
    return res.rows.filter((r) => r.id && r.name);
  });
}

async function generate(req: StockCardRequest, generatedBy?: string): Promise<GeneratedStockCard> {
  // Fresh data: a card is a record that gets sent around, so never build it from a stale cache.
  const { dataset } = await getCachedStockWorkspace(true);
  const gps = await loadGps();
  const model = buildStockCardModel({
    gps,
    ingredients: dataset.ingredients,
    templates: dataset.templates,
    suppliers: dataset.suppliers,
    departments: dataset.departments,
    snapshots: dataset.snapshots,
    purchases: dataset.purchases,
    consumptions: dataset.consumptions,
    issues: dataset.issues,
    fromDate: req.fromDate,
    toDate: req.toDate,
  });
  const buffer = await buildStockCardWorkbook(
    model,
    req.mode,
    { organisation: "Cookhouse", generatedAt: new Date(), generatedBy },
    req.columns
  );
  return { buffer, fileName: stockCardFileName(model), title: stockCardTitle(model), totals: stockCardTotals(model), days: model.days?.length || 1 };
}

/**
 * Builds the card with no permission check: for the page mail module, which checks the
 * sender's stock permissions itself (mail-reports.ts), and for approved schedules.
 */
export async function generateStockCardReport(req: StockCardRequest, generatedBy?: string): Promise<GeneratedStockCard> {
  return generate(req, generatedBy);
}

/** The card's key figures for an email (no ₹ lines in quantity mode). */
export function stockCardSummaryRows(totals: StockCardTotals, mode: StockCardMode): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ["Items", String(totals.items)],
    ["Items with negative closing", String(totals.negativeItems)],
  ];
  if (mode !== "qty") {
    rows.push(
      ["Opening value", inr(totals.openingAmount)],
      ["Purchases", inr(totals.purchaseAmount)],
      ["Consumption", inr(totals.outAmount)],
      ["Closing value", inr(totals.closingAmount)]
    );
  }
  return rows;
}

function callerLabel(caller: LegacyCallerContext): string {
  return caller.email || caller.legacyUserId || "user";
}

export async function generateStockCardForCaller(
  caller: LegacyCallerContext,
  req: StockCardRequest
): Promise<GeneratedStockCard> {
  assertCanViewAmounts(caller, req.mode);
  return generate(req, callerLabel(caller));
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

function cardEmail(card: GeneratedStockCard, mode: StockCardMode, note: string | null, sender: string) {
  const rows = stockCardSummaryRows(card.totals, mode);
  const table = rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:#475569">${escapeHtml(k)}</td><td style="padding:4px 0;font-weight:600">${escapeHtml(v)}</td></tr>`
    )
    .join("");
  const sheetsLine =
    (card.days || 1) > 1 ? ` The Summary sheet covers the whole range, followed by one sheet for each of the ${card.days} days.` : "";
  const noteHtml = note ? `<p style="margin:12px 0;padding:8px 12px;background:#f8fafc;border-left:3px solid #1e3a5f">${escapeHtml(note)}</p>` : "";
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#0f172a">
<h2 style="margin:0 0 4px;font-size:18px">Daily Stock Card · ${escapeHtml(card.title)}</h2>
<p style="margin:0 0 12px;color:#475569">The full card is attached as Excel: opening, purchase, consumption by kitchen meal, department and sister concern, and closing.${escapeHtml(sheetsLine)}</p>
${noteHtml}<table style="border-collapse:collapse;font-size:14px">${table}</table>
<p style="margin:16px 0 0;font-size:12px;color:#64748b">Sent by ${escapeHtml(sender)} from INhouseFM Stock Management.</p></div>`;
  const text = [
    `Daily Stock Card · ${card.title}`,
    `The full card is attached as Excel.${sheetsLine}`,
    note ? `\nNote: ${note}\n` : "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    `\nSent by ${sender} from INhouseFM Stock Management.`,
  ].join("\n");
  return { html, text };
}

async function mailCard(
  card: GeneratedStockCard,
  mode: StockCardMode,
  recipients: string[],
  opts: { note?: string | null; sender: string; requestedBy?: string | null }
): Promise<MailResult> {
  const { html, text } = cardEmail(card, mode, opts.note || null, opts.sender);
  return sendMail({
    to: recipients,
    subject: `Daily Stock Card · ${card.title}`,
    html,
    text,
    attachments: [
      {
        filename: card.fileName,
        content: card.buffer,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    ],
    purpose: "stock_daily_card",
    requestedBy: opts.requestedBy ?? null,
  });
}

export async function sendStockCard(
  caller: LegacyCallerContext,
  req: StockCardRequest,
  recipientsRaw: unknown,
  noteRaw?: unknown
): Promise<MailResult & { recipients: number; fileName: string }> {
  assertCanSend(caller);
  assertCanViewAmounts(caller, req.mode);
  const recipients = parseRecipients(recipientsRaw);
  if (!recipients.length) throw new ValidationError("Choose at least one recipient.");
  const note = typeof noteRaw === "string" ? noteRaw.trim().slice(0, 500) : "";
  const card = await generate(req, callerLabel(caller));
  const result = await mailCard(card, req.mode, recipients, {
    note,
    sender: callerLabel(caller),
    requestedBy: caller.coreUserId,
  });
  return { ...result, recipients: recipients.length, fileName: card.fileName };
}

/** People who can open stock management (to pick from), plus super admins. */
export async function listStockCardRecipients(
  caller: LegacyCallerContext
): Promise<Array<{ email: string; name: string }>> {
  assertCanSend(caller);
  await ensureCoreDbReady();
  return withSystemTx(async (client) => {
    const res = await client.query<{ email: string; name: string }>(
      `SELECT lower(email) AS email, max(name) AS name FROM (
         SELECT u.email, u.full_name AS name FROM core_iam.users u
         JOIN core_iam.org_memberships m ON m.user_id = u.id AND m.status = 'ACTIVE'
         WHERE u.status = 'ACTIVE' AND (
           EXISTS (SELECT 1 FROM core_iam.membership_roles mr
                   JOIN core_iam.role_permissions rp ON rp.role_id = mr.role_id
                   WHERE mr.membership_id = m.id AND (mr.expires_at IS NULL OR mr.expires_at > now())
                     AND rp.permission_key = ANY($1::text[]))
           OR EXISTS (SELECT 1 FROM core_iam.membership_roles mr
                      JOIN core_iam.role_permission_sets rps ON rps.role_id = mr.role_id
                      JOIN core_iam.permission_set_items psi ON psi.set_id = rps.set_id
                      WHERE mr.membership_id = m.id AND (mr.expires_at IS NULL OR mr.expires_at > now())
                        AND psi.permission_key = ANY($1::text[]))
           OR EXISTS (SELECT 1 FROM core_iam.membership_permission_grants g
                      LEFT JOIN core_iam.permission_set_items psi ON psi.set_id = g.set_id
                      WHERE g.membership_id = m.id AND (g.expires_at IS NULL OR g.expires_at > now())
                        AND (g.permission_key = ANY($1::text[]) OR psi.permission_key = ANY($1::text[])))
         )
         UNION ALL
         SELECT email, coalesce(nullif(name, ''), email) FROM core_iam.legacy_user_profiles
         WHERE user_type = 'super_admin' AND status = 'active'
         UNION ALL
         SELECT $2::text, 'IT team'
       ) e
       WHERE email IS NOT NULL AND email <> ''
       GROUP BY lower(email)
       ORDER BY max(name)`,
      [[...STOCK_VIEW_PERMISSIONS, "stock.change:approve"], SUPER_ADMIN_EMAIL]
    );
    return res.rows.slice(0, 200);
  });
}

// ─── Daily auto-send ──────────────────────────────────────────────────────────

async function readSchedule(): Promise<StockCardSchedule> {
  await ensureCoreDbReady();
  const row = await withSystemTx(async (client) => {
    const res = await client.query<{ payload: StockCardSchedule }>(
      `SELECT payload FROM core_platform.legacy_settings WHERE setting_key = $1`,
      [SCHEDULE_KEY]
    );
    return res.rows[0]?.payload;
  });
  return {
    enabled: Boolean(row?.enabled),
    recipients: Array.isArray(row?.recipients) ? row!.recipients : [],
    mode: STOCK_CARD_MODES.includes(row?.mode as StockCardMode) ? (row!.mode as StockCardMode) : "both",
    columns: normaliseStockCardColumns(row?.columns),
    updatedBy: row?.updatedBy,
    updatedAt: row?.updatedAt,
    lastSentDate: row?.lastSentDate,
    lastResult: row?.lastResult,
  };
}

async function writeSchedule(next: StockCardSchedule): Promise<void> {
  await withSystemTx(async (client) => {
    await client.query(
      `INSERT INTO core_platform.legacy_settings (setting_key, payload, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (setting_key) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()`,
      [SCHEDULE_KEY, JSON.stringify(next)]
    );
  });
}

export async function getStockCardSchedule(caller: LegacyCallerContext): Promise<StockCardSchedule & { canSend: boolean }> {
  assertStockViewer(caller);
  const canSend = canSendStockCard(caller);
  const s = await readSchedule();
  // Recipient addresses are only shown to people who can change them.
  return canSend ? { ...s, canSend } : { enabled: s.enabled, recipients: [], mode: s.mode, columns: s.columns, canSend };
}

export async function saveStockCardSchedule(
  caller: LegacyCallerContext,
  raw: { enabled?: unknown; recipients?: unknown; mode?: unknown; columns?: unknown }
): Promise<StockCardSchedule> {
  assertCanSend(caller);
  const current = await readSchedule();
  const recipients = parseRecipients(raw.recipients);
  const enabled = Boolean(raw.enabled);
  if (enabled && !recipients.length) throw new ValidationError("Add at least one recipient for the daily email.");
  const mode = String(raw.mode || current.mode) as StockCardMode;
  if (!STOCK_CARD_MODES.includes(mode)) throw new ValidationError("Mode must be qty, amount or both.");
  const columns = raw.columns === undefined ? current.columns : parseStockCardColumns(raw.columns);
  const next: StockCardSchedule = {
    ...current,
    enabled,
    recipients,
    mode,
    columns,
    updatedBy: callerLabel(caller),
    updatedAt: new Date().toISOString(),
  };
  await writeSchedule(next);
  return next;
}

function istDate(offsetDays = 0): string {
  const now = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

/** Cron: send yesterday's card (IST) once, if the daily email is on. */
export async function runScheduledStockCard(): Promise<{ status: string; date?: string }> {
  const schedule = await readSchedule();
  if (!schedule.enabled || !schedule.recipients.length) return { status: "off" };
  const date = istDate(-1);
  if (schedule.lastSentDate === date) return { status: "already_sent", date };
  const card = await generate({ fromDate: date, toDate: date, mode: schedule.mode, columns: schedule.columns }, "Daily schedule");
  const result = await mailCard(card, schedule.mode, schedule.recipients, { sender: "the daily schedule" });
  const sent = result.status === "SENT";
  await writeSchedule({
    ...schedule,
    lastSentDate: sent ? date : schedule.lastSentDate,
    lastResult: `${new Date().toISOString()} ${result.status}${result.error ? `: ${result.error}` : ""}`,
  });
  if (!sent) logger.warn("Stock daily card: scheduled send failed", { meta: { status: result.status, error: result.error } });
  return { status: result.status, date };
}
