import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { OrgType, TenantContext } from "@/src/core/db/types";
import { ensureSystemRolesSeeded, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import { createUserAccount, grantOrgMembership } from "@/src/core/iam/auth.service";
import { uuidv7 } from "@/src/core/security/crypto";
import { setMailTransportForTest } from "@/src/core/notify/mail.service";
import { resolveReportPeriod } from "@/src/core/notify/mail-pages";
import { periodLabel, reportGenerator, setReportGeneratorForTest } from "@/src/core/notify/mail-reports";
import { decideAutomation, getMailCenter, runScheduledMailAutomations, saveAutomation } from "@/src/core/notify/mail-center.service";
import {
  getPageMail,
  previewPageMail,
  savePageSettings,
  saveReportSettings,
  schedulePageMail,
  sendPageMail,
} from "@/src/core/notify/mail-module.service";

describe("Report periods", () => {
  it("moves with the day it is sent", () => {
    const today = "2027-01-01";
    expect(resolveReportPeriod({ period: "YESTERDAY" }, today)).toEqual({ fromDate: "2026-12-31", toDate: "2026-12-31" });
    expect(resolveReportPeriod({ period: "TODAY" }, today)).toEqual({ fromDate: today, toDate: today });
    expect(resolveReportPeriod({ period: "LAST_7_DAYS" }, today)).toEqual({ fromDate: "2026-12-25", toDate: "2026-12-31" });
    expect(resolveReportPeriod({ period: "THIS_MONTH" }, "2026-12-22")).toEqual({ fromDate: "2026-12-01", toDate: "2026-12-22" });
    expect(resolveReportPeriod({ period: "LAST_MONTH" }, today)).toEqual({ fromDate: "2026-12-01", toDate: "2026-12-31" });
    expect(resolveReportPeriod({ period: "CUSTOM", fromDate: "2026-12-10" }, today)).toEqual({ fromDate: "2026-12-10", toDate: "2026-12-10" });
    expect(periodLabel("2026-12-21", "2026-12-21")).toBe("21 Dec 2026");
    expect(periodLabel("2026-12-10", "2026-12-16")).toBe("10 Dec 2026 to 16 Dec 2026");
  });
});

type Out = { to: string[]; cc: string[]; bcc: string[]; subject: string; html: string; text: string; replyTo?: string; files: string[] };
const outbox: Out[] = [];
const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []);

function ctxFor(tenantId: string, userId: string, orgType: OrgType, permissions: string[]): TenantContext {
  return { tenantId, userId, orgType, membershipId: uuidv7(), roleSlugs: [], permissions: new Set(permissions), scopedLocationIds: [], traceId: "t-mm" };
}

const STOCK_CARD = { period: "CUSTOM", fromDate: "2026-12-21", toDate: "2026-12-21", mode: "both", columns: ["category", "opening", "closing"] };

describe("Page mail module on the database", () => {
  let admin: TenantContext;
  let vendorMgr: TenantContext;
  let storeKeeper: TenantContext;
  let clientAdmin: TenantContext;
  const ids: Record<string, string> = {};
  let built = 0;

  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    for (const k of ["VERCEL_URL", "VERCEL_ENV", "VERCEL_PROJECT_PRODUCTION_URL"]) delete process.env[k];
    process.env.INHOUSE_APP_URL = "https://cookhouse.test";
    process.env.INHOUSE_SMTP_HOST = "smtp.example.com";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();
    setMailTransportForTest(async (_server, msg) => {
      outbox.push({
        to: list(msg.to),
        cc: list(msg.cc),
        bcc: list(msg.bcc),
        subject: String(msg.subject),
        html: String(msg.html),
        text: String(msg.text),
        replyTo: msg.replyTo ? String(msg.replyTo) : undefined,
        files: (msg.attachments ?? []).map((a: any) => String(a.filename)),
      });
      return { messageId: `<${outbox.length}@test>` };
    });
    // The real stock card reads the whole stock ledger; keep its checks, fake the file.
    const real = reportGenerator("stock_day_card");
    setReportGeneratorForTest("stock_day_card", {
      ...real,
      async generate(params: any, opts: { today: string }) {
        built++;
        const { fromDate, toDate } = resolveReportPeriod(params, opts.today);
        return {
          attachments: [{ filename: `Stock_Card_${fromDate}.xlsx`, content: Buffer.from("xlsx"), contentType: "application/octet-stream" }],
          values: { report_name: "Daily Stock Card", report_period: periodLabel(fromDate, toDate), report_summary: "- Items: **412**" },
          summary: [["Items", "412"]],
          fromDate,
          toDate,
        };
      },
    });

    const op = await provisionOrganization(null, { orgType: "PLATFORM_OPERATOR", legalName: "INhouseFM", displayName: "INhouseFM", slug: "mm-op" });
    const vendor = await provisionOrganization(null, { orgType: "VENDOR", legalName: "Cookhouse", displayName: "Cookhouse", slug: "mm-vendor" });
    const srf = await provisionOrganization(null, { orgType: "CLIENT", legalName: "SRF", displayName: "SRF", slug: "mm-srf" });
    const other = await provisionOrganization(null, { orgType: "CLIENT", legalName: "Other Co", displayName: "Other Co", slug: "mm-other" });
    Object.assign(ids, { op: op.id, vendor: vendor.id, srf: srf.id, other: other.id });
    await withSystemTx(async (tx) => {
      await tx.query("UPDATE core_tenancy.organizations SET legacy_fs_id = 'v-cookhouse' WHERE id = $1", [vendor.id]);
      await tx.query(`UPDATE core_tenancy.organizations SET legacy_profile = '{"vendorIds": ["v-cookhouse"]}'::jsonb WHERE id = $1`, [srf.id]);
    });
    const mk = async (key: string, email: string, name: string, tenantId: string, role: string) => {
      const u = await createUserAccount({ email, fullName: name, password: "Saffron-Kitchen-48-Store" });
      await grantOrgMembership(null, { userId: u.id, tenantId, roleSlugs: [role] });
      ids[key] = u.id;
    };
    await mk("admin", "it@inhouse.test", "IT Team", op.id, "platform_super_admin");
    await mk("dev", "headdev@inhouse.test", "Head Dev", op.id, "internal_lead_developer");
    await mk("mgr", "mgr@cookhouse.test", "Kitchen Manager", vendor.id, "vendor_kitchen_manager");
    await mk("store", "store@cookhouse.test", "Store Keeper", vendor.id, "vendor_site_supervisor");
    await mk("cook", "cook@cookhouse.test", "Ravi Cook", vendor.id, "vendor_site_supervisor");
    await mk("srfAdmin", "admin@srf.test", "SRF Admin", srf.id, "client_corp_admin");
    await mk("otherAdmin", "admin@other.test", "Other Admin", other.id, "client_corp_admin");

    admin = ctxFor(op.id, ids.admin, "PLATFORM_OPERATOR", ["platform.mail:manage", "platform.mail:send", "platform.mail:approve"]);
    // Sends stock cards (export right): may type addresses, sees amounts.
    vendorMgr = ctxFor(vendor.id, ids.mgr, "VENDOR", ["platform.mail:send", "stock.issue:view", "stock.ledger:view", "stock.report:export"]);
    // Sees stock in quantity only, no export right.
    storeKeeper = ctxFor(vendor.id, ids.store, "VENDOR", ["platform.mail:send", "stock.issue:view"]);
    clientAdmin = ctxFor(srf.id, ids.srfAdmin, "CLIENT", ["platform.mail:send"]);
  });

  beforeEach(() => {
    outbox.length = 0;
  });

  afterAll(async () => {
    setReportGeneratorForTest("stock_day_card", null);
    setMailTransportForTest(null);
    for (const k of ["INHOUSE_SMTP_HOST", "INHOUSE_APP_URL"]) delete process.env[k];
    resetEnvCacheForTest();
    await closeDbPools();
  });

  const stockTemplate = async () => (await getMailCenter(admin)).templates.find((t) => t.systemKey === "stock_day_card")!;

  it("shows the button on Stock Management with the stock card and its report template", async () => {
    const page = (await getPageMail(vendorMgr, "stock-management", { full: true })) as any;
    expect(page.enabled).toBe(true);
    expect(page.reports.map((r: any) => r.key)).toEqual(["stock_day_card"]);
    const t = await stockTemplate();
    expect(t.category).toBe("REPORT");
    expect(page.reports[0].templateId).toBe(t.id);
    expect(page.reports[0].canSendToAddresses).toBe(true);
    expect(page.people.map((p: any) => p.name).sort()).toEqual(["Kitchen Manager", "Ravi Cook", "SRF Admin", "Store Keeper"]);
    // No stock access: no report to attach.
    expect(((await getPageMail(clientAdmin, "stock-management", { full: true })) as any).reports).toEqual([]);
    // No send permission: the button stays hidden and nothing else is returned.
    const cook = ctxFor(ids.vendor, ids.cook, "VENDOR", ["stock.issue:view"]);
    expect(await getPageMail(cook, "stock-management", { full: true })).toEqual({
      page: { key: "stock-management", label: "Stock Management" },
      enabled: true,
      canSend: false,
    });
  });

  it("sends ONE email to To, CC and BCC with the report attached and the template filled", async () => {
    const t = await stockTemplate();
    const r = await sendPageMail(vendorMgr, {
      page: "stock-management",
      reportKey: "stock_day_card",
      params: STOCK_CARD,
      templateId: t.id,
      subject: t.subject,
      body: `${t.body}\n\nPlease check the paneer closing.`,
      recipients: { to: { userIds: [ids.cook] }, cc: { userIds: [ids.srfAdmin] }, bcc: { emails: ["owner@cookhouse.test"] } },
    });
    expect(r).toMatchObject({ status: "SENT", recipients: 3, attachments: ["Stock_Card_2026-12-21.xlsx"] });
    expect(outbox).toHaveLength(1);
    const mail = outbox[0];
    expect(mail).toMatchObject({ to: ["cook@cookhouse.test"], cc: ["admin@srf.test"], bcc: ["owner@cookhouse.test"], replyTo: "mgr@cookhouse.test" });
    expect(mail.files).toEqual(["Stock_Card_2026-12-21.xlsx"]);
    expect(mail.subject).toBe("Daily Stock Card · 21 Dec 2026");
    expect(mail.text).toContain("Hello,");
    expect(mail.text).toContain("Items: 412");
    expect(mail.text).toContain("Please check the paneer closing.");
    expect(mail.html).toContain("<strong>412</strong>");
    const batch = await withSystemTx((tx) =>
      tx.query("SELECT source, page_key, report_key, recipient_count, sent_count FROM core_platform.mail_batches WHERE id = $1", [r.batchId])
    );
    expect(batch.rows[0]).toEqual({ source: "PAGE", page_key: "stock-management", report_key: "stock_day_card", recipient_count: 3, sent_count: 3 });
  });

  it("refuses what the sender may not do", async () => {
    const base = { page: "stock-management", subject: "Card", body: "See attached." };
    const card = { ...base, reportKey: "stock_day_card", params: STOCK_CARD };
    // Someone outside their reach.
    await expect(sendPageMail(vendorMgr, { ...card, recipients: { to: { userIds: [ids.otherAdmin] } } })).rejects.toThrow(/outside the people/);
    // Typed addresses need the report's send right (or mail admin).
    await expect(sendPageMail(storeKeeper, { ...card, params: { ...STOCK_CARD, mode: "qty" }, recipients: { to: { emails: ["x@outside.test"] } } })).rejects.toThrow(
      /typed addresses/
    );
    // Amounts need the ledger permission.
    await expect(sendPageMail(storeKeeper, { ...card, recipients: { to: { userIds: [ids.cook] } } })).rejects.toThrow(/stock ledger/);
    // A report from another page, a report without access.
    await expect(sendPageMail(clientAdmin, { ...card, recipients: { to: { userIds: [ids.mgr] } } })).rejects.toThrow(/access to this report/);
    // Personal one-time links do not belong in a shared email; report placeholders need a report.
    await expect(sendPageMail(vendorMgr, { ...base, body: "{{set_password_link}}", recipients: { to: { userIds: [ids.cook] } } })).rejects.toThrow(/personal/);
    await expect(sendPageMail(vendorMgr, { ...base, body: "{{report_summary}}", recipients: { to: { userIds: [ids.cook] } } })).rejects.toThrow(/Choose a report/);
    // Nobody in To.
    await expect(sendPageMail(vendorMgr, { ...card, recipients: { cc: { userIds: [ids.cook] } } })).rejects.toThrow(/in To/);
    // A page switched off in Mail Center.
    await savePageSettings(admin, { pageKey: "stock-management", enabled: false });
    await expect(sendPageMail(vendorMgr, { ...card, recipients: { to: { userIds: [ids.cook] } } })).rejects.toThrow(/switched off/);
    expect(((await getPageMail(vendorMgr, "stock-management", { full: true })) as any).enabled).toBe(false);
    await savePageSettings(admin, { pageKey: "stock-management", enabled: true });
    expect(outbox).toHaveLength(0);
  });

  it("uses the defaults Mail Center sets: template, To / CC / BCC, preset addresses for every sender", async () => {
    const t = await stockTemplate();
    await expect(
      saveReportSettings(vendorMgr, { reportKey: "stock_day_card", templateId: t.id, recipients: {}, allowSchedule: true } as any)
    ).rejects.toThrow(/platform.mail:manage/);
    await saveReportSettings(admin, {
      reportKey: "stock_day_card",
      templateId: t.id,
      recipients: { to: { userIds: [ids.mgr] }, cc: { emails: ["owner@cookhouse.test"] }, bcc: { userIds: [ids.otherAdmin] } },
      allowSchedule: true,
    });
    const page = (await getPageMail(storeKeeper, "stock-management", { full: true })) as any;
    // Other Co is outside the store keeper's reach, so that default is not offered to them.
    expect(page.reports[0].defaults).toEqual({
      to: { userIds: [ids.mgr], emails: [] },
      cc: { userIds: [], emails: ["owner@cookhouse.test"] },
      bcc: { userIds: [], emails: [] },
    });
    const r = await sendPageMail(storeKeeper, {
      page: "stock-management",
      reportKey: "stock_day_card",
      params: { ...STOCK_CARD, mode: "qty" },
      subject: t.subject,
      body: t.body,
      recipients: { to: { userIds: [ids.mgr] }, cc: { emails: ["owner@cookhouse.test"] } },
    });
    expect(r.status).toBe("SENT");
    expect(outbox[0]).toMatchObject({ to: ["mgr@cookhouse.test"], cc: ["owner@cookhouse.test"] });
    const preview = await previewPageMail(storeKeeper, { page: "stock-management", reportKey: "stock_day_card", params: STOCK_CARD, subject: t.subject, body: t.body });
    expect(preview.subject).toBe("Daily stock card · 21 Dec 2026");
  });

  it("schedules wait for approval, send once a day with a fresh report, and are changed only from their page", async () => {
    const t = await stockTemplate();
    const mail = {
      page: "stock-management",
      reportKey: "stock_day_card",
      templateId: t.id,
      subject: t.subject,
      body: t.body,
      recipients: { to: { userIds: [ids.cook] }, cc: { userIds: [ids.srfAdmin] } },
      frequency: "DAILY" as const,
    };
    await expect(schedulePageMail(vendorMgr, { ...mail, params: STOCK_CARD })).rejects.toThrow(/moving period/);
    const s = await schedulePageMail(vendorMgr, { ...mail, params: { ...STOCK_CARD, period: "YESTERDAY" } });
    expect(s.status).toBe("PENDING_APPROVAL");
    expect(s.name).toBe("Daily stock card · daily · Kitchen Manager");

    built = 0;
    await runScheduledMailAutomations();
    expect(outbox).toHaveLength(0);
    expect(built).toBe(0);

    await decideAutomation(admin, { id: s.id, decision: "APPROVE" });
    const run = await runScheduledMailAutomations();
    expect(run.ran.find((x) => x.name === s.name)?.status).toBe("SENT");
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: ["cook@cookhouse.test"], cc: ["admin@srf.test"], replyTo: "mgr@cookhouse.test" });
    expect(outbox[0].files[0]).toMatch(/^Stock_Card_\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(built).toBe(1);

    // Same day again: nothing more.
    await runScheduledMailAutomations();
    expect(outbox).toHaveLength(1);

    await expect(
      saveAutomation(admin, { id: s.id, name: s.name, triggerType: "SCHEDULE", triggerConfig: { frequency: "DAILY" }, templateId: t.id, audience: { kind: "TESTERS" } })
    ).rejects.toThrow(/page's email button/);

    // Mail Center can switch scheduling off for a report.
    await saveReportSettings(admin, { reportKey: "stock_day_card", templateId: t.id, recipients: {}, allowSchedule: false } as any);
    await expect(schedulePageMail(vendorMgr, { ...mail, params: { ...STOCK_CARD, period: "YESTERDAY" } })).rejects.toThrow(/switched off/);
  });

  it("DevOps sends a plain email with its own template and no report", async () => {
    const page = (await getPageMail(admin, "inhouse-devops-pm", { full: true })) as any;
    expect(page.enabled).toBe(true);
    expect(page.reports).toEqual([]);
    const invite = (await getMailCenter(admin)).templates.find((x) => x.systemKey === "tester_invite")!;
    expect(page.plain.templateId).toBe(invite.id);
    const r = await sendPageMail(admin, {
      page: "inhouse-devops-pm",
      subject: "Standup moved",
      body: "Hello {{first_name}},\n\nStandup is at 11 today.",
      recipients: { to: { userIds: [ids.dev] } },
    });
    expect(r).toMatchObject({ status: "SENT", recipients: 1, attachments: [] });
    expect(outbox[0].text).toContain("Hello Head,");
  });
});
