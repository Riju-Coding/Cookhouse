/**
 * Page mail module (ENG-0025): which pages can show the email button and which reports each
 * page can attach. Safe for the browser (no server imports): the button, the Mail Center
 * settings tab and the server all read this one list.
 *
 * To add the button to a page:
 *   1. add the page here (and any reports it can attach; a report also needs a generator in
 *      mail-reports.ts),
 *   2. put <PageMailButton page="<key>" /> on the page,
 *   3. switch it on in Mail Center → Page buttons.
 */

export type StockCardMode = "qty" | "amount" | "both";

/** When a report covers: a fixed range, or one that moves with the day it is sent (schedules). */
export type ReportPeriod = "YESTERDAY" | "TODAY" | "LAST_7_DAYS" | "THIS_MONTH" | "LAST_MONTH" | "CUSTOM";

export const REPORT_PERIODS: ReadonlyArray<{ value: ReportPeriod; label: string; hint: string }> = [
  { value: "YESTERDAY", label: "Yesterday", hint: "The day before it is sent" },
  { value: "TODAY", label: "Today so far", hint: "The day it is sent" },
  { value: "LAST_7_DAYS", label: "Last 7 days", hint: "The 7 days up to yesterday" },
  { value: "THIS_MONTH", label: "This month so far", hint: "1st of the month to today" },
  { value: "LAST_MONTH", label: "Last month", hint: "The whole previous month" },
  { value: "CUSTOM", label: "Chosen dates", hint: "Fixed dates; cannot be scheduled" },
];

export interface MailReportMeta {
  key: string;
  page: string;
  label: string;
  description: string;
  /** Built-in template used until Mail Center assigns another. */
  defaultTemplateKey: string;
  /** Which settings form the dialog shows for this report. */
  form: "stock_card";
}

export interface MailPageMeta {
  key: string;
  label: string;
  path: string;
  description: string;
  reports: string[];
}

export const MAIL_REPORTS: readonly MailReportMeta[] = [
  {
    key: "stock_day_card",
    page: "stock-management",
    label: "Daily stock card",
    description: "Excel by category (GP): opening, purchase, consumption with breakup, closing; quantity, ₹ or both.",
    defaultTemplateKey: "stock_day_card",
    form: "stock_card",
  },
];

export const MAIL_PAGES: readonly MailPageMeta[] = [
  {
    key: "stock-management",
    label: "Stock Management",
    path: "/admin/stock-management",
    description: "Email stock reports such as the daily stock card.",
    reports: ["stock_day_card"],
  },
  {
    key: "inhouse-devops-pm",
    label: "DevOps",
    path: "/admin/inhouse-devops-pm",
    description: "Email testers and the team from the release pipeline.",
    reports: [],
  },
];

export function mailPage(key: string): MailPageMeta | undefined {
  return MAIL_PAGES.find((p) => p.key === key);
}

export function mailReport(key: string): MailReportMeta | undefined {
  return MAIL_REPORTS.find((r) => r.key === key);
}

/** Stock card settings for one email or schedule. */
export interface StockCardReportParams {
  period: ReportPeriod;
  /** Only for CUSTOM. */
  fromDate?: string;
  toDate?: string;
  mode: StockCardMode;
  columns: string[];
}

function shiftIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The dates a period covers, counted from `today` (an IST yyyy-mm-dd). */
export function resolveReportPeriod(
  p: { period: ReportPeriod; fromDate?: string; toDate?: string },
  today: string
): { fromDate: string; toDate: string } {
  switch (p.period) {
    case "TODAY":
      return { fromDate: today, toDate: today };
    case "YESTERDAY": {
      const y = shiftIso(today, -1);
      return { fromDate: y, toDate: y };
    }
    case "LAST_7_DAYS":
      return { fromDate: shiftIso(today, -7), toDate: shiftIso(today, -1) };
    case "THIS_MONTH":
      return { fromDate: `${today.slice(0, 8)}01`, toDate: today };
    case "LAST_MONTH": {
      const lastDay = shiftIso(`${today.slice(0, 8)}01`, -1);
      return { fromDate: `${lastDay.slice(0, 8)}01`, toDate: lastDay };
    }
    case "CUSTOM":
      return { fromDate: p.fromDate ?? "", toDate: p.toDate || p.fromDate || "" };
  }
}
