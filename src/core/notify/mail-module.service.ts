/**
 * Page mail module (ENG-0025): the email button any page can show.
 *
 * One flow everywhere: pick a report (or none) → To / CC / BCC → the template Mail Center
 * assigned, which the sender may edit → see the attachments → send now or schedule.
 *
 * - Mail Center → Page buttons decides which pages show it, each report's template, its
 *   default To / CC / BCC and whether it may be scheduled (platform.mail:manage).
 * - Sending needs platform.mail:send (or manage) and the report's own permission; people
 *   are limited to those the sender may see (mail-audience.ts). Typed addresses need
 *   platform.mail:manage or the report's send right (e.g. stock.report:export).
 * - A page email is ONE email (To, CC, BCC see the same message), so personal one-time
 *   links ({{set_password_link}}) are refused here; use Mail Center compose for those.
 * - A schedule is a mail automation: nothing is sent until an approver switches it on.
 */
import { z } from "zod";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { SqlClient, TenantContext } from "@/src/core/db/types";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { uuidv7 } from "@/src/core/security/crypto";
import { isValidEmail, MAX_RECIPIENTS, sendMail } from "@/src/core/notify/mail.service";
import { exampleValues, placeholdersIn, renderMail, REPORT_VARIABLE_KEYS, type MailValues } from "@/src/core/notify/mail-template";
import type { DirectoryPerson } from "@/src/core/notify/mail-audience";
import { MAIL_PAGES, mailPage, mailReport, resolveReportPeriod, type MailPageMeta, type ReportPeriod } from "@/src/core/notify/mail-pages";
import { periodLabel, reportGenerator, type GeneratedReport, type PermissionView } from "@/src/core/notify/mail-reports";
import {
  APP_NAME,
  DAILY_SEND_LIMIT,
  MAIL_MANAGE_PERMISSION,
  MAIL_SEND_PERMISSION,
  assertKnownPlaceholders,
  currentRelease,
  istDate,
  loadDirectory,
  loadTemplate,
  mailCapabilities,
  recipientValues,
  senderFor,
  sharedValues,
  visibleDirectory,
  type ReleaseInfo,
  type Sender,
} from "@/src/core/notify/mail-center.service";

const TESTING_KEYS = ["testing_link", "release_number", "release_title", "release_notes"];

// ─── Schemas ────────────────────────────────────────────────────────────────

const AddressSetSchema = z.object({
  userIds: z.array(z.string().uuid()).max(MAX_RECIPIENTS).default([]),
  emails: z.array(z.string().trim().toLowerCase()).max(MAX_RECIPIENTS).default([]),
});
export type AddressSet = z.infer<typeof AddressSetSchema>;

const RecipientsSchema = z.object({
  to: AddressSetSchema.default({}),
  cc: AddressSetSchema.default({}),
  bcc: AddressSetSchema.default({}),
});
type Recipients = z.infer<typeof RecipientsSchema>;
type Field = keyof Recipients;
const FIELDS: Field[] = ["to", "cc", "bcc"];

export const PageMailSchema = z.object({
  page: z.string().min(1).max(60),
  reportKey: z.string().max(60).optional(),
  params: z.unknown().optional(),
  templateId: z.string().uuid().optional(),
  subject: z.string().trim().min(1, "Add a subject.").max(300).refine((v) => !/[\r\n]/.test(v), "Keep the subject on one line."),
  body: z.string().trim().min(1, "The email has no text.").max(20000),
  recipients: RecipientsSchema,
});

export const PagePreviewSchema = z.object({
  page: z.string().min(1).max(60),
  reportKey: z.string().max(60).optional(),
  params: z.unknown().optional(),
  subject: z.string().max(300).default(""),
  body: z.string().max(20000).default(""),
  /** The first To person, so {{first_name}} shows as they will see it. */
  toUserId: z.string().uuid().optional(),
  toCount: z.number().int().min(0).max(MAX_RECIPIENTS).default(1),
});

export const PageScheduleSchema = PageMailSchema.extend({
  frequency: z.enum(["DAILY", "WEEKLY", "MONTHLY"]),
  weekday: z.number().int().min(1).max(7).optional(),
  monthDay: z.number().int().min(1).max(31).optional(),
});

export const PageSettingsSchema = z.object({
  pageKey: z.string().min(1).max(60),
  enabled: z.boolean(),
  templateId: z.string().uuid().nullable().optional(),
});

export const ReportSettingsSchema = z.object({
  reportKey: z.string().min(1).max(60),
  templateId: z.string().uuid(),
  recipients: RecipientsSchema,
  allowSchedule: z.boolean(),
});

// ─── Helpers ────────────────────────────────────────────────────────────────

function perms(ctx: TenantContext): PermissionView {
  return { has: (k) => ctx.permissions.has(k) };
}

function requirePage(key: string): MailPageMeta {
  const page = mailPage(key);
  if (!page) throw new NotFoundError(`Unknown page: ${key}`);
  return page;
}

type PageRow = { page_key: string; enabled: boolean; template_id: string | null };
type ReportRow = {
  report_key: string;
  template_id: string | null;
  to_user_ids: string[];
  to_emails: string[];
  cc_user_ids: string[];
  cc_emails: string[];
  bcc_user_ids: string[];
  bcc_emails: string[];
  allow_schedule: boolean;
};

async function pageRow(tx: SqlClient, key: string): Promise<PageRow | undefined> {
  return (await tx.query<PageRow>("SELECT page_key, enabled, template_id FROM core_platform.mail_page_settings WHERE page_key = $1", [key])).rows[0];
}

async function reportRow(tx: SqlClient, key: string): Promise<ReportRow | undefined> {
  return (await tx.query<ReportRow>("SELECT * FROM core_platform.mail_report_settings WHERE report_key = $1", [key])).rows[0];
}

function rowRecipients(r: ReportRow | undefined): Recipients {
  return {
    to: { userIds: r?.to_user_ids ?? [], emails: r?.to_emails ?? [] },
    cc: { userIds: r?.cc_user_ids ?? [], emails: r?.cc_emails ?? [] },
    bcc: { userIds: r?.bcc_user_ids ?? [], emails: r?.bcc_emails ?? [] },
  };
}

async function templateIdByKey(tx: SqlClient, systemKey: string): Promise<string | null> {
  return (await tx.query<{ id: string }>("SELECT id FROM core_platform.mail_templates WHERE system_key = $1 AND NOT archived", [systemKey])).rows[0]?.id ?? null;
}

/** The report's template: the one Mail Center assigned, else the built-in one. */
async function reportTemplateId(tx: SqlClient, reportKey: string, row?: ReportRow): Promise<string | null> {
  const meta = mailReport(reportKey);
  return row?.template_id ?? (meta ? await templateIdByKey(tx, meta.defaultTemplateKey) : null);
}

interface ReportChoice {
  key: string;
  params: unknown;
}

/** Checks the report belongs to the page and this person may attach it; returns its settings. */
function checkReport(ctx: TenantContext | null, page: MailPageMeta, reportKey: string | undefined, rawParams: unknown, forSchedule: boolean): ReportChoice | null {
  if (!reportKey) return null;
  if (!page.reports.includes(reportKey)) throw new ValidationError("That report is not available on this page.");
  const gen = reportGenerator(reportKey);
  if (ctx && !gen.canUse(perms(ctx))) throw new ForbiddenError("You do not have access to this report.", "MISSING_PERMISSION");
  return { key: reportKey, params: gen.parse(rawParams, ctx ? perms(ctx) : null, { forSchedule, today: istDate() }) };
}

function checkPlaceholders(subject: string, body: string, hasReport: boolean) {
  assertKnownPlaceholders(subject, body);
  const used = placeholdersIn(subject, body);
  if (used.includes("set_password_link")) {
    throw new ValidationError("{{set_password_link}} is personal to one person. Send onboarding emails from Mail Center → Compose.");
  }
  const reportKeys = used.filter((k) => (REPORT_VARIABLE_KEYS as readonly string[]).includes(k));
  if (!hasReport && reportKeys.length) {
    throw new ValidationError(`Choose a report, or remove ${reportKeys.map((k) => `{{${k}}}`).join(", ")} from the email.`);
  }
}

interface ResolvedAddresses {
  to: string[];
  cc: string[];
  bcc: string[];
  /** The only To person, if there is exactly one (fills {{first_name}} and the like). */
  toPerson: DirectoryPerson | null;
}

/**
 * Turns picked people and typed addresses into email addresses, checking each person is
 * one the sender may see. Addresses Mail Center set as the report's defaults are allowed
 * for everyone; other typed addresses need `allowTyped`.
 */
function resolveAddresses(
  input: Recipients,
  visible: DirectoryPerson[],
  opts: { allowTyped: boolean; presetEmails: Set<string> }
): ResolvedAddresses {
  const byId = new Map(visible.map((p) => [p.userId, p]));
  const byEmail = new Map(visible.map((p) => [p.email.toLowerCase(), p]));
  const seen = new Set<string>();
  const out: ResolvedAddresses = { to: [], cc: [], bcc: [], toPerson: null };
  const toPeople: DirectoryPerson[] = [];
  for (const field of FIELDS) {
    for (const id of input[field].userIds) {
      const p = byId.get(id);
      if (!p) throw new ForbiddenError("One of the chosen people is outside the people you can email.");
      const e = p.email.toLowerCase();
      if (seen.has(e)) continue;
      seen.add(e);
      out[field].push(p.email);
      if (field === "to") toPeople.push(p);
    }
    for (const raw of input[field].emails) {
      const e = raw.trim().toLowerCase();
      if (!e) continue;
      if (!isValidEmail(e)) throw new ValidationError(`"${e}" is not a valid email address.`);
      if (seen.has(e)) continue;
      const known = byEmail.get(e);
      if (!known && !opts.allowTyped && !opts.presetEmails.has(e)) {
        throw new ForbiddenError(`You can only send to people from the list, not to typed addresses such as ${e}.`);
      }
      seen.add(e);
      out[field].push(e);
      if (field === "to" && known) toPeople.push(known);
    }
  }
  if (!out.to.length) throw new ValidationError("Add at least one person in To.");
  const total = out.to.length + out.cc.length + out.bcc.length;
  if (total > MAX_RECIPIENTS) throw new ValidationError(`At most ${MAX_RECIPIENTS} addresses in one email (To, CC and BCC together); you have ${total}.`);
  out.toPerson = out.to.length === 1 && toPeople.length === 1 ? toPeople[0] : null;
  return out;
}

function presetEmails(row: ReportRow | undefined): Set<string> {
  return new Set([...(row?.to_emails ?? []), ...(row?.cc_emails ?? []), ...(row?.bcc_emails ?? [])].map((e) => e.toLowerCase()));
}

/** Values for an email many people read: a single To person's name, else "team". */
function audienceValues(toPerson: DirectoryPerson | null): MailValues {
  if (toPerson) return recipientValues(toPerson);
  return { name: "team", first_name: "team", email: "", organisation: "", role: "" };
}

// ─── Delivery (one email, To / CC / BCC, attachments) ───────────────────────

interface DeliverOneInput {
  tenantId: string | null;
  source: "PAGE" | "AUTOMATION";
  automationId?: string | null;
  templateId: string | null;
  pageKey: string | null;
  reportKey: string | null;
  subject: string;
  body: string;
  addresses: ResolvedAddresses;
  sender: Sender;
  release: ReleaseInfo | null;
  report: GeneratedReport | null;
}

export interface PageSendResult {
  status: "SENT" | "FAILED" | "NOT_CONFIGURED";
  batchId: string;
  recipients: number;
  attachments: string[];
  error?: string;
}

async function deliverOne(input: DeliverOneInput): Promise<PageSendResult> {
  const { addresses: a } = input;
  const total = a.to.length + a.cc.length + a.bcc.length;
  const values: MailValues = {
    ...sharedValues(input.sender, input.release),
    ...audienceValues(a.toPerson),
    ...(input.report?.values ?? {}),
  };
  const mail = renderMail(input.subject, input.body, values, {
    appName: APP_NAME,
    footer: `Sent by ${input.sender.name} (${input.sender.orgName}) through ${APP_NAME}.`,
  });
  const batchId = uuidv7();
  await withSystemTx((tx) =>
    tx.query(
      `INSERT INTO core_platform.mail_batches (id, tenant_id, source, automation_id, template_id, subject, sent_by, recipient_count, page_key, report_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [batchId, input.tenantId, input.source, input.automationId ?? null, input.templateId, mail.subject, input.sender.userId, total, input.pageKey, input.reportKey]
    )
  );
  const replyTo = input.sender.email && isValidEmail(input.sender.email) ? input.sender.email : undefined;
  const attachments = input.report?.attachments ?? [];
  let status: PageSendResult["status"] = "FAILED";
  let error: string | undefined;
  try {
    const res = await sendMail({
      to: a.to,
      cc: a.cc.length ? a.cc : undefined,
      bcc: a.bcc.length ? a.bcc : undefined,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      attachments: attachments.length ? attachments : undefined,
      purpose: input.reportKey ?? input.pageKey ?? "page_mail",
      tenantId: input.tenantId,
      requestedBy: input.sender.userId,
      replyTo,
      batchId,
    });
    status = res.status;
    error = res.error;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const sent = status === "SENT" ? total : 0;
  await withSystemTx((tx) =>
    tx.query("UPDATE core_platform.mail_batches SET sent_count = $2, failed_count = $3 WHERE id = $1", [batchId, sent, total - sent])
  );
  return { status, batchId, recipients: total, attachments: attachments.map((x) => x.filename), error };
}

// ─── Page data (for the button and its dialog) ──────────────────────────────

export async function getPageMail(ctx: TenantContext, pageKey: string, opts: { full: boolean }) {
  const page = requirePage(pageKey);
  const caps = mailCapabilities(ctx);
  return withSystemTx(async (tx) => {
    const row = await pageRow(tx, page.key);
    const enabled = Boolean(row?.enabled);
    const base = { page: { key: page.key, label: page.label }, enabled, canSend: caps.canSend };
    if (!enabled || !caps.canSend || !opts.full) return base;

    const p = perms(ctx);
    const { visible } = await visibleDirectory(tx, ctx);
    const visibleIds = new Set(visible.map((x) => x.userId));
    const reports = [];
    for (const key of page.reports) {
      const meta = mailReport(key);
      const gen = reportGenerator(key);
      if (!meta || !gen.canUse(p)) continue;
      const r = await reportRow(tx, key);
      const defaults = rowRecipients(r);
      for (const f of FIELDS) defaults[f].userIds = defaults[f].userIds.filter((id) => visibleIds.has(id));
      reports.push({
        key,
        label: meta.label,
        description: meta.description,
        form: meta.form,
        templateId: await reportTemplateId(tx, key, r),
        defaults,
        allowSchedule: r?.allow_schedule ?? true,
        canSendToAddresses: caps.canManage || gen.canSendToAddresses(p),
        defaultParams: gen.defaultParams(p),
        canSeeAmounts: p.has("stock.ledger:view"),
      });
    }
    const templates = (
      await tx.query<{ id: string; name: string; category: string; subject: string; body: string; system_key: string | null }>(
        `SELECT id, name, category, subject, body, system_key FROM core_platform.mail_templates
         WHERE NOT archived AND (tenant_id IS NULL OR tenant_id = $1)
         ORDER BY (category = 'REPORT') DESC, (system_key IS NULL), name`,
        [ctx.tenantId]
      )
    ).rows.map((t) => ({ id: t.id, name: t.name, category: t.category, subject: t.subject, body: t.body, systemKey: t.system_key }));
    return {
      ...base,
      today: istDate(),
      maxRecipients: MAX_RECIPIENTS,
      plain: {
        templateId: row?.template_id ?? (await templateIdByKey(tx, "general_notice")),
        canSendToAddresses: caps.canManage,
        allowSchedule: caps.canManage,
      },
      reports,
      templates,
      people: visible.map((x) => ({
        userId: x.userId,
        name: x.name,
        email: x.email,
        orgs: x.memberships.map((m) => ({ id: m.orgId, name: m.orgName, type: m.orgType, roles: m.roleNames })),
      })),
    };
  });
}

function requireSendOnPage(ctx: TenantContext) {
  if (!mailCapabilities(ctx).canSend) throw new ForbiddenError(`Missing required permission: ${MAIL_SEND_PERMISSION}`);
}

async function requireEnabledPage(tx: SqlClient, page: MailPageMeta) {
  const row = await pageRow(tx, page.key);
  if (!row?.enabled) throw new ForbiddenError(`Email is switched off on ${page.label}. Turn it on in Mail Center → Page buttons.`);
  return row;
}

/** The email as it will look, with example report figures (no file is built). */
export async function previewPageMail(ctx: TenantContext, raw: z.input<typeof PagePreviewSchema>) {
  requireSendOnPage(ctx);
  const input = PagePreviewSchema.parse(raw);
  const page = requirePage(input.page);
  return withSystemTx(async (tx) => {
    const { visible } = await visibleDirectory(tx, ctx);
    const person = input.toUserId && input.toCount === 1 ? visible.find((p) => p.userId === input.toUserId) ?? null : null;
    const sender = await senderFor(tx, ctx.userId, ctx.tenantId);
    const release = await currentRelease(tx);
    const values: MailValues = { ...exampleValues(), ...sharedValues(sender, release), ...audienceValues(person) };
    if (!release?.testingUrl) values.testing_link = "https://(testing-site-link)";
    if (input.reportKey && page.reports.includes(input.reportKey)) {
      values.report_name = mailReport(input.reportKey)?.label ?? values.report_name;
      try {
        const choice = checkReport(ctx, page, input.reportKey, input.params, false);
        const { fromDate, toDate } = resolveRange(choice);
        if (fromDate) values.report_period = periodLabel(fromDate, toDate);
      } catch {
        // Unfinished settings: keep the example period.
      }
      values.report_summary = "- (the report's key figures, filled in when it is built)";
    }
    return renderMail(input.subject, input.body, values, {
      appName: APP_NAME,
      footer: `Sent by ${sender.name} (${sender.orgName}) through ${APP_NAME}.`,
    });
  });
}

function resolveRange(choice: ReportChoice | null): { fromDate: string; toDate: string } {
  const p = choice?.params as { period?: ReportPeriod; fromDate?: string; toDate?: string } | undefined;
  if (!p?.period) return { fromDate: "", toDate: "" };
  return resolveReportPeriod({ period: p.period, fromDate: p.fromDate, toDate: p.toDate }, istDate());
}

/** Builds the report now: file name, size and key figures for the dialog. */
export async function buildPageReport(ctx: TenantContext, raw: { page: string; reportKey: string; params?: unknown }) {
  requireSendOnPage(ctx);
  const page = requirePage(raw.page);
  await withSystemTx((tx) => requireEnabledPage(tx, page));
  const choice = checkReport(ctx, page, raw.reportKey, raw.params, false)!;
  const sender = await withSystemTx((tx) => senderFor(tx, ctx.userId, ctx.tenantId));
  return reportGenerator(choice.key).generate(choice.params, { today: istDate(), generatedBy: sender.email ?? sender.name });
}

// ─── Send now ───────────────────────────────────────────────────────────────

export async function sendPageMail(ctx: TenantContext, raw: z.input<typeof PageMailSchema>): Promise<PageSendResult> {
  requireSendOnPage(ctx);
  const input = PageMailSchema.parse(raw);
  const page = requirePage(input.page);
  const choice = checkReport(ctx, page, input.reportKey, input.params, false);
  checkPlaceholders(input.subject, input.body, Boolean(choice));
  const p = perms(ctx);

  const prep = await withSystemTx(async (tx) => {
    await requireEnabledPage(tx, page);
    const row = choice ? await reportRow(tx, choice.key) : undefined;
    const { visible } = await visibleDirectory(tx, ctx);
    const allowTyped = ctx.permissions.has(MAIL_MANAGE_PERMISSION) || (choice ? reportGenerator(choice.key).canSendToAddresses(p) : false);
    const addresses = resolveAddresses(input.recipients, visible, { allowTyped, presetEmails: presetEmails(row) });
    const total = addresses.to.length + addresses.cc.length + addresses.bcc.length;
    if (!ctx.permissions.has(MAIL_MANAGE_PERMISSION)) {
      const today = Number(
        (
          await tx.query<{ n: string }>(
            `SELECT COALESCE(sum(recipient_count), 0) AS n FROM core_platform.mail_batches
             WHERE sent_by = $1 AND created_at > now() - interval '24 hours'`,
            [ctx.userId]
          )
        ).rows[0].n
      );
      if (today + total > DAILY_SEND_LIMIT) {
        throw new ValidationError(`You can send ${DAILY_SEND_LIMIT} emails in 24 hours; ${Math.max(0, DAILY_SEND_LIMIT - today)} are left.`);
      }
    }
    const template = input.templateId ? await loadTemplate(tx, ctx, input.templateId) : null;
    const usesTesting = placeholdersIn(input.subject, input.body).some((k) => TESTING_KEYS.includes(k));
    const release = usesTesting ? await currentRelease(tx) : null;
    if (usesTesting && !release?.testingUrl) throw new ConflictError("Nothing is on the Testing site yet, so the testing link would be empty.");
    const sender = await senderFor(tx, ctx.userId, ctx.tenantId);
    return { addresses, template, release, sender, total };
  });

  const report = choice
    ? await reportGenerator(choice.key).generate(choice.params, { today: istDate(), generatedBy: prep.sender.email ?? prep.sender.name })
    : null;
  const result = await deliverOne({
    tenantId: ctx.tenantId,
    source: "PAGE",
    templateId: prep.template?.id ?? null,
    pageKey: page.key,
    reportKey: choice?.key ?? null,
    subject: input.subject,
    body: input.body,
    addresses: prep.addresses,
    sender: prep.sender,
    release: prep.release,
    report,
  });
  await withSystemTx((tx) =>
    recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.page_sent",
      resourceType: "mail_batch",
      resourceId: result.batchId,
      diff: {
        page: page.key,
        report: choice?.key ?? null,
        period: report ? `${report.fromDate}..${report.toDate}` : null,
        to: prep.addresses.to.length,
        cc: prep.addresses.cc.length,
        bcc: prep.addresses.bcc.length,
        status: result.status,
      },
    })
  );
  return result;
}

// ─── Schedule (an automation that waits for approval) ───────────────────────

const FREQ_LABEL = { DAILY: "daily", WEEKLY: "weekly", MONTHLY: "monthly" } as const;

export async function schedulePageMail(ctx: TenantContext, raw: z.input<typeof PageScheduleSchema>) {
  requireSendOnPage(ctx);
  const input = PageScheduleSchema.parse(raw);
  const page = requirePage(input.page);
  const choice = checkReport(ctx, page, input.reportKey, input.params, true);
  checkPlaceholders(input.subject, input.body, Boolean(choice));
  const p = perms(ctx);
  const canManage = ctx.permissions.has(MAIL_MANAGE_PERMISSION);

  return withSystemTx(async (tx) => {
    await requireEnabledPage(tx, page);
    const row = choice ? await reportRow(tx, choice.key) : undefined;
    if (choice ? row?.allow_schedule === false : !canManage) {
      throw new ForbiddenError(
        choice ? "Scheduling is switched off for this report in Mail Center." : "Only mail administrators can schedule an email without a report."
      );
    }
    const { visible } = await visibleDirectory(tx, ctx);
    const allowTyped = canManage || (choice ? reportGenerator(choice.key).canSendToAddresses(p) : false);
    resolveAddresses(input.recipients, visible, { allowTyped, presetEmails: presetEmails(row) });

    // mail_automations needs a template: the one used, else the report's or the page's.
    const templateId =
      (input.templateId ? (await loadTemplate(tx, ctx, input.templateId)).id : null) ??
      (choice ? await reportTemplateId(tx, choice.key, row) : null) ??
      (await pageRow(tx, page.key))?.template_id ??
      (await templateIdByKey(tx, "general_notice"));
    if (!templateId) throw new ValidationError("Choose a template.");

    const sender = await senderFor(tx, ctx.userId, ctx.tenantId);
    const what = choice ? mailReport(choice.key)!.label : `${page.label} email`;
    let name = `${what} · ${FREQ_LABEL[input.frequency]} · ${sender.name}`.slice(0, 90);
    const taken = await tx.query("SELECT 1 FROM core_platform.mail_automations WHERE lower(name) = lower($1)", [name]);
    if (taken.rowCount) name = `${name} (${new Date().toISOString().slice(0, 16).replace("T", " ")})`;

    const id = uuidv7();
    const triggerConfig = {
      frequency: input.frequency,
      ...(input.frequency === "WEEKLY" ? { weekday: input.weekday ?? 1 } : {}),
      ...(input.frequency === "MONTHLY" ? { monthDay: input.monthDay ?? 1 } : {}),
    };
    const audience = { kind: "ADDRESSES", ...input.recipients };
    await tx.query(
      `INSERT INTO core_platform.mail_automations
         (id, name, trigger_type, trigger_config, template_id, audience, requested_by, page_key, report_key, report_params, mail_subject, mail_body)
       VALUES ($1, $2, 'SCHEDULE', $3::jsonb, $4, $5::jsonb, $6, $7, $8, $9::jsonb, $10, $11)`,
      [
        id,
        name,
        JSON.stringify(triggerConfig),
        templateId,
        JSON.stringify(audience),
        ctx.userId,
        page.key,
        choice?.key ?? null,
        choice ? JSON.stringify(choice.params) : null,
        input.subject,
        input.body,
      ]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.page_scheduled",
      resourceType: "mail_automation",
      resourceId: id,
      diff: { name, page: page.key, report: choice?.key ?? null, frequency: input.frequency, status: "PENDING_APPROVAL" },
    });
    return { id, name, status: "PENDING_APPROVAL" as const };
  });
}

/** An approved page schedule, run by the automation runner (mail-center.service). */
export async function runAddressedAutomation(a: {
  id: string;
  template_id: string;
  audience: unknown;
  requested_by: string | null;
  page_key: string | null;
  report_key: string | null;
  report_params: unknown;
  mail_subject: string | null;
  mail_body: string | null;
}): Promise<PageSendResult | null> {
  const recipients = RecipientsSchema.parse(a.audience);
  const prep = await withSystemTx(async (tx) => {
    const template = await loadTemplate(tx, null, a.template_id);
    const directory = await loadDirectory(tx);
    // Checked against the requester's reach when scheduled; people who left are skipped now.
    const known = new Set(directory.map((p) => p.userId));
    const filtered: Recipients = {
      to: { userIds: recipients.to.userIds.filter((id) => known.has(id)), emails: recipients.to.emails },
      cc: { userIds: recipients.cc.userIds.filter((id) => known.has(id)), emails: recipients.cc.emails },
      bcc: { userIds: recipients.bcc.userIds.filter((id) => known.has(id)), emails: recipients.bcc.emails },
    };
    if (!filtered.to.userIds.length && !filtered.to.emails.length) return null;
    const addresses = resolveAddresses(filtered, directory, { allowTyped: true, presetEmails: new Set() });
    const subject = a.mail_subject ?? template.subject;
    const body = a.mail_body ?? template.body;
    const usesTesting = placeholdersIn(subject, body).some((k) => TESTING_KEYS.includes(k));
    const release = usesTesting ? await currentRelease(tx) : null;
    // A page schedule goes out in the name of the person who set it up.
    const sender = await senderFor(tx, a.requested_by, null);
    return { template, addresses, subject, body, release, sender };
  });
  if (!prep) return null;
  const today = istDate();
  let report: GeneratedReport | null = null;
  if (a.report_key) {
    const gen = reportGenerator(a.report_key);
    report = await gen.generate(gen.parse(a.report_params, null, { forSchedule: true, today }), { today, generatedBy: "Scheduled email" });
  }
  return deliverOne({
    tenantId: null,
    source: "AUTOMATION",
    automationId: a.id,
    templateId: prep.template.id,
    pageKey: a.page_key,
    reportKey: a.report_key,
    subject: prep.subject,
    body: prep.body,
    addresses: prep.addresses,
    sender: prep.sender,
    release: prep.release,
    report,
  });
}

// ─── Mail Center → Page buttons ─────────────────────────────────────────────

function requireManage(ctx: TenantContext) {
  if (!ctx.permissions.has(MAIL_MANAGE_PERMISSION)) throw new ForbiddenError(`Missing required permission: ${MAIL_MANAGE_PERMISSION}`);
}

/** Every page and report with its settings, for the Page buttons tab. */
export async function getPageSettings(ctx: TenantContext) {
  requireManage(ctx);
  return withSystemTx(async (tx) => {
    const pages = [];
    for (const page of MAIL_PAGES) {
      const row = await pageRow(tx, page.key);
      const reports = [];
      for (const key of page.reports) {
        const meta = mailReport(key)!;
        const r = await reportRow(tx, key);
        reports.push({
          key,
          label: meta.label,
          description: meta.description,
          templateId: await reportTemplateId(tx, key, r),
          recipients: rowRecipients(r),
          allowSchedule: r?.allow_schedule ?? true,
        });
      }
      pages.push({ ...page, enabled: Boolean(row?.enabled), templateId: row?.template_id ?? null, reports });
    }
    return pages;
  });
}

async function assertPlatformTemplate(tx: SqlClient, id: string) {
  const t = await loadTemplate(tx, null, id);
  if (t.tenant_id !== null) throw new ValidationError("Pages use platform templates only, so every organisation sees the same one.");
  if (t.archived) throw new ValidationError("That template was removed.");
}

export async function savePageSettings(ctx: TenantContext, raw: z.input<typeof PageSettingsSchema>) {
  requireManage(ctx);
  const input = PageSettingsSchema.parse(raw);
  const page = requirePage(input.pageKey);
  await withSystemTx(async (tx) => {
    if (input.templateId) await assertPlatformTemplate(tx, input.templateId);
    await tx.query(
      `INSERT INTO core_platform.mail_page_settings (page_key, enabled, template_id, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (page_key) DO UPDATE SET enabled = EXCLUDED.enabled, template_id = EXCLUDED.template_id,
         updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [page.key, input.enabled, input.templateId ?? null, ctx.userId]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.page_settings_saved",
      resourceType: "mail_page",
      resourceId: page.key,
      diff: { enabled: input.enabled, templateId: input.templateId ?? null },
    });
  });
}

export async function saveReportSettings(ctx: TenantContext, raw: z.input<typeof ReportSettingsSchema>) {
  requireManage(ctx);
  const input = ReportSettingsSchema.parse(raw);
  if (!mailReport(input.reportKey)) throw new NotFoundError(`Unknown report: ${input.reportKey}`);
  const r = input.recipients;
  for (const f of FIELDS) for (const e of r[f].emails) if (!isValidEmail(e)) throw new ValidationError(`"${e}" is not a valid email address.`);
  await withSystemTx(async (tx) => {
    await assertPlatformTemplate(tx, input.templateId);
    const ids = [...new Set(FIELDS.flatMap((f) => r[f].userIds))];
    if (ids.length) {
      const found = (await tx.query<{ id: string }>("SELECT id FROM core_iam.users WHERE id = ANY($1::uuid[])", [ids])).rows.length;
      if (found !== ids.length) throw new ValidationError("One of the chosen people no longer exists.");
    }
    await tx.query(
      `INSERT INTO core_platform.mail_report_settings
         (report_key, template_id, to_user_ids, to_emails, cc_user_ids, cc_emails, bcc_user_ids, bcc_emails, allow_schedule, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
       ON CONFLICT (report_key) DO UPDATE SET template_id = EXCLUDED.template_id,
         to_user_ids = EXCLUDED.to_user_ids, to_emails = EXCLUDED.to_emails,
         cc_user_ids = EXCLUDED.cc_user_ids, cc_emails = EXCLUDED.cc_emails,
         bcc_user_ids = EXCLUDED.bcc_user_ids, bcc_emails = EXCLUDED.bcc_emails,
         allow_schedule = EXCLUDED.allow_schedule, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [input.reportKey, input.templateId, r.to.userIds, r.to.emails, r.cc.userIds, r.cc.emails, r.bcc.userIds, r.bcc.emails, input.allowSchedule, ctx.userId]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.report_settings_saved",
      resourceType: "mail_report",
      resourceId: input.reportKey,
      diff: {
        templateId: input.templateId,
        to: r.to.userIds.length + r.to.emails.length,
        cc: r.cc.userIds.length + r.cc.emails.length,
        bcc: r.bcc.userIds.length + r.bcc.emails.length,
        allowSchedule: input.allowSchedule,
      },
    });
  });
}
