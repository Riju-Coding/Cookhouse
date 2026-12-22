/**
 * Page mail module (ENG-0025): the reports a page email can attach. Each one checks who may
 * attach it, validates its settings, and builds the file plus the {{report_*}} values.
 * The list of reports per page lives in mail-pages.ts (browser-safe); the builders live here.
 */
import { z } from "zod";
import { ForbiddenError, ValidationError } from "@/src/core/errors/problem";
import type { MailAttachment } from "@/src/core/notify/mail.service";
import type { MailValues } from "@/src/core/notify/mail-template";
import { REPORT_PERIODS, mailReport, resolveReportPeriod, type StockCardReportParams } from "@/src/core/notify/mail-pages";
import { STOCK_VIEW_PERMISSIONS } from "@/src/modules/vendor-erp/stock-access";
import {
  STOCK_CARD_SEND_PERMISSIONS,
  generateStockCardReport,
  parseStockCardRequest,
  stockCardSummaryRows,
} from "@/src/modules/vendor-erp/stock-daily-card.service";
import { STOCK_CARD_DEFAULT_COLUMNS } from "@/src/modules/vendor-erp/stock-daily-card";

export interface PermissionView {
  has(key: string): boolean;
}

export interface GeneratedReport {
  attachments: MailAttachment[];
  values: MailValues;
  /** Key figures shown under the attachment in the dialog. */
  summary: Array<[string, string]>;
  /** The dates the report covers. */
  fromDate: string;
  toDate: string;
}

export interface MailReportGenerator<P = unknown> {
  key: string;
  /** May this person attach the report at all? */
  canUse(perms: PermissionView): boolean;
  /** May this person also send it to typed addresses (the report's own "send" right)? */
  canSendToAddresses(perms: PermissionView): boolean;
  defaultParams(perms: PermissionView): P;
  /**
   * Validates settings for this person. `forSchedule`: the period must move with the day
   * (a schedule with fixed dates would send the same file every day).
   */
  parse(raw: unknown, perms: PermissionView | null, opts: { forSchedule: boolean; today: string }): P;
  generate(params: P, opts: { today: string; generatedBy: string }): Promise<GeneratedReport>;
}

const anyOf = (perms: PermissionView, keys: readonly string[]) => keys.some((k) => perms.has(k));

const StockCardParamsSchema = z.object({
  period: z.enum(REPORT_PERIODS.map((p) => p.value) as [StockCardReportParams["period"], ...StockCardReportParams["period"][]]),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  mode: z.enum(["qty", "amount", "both"]),
  columns: z.array(z.string()).max(20).optional(),
});

function fmtDay(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
}

export function periodLabel(fromDate: string, toDate: string): string {
  return fromDate === toDate ? fmtDay(fromDate) : `${fmtDay(fromDate)} to ${fmtDay(toDate)}`;
}

const stockDayCard: MailReportGenerator<StockCardReportParams> = {
  key: "stock_day_card",
  canUse: (perms) => anyOf(perms, STOCK_VIEW_PERMISSIONS),
  canSendToAddresses: (perms) => anyOf(perms, STOCK_CARD_SEND_PERMISSIONS),
  defaultParams: (perms) => ({
    period: "YESTERDAY",
    mode: perms.has("stock.ledger:view") ? "both" : "qty",
    columns: [...STOCK_CARD_DEFAULT_COLUMNS],
  }),
  parse(raw, perms, { forSchedule, today }) {
    const p = StockCardParamsSchema.parse(raw);
    if (forSchedule && p.period === "CUSTOM") {
      throw new ValidationError("A schedule needs a moving period such as Yesterday or Last 7 days, not fixed dates.");
    }
    if (perms && p.mode !== "qty" && !perms.has("stock.ledger:view")) {
      throw new ForbiddenError("Amounts need the stock ledger permission; choose quantity only.", "MISSING_PERMISSION");
    }
    const range = resolveReportPeriod(p, today);
    // Same checks as the download: real dates, in order, at most 31 days, a value column.
    const req = parseStockCardRequest({ ...range, mode: p.mode, columns: p.columns });
    return {
      period: p.period,
      ...(p.period === "CUSTOM" ? { fromDate: req.fromDate, toDate: req.toDate } : {}),
      mode: req.mode,
      columns: req.columns,
    };
  },
  async generate(params, { today, generatedBy }) {
    const range = resolveReportPeriod(params, today);
    const req = parseStockCardRequest({ ...range, mode: params.mode, columns: params.columns });
    const card = await generateStockCardReport(req, generatedBy);
    const summary = stockCardSummaryRows(card.totals, req.mode);
    const days = card.days || 1;
    if (days > 1) summary.push(["Sheets", `Summary + one per day (${days} days)`]);
    return {
      attachments: [
        { filename: card.fileName, content: card.buffer, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
      ],
      values: {
        report_name: "Daily Stock Card",
        report_period: periodLabel(req.fromDate, req.toDate),
        report_summary: summary.map(([k, v]) => `- ${k}: **${v}**`).join("\n"),
      },
      summary,
      fromDate: req.fromDate,
      toDate: req.toDate,
    };
  },
};

const generators = new Map<string, MailReportGenerator<any>>([[stockDayCard.key, stockDayCard]]);

export function reportGenerator(key: string): MailReportGenerator<any> {
  const g = generators.get(key);
  if (!g || !mailReport(key)) throw new ValidationError(`Unknown report: ${key}`);
  return g;
}

/** Tests: swap a report's builder (the real stock card needs the whole stock dataset). */
export function setReportGeneratorForTest(key: string, g: MailReportGenerator<any> | null) {
  if (g) generators.set(key, g);
  else if (key === stockDayCard.key) generators.set(key, stockDayCard);
  else generators.delete(key);
}

