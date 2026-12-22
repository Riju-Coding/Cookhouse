/**
 * Mail Center: compose and send email to the people you may see, templates, saved recipient
 * lists, and automations that send on an event (new user, testing round) or a schedule.
 *
 * - Visibility (who you can email) is mail-audience.ts, applied on the server to every list,
 *   preview and send.
 * - platform.mail:send  compose and send, organisation templates and lists.
 *   platform.mail:manage platform templates, automations, servers, any address.
 *   platform.mail:approve switch automations on. Nothing automated sends until approved, and
 *   any change to an automation sends it back for approval.
 * - Every email is personalised per recipient and written to the delivery log under one batch.
 * - Onboarding emails carry a one-time "choose your password" link that only the recipient gets.
 */
import { z } from "zod";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { OrgType, SqlClient, TenantContext } from "@/src/core/db/types";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { uuidv7 } from "@/src/core/security/crypto";
import { logger } from "@/src/core/observability/logger";
import { appBaseUrl, issueOnboardingLink } from "@/src/core/iam/password-reset.service";
import { isValidEmail, sendMail } from "@/src/core/notify/mail.service";
import {
  MAIL_VARIABLES,
  exampleValues,
  placeholdersIn,
  renderMail,
  unknownPlaceholders,
  type MailValues,
} from "@/src/core/notify/mail-template";
import {
  visiblePeople,
  type DirectoryMembership,
  type DirectoryPerson,
  type MailViewer,
  type VendorClientLinks,
} from "@/src/core/notify/mail-audience";

export const MAIL_SEND_PERMISSION = "platform.mail:send";
export const MAIL_MANAGE_PERMISSION = "platform.mail:manage";
export const MAIL_APPROVE_PERMISSION = "platform.mail:approve";
const TESTER_PERMISSION = "devops.release:test";

export const APP_NAME = "Cookhouse Admin";
/** Recipients in one send. Each email is sent one by one so it can be personalised. */
export const MAX_RECIPIENTS_PER_SEND = 100;
/** Emails one person without platform.mail:manage may send in 24 hours. */
export const DAILY_SEND_LIMIT = 300;
const SEND_CONCURRENCY = 4;

// ─── Permissions ────────────────────────────────────────────────────────────

export function mailCapabilities(ctx: TenantContext) {
  const canManage = ctx.permissions.has(MAIL_MANAGE_PERMISSION);
  return {
    canSend: canManage || ctx.permissions.has(MAIL_SEND_PERMISSION),
    canManage,
    canApprove: ctx.permissions.has(MAIL_APPROVE_PERMISSION),
  };
}

function requireSend(ctx: TenantContext) {
  if (!mailCapabilities(ctx).canSend) throw new ForbiddenError(`Missing required permission: ${MAIL_SEND_PERMISSION}`);
}
function requireManage(ctx: TenantContext) {
  if (!ctx.permissions.has(MAIL_MANAGE_PERMISSION)) throw new ForbiddenError(`Missing required permission: ${MAIL_MANAGE_PERMISSION}`);
}
function requireApprove(ctx: TenantContext) {
  if (!ctx.permissions.has(MAIL_APPROVE_PERMISSION)) throw new ForbiddenError(`Missing required permission: ${MAIL_APPROVE_PERMISSION}`);
}

// ─── Directory and visibility ───────────────────────────────────────────────

type OrgRow = {
  id: string;
  legacy_fs_id: string | null;
};

function asIdList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === "string") {
    try {
      return asIdList(JSON.parse(raw));
    } catch {
      return [];
    }
  }
  return [];
}

/** Every person with an email and an active membership, with their roles and companies. */
export async function loadDirectory(tx: SqlClient): Promise<DirectoryPerson[]> {
  const orgs = (await tx.query<OrgRow>("SELECT id, legacy_fs_id FROM core_tenancy.organizations")).rows;
  const orgByAnyId = new Map<string, string>();
  for (const o of orgs) {
    orgByAnyId.set(o.id, o.id);
    if (o.legacy_fs_id) orgByAnyId.set(o.legacy_fs_id, o.id);
  }
  const rows = (
    await tx.query<{
      user_id: string;
      email: string;
      full_name: string;
      status: string;
      last_login_at: Date | null;
      membership_id: string;
      org_id: string;
      org_name: string;
      org_type: OrgType;
      roles: string[];
      role_names: string[];
      company_ids: unknown;
    }>(
      `SELECT u.id AS user_id, u.email, u.full_name, u.status, u.last_login_at, m.id AS membership_id,
              o.id AS org_id, o.display_name AS org_name, o.org_type::text AS org_type,
              COALESCE(array_agg(DISTINCT r.slug) FILTER (WHERE r.slug IS NOT NULL), '{}') AS roles,
              COALESCE(array_agg(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS role_names,
              (SELECT p.company_ids FROM core_iam.legacy_user_profiles p WHERE p.core_user_id = u.id LIMIT 1) AS company_ids
       FROM core_iam.org_memberships m
       JOIN core_iam.users u ON u.id = m.user_id
       JOIN core_tenancy.organizations o ON o.id = m.tenant_id
       LEFT JOIN core_iam.membership_roles mr ON mr.membership_id = m.id
       LEFT JOIN core_iam.roles r ON r.id = mr.role_id
       WHERE m.status = 'ACTIVE' AND o.status = 'ACTIVE' AND u.email IS NOT NULL AND u.status IN ('ACTIVE', 'INVITED')
       GROUP BY u.id, m.id, o.id
       ORDER BY u.full_name`
    )
  ).rows;
  const testerMemberships = new Set(
    (
      await tx.query<{ membership_id: string }>(
        `WITH ar AS (
           SELECT membership_id, role_id FROM core_iam.membership_roles WHERE expires_at IS NULL OR expires_at > now()
         ), g AS (
           SELECT membership_id, permission_key, set_id FROM core_iam.membership_permission_grants
           WHERE expires_at IS NULL OR expires_at > now()
         )
         SELECT ar.membership_id FROM ar JOIN core_iam.role_permissions rp ON rp.role_id = ar.role_id WHERE rp.permission_key = $1
         UNION
         SELECT ar.membership_id FROM ar JOIN core_iam.role_permission_sets rps ON rps.role_id = ar.role_id
           JOIN core_iam.permission_set_items psi ON psi.set_id = rps.set_id WHERE psi.permission_key = $1
         UNION
         SELECT membership_id FROM g WHERE permission_key = $1
         UNION
         SELECT g.membership_id FROM g JOIN core_iam.permission_set_items psi ON psi.set_id = g.set_id WHERE psi.permission_key = $1`,
        [TESTER_PERMISSION]
      )
    ).rows.map((r) => r.membership_id)
  );

  const people = new Map<string, DirectoryPerson>();
  for (const r of rows) {
    let p = people.get(r.user_id);
    if (!p) {
      p = {
        userId: r.user_id,
        email: r.email,
        name: r.full_name,
        status: r.status,
        lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : null,
        memberships: [],
        isTester: false,
      };
      people.set(r.user_id, p);
    }
    const companyOrgIds = asIdList(r.company_ids)
      .map((id) => orgByAnyId.get(id))
      .filter((id): id is string => Boolean(id));
    const m: DirectoryMembership = {
      orgId: r.org_id,
      orgName: r.org_name,
      orgType: r.org_type,
      roles: r.roles,
      roleNames: r.role_names,
      companyOrgIds: r.org_type === "VENDOR" ? [...new Set(companyOrgIds)] : [],
    };
    p.memberships.push(m);
    if (testerMemberships.has(r.membership_id)) p.isTester = true;
  }
  return [...people.values()];
}

/** Which client companies each vendor is assigned to (company records, contracts). */
export async function loadVendorClientLinks(tx: SqlClient): Promise<VendorClientLinks> {
  const rows = (
    await tx.query<{ vendor_id: string; client_id: string }>(
      `SELECT v.id AS vendor_id, c.id AS client_id
       FROM core_tenancy.organizations c
       CROSS JOIN LATERAL jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(c.legacy_profile -> 'vendorIds') = 'array' THEN c.legacy_profile -> 'vendorIds' ELSE '[]'::jsonb END
       ) AS vid(value)
       JOIN core_tenancy.organizations v ON v.org_type = 'VENDOR' AND (v.legacy_fs_id = vid.value OR v.id::text = vid.value)
       WHERE c.org_type = 'CLIENT'
       UNION
       SELECT vendor_org_id, client_org_id FROM core_tenancy.vendor_client_contracts WHERE status = 'ACTIVE'
       UNION
       SELECT v.id, c.id FROM erp_vendor.legacy_vendor_contracts k
       JOIN core_tenancy.organizations v ON v.org_type = 'VENDOR' AND v.legacy_fs_id = k.vendor_id
       JOIN core_tenancy.organizations c ON c.org_type = 'CLIENT' AND c.legacy_fs_id = k.company_id
       WHERE lower(coalesce(k.status, '')) = 'active'`
    )
  ).rows;
  const links: VendorClientLinks = new Map();
  for (const r of rows) {
    if (!links.has(r.vendor_id)) links.set(r.vendor_id, new Set());
    links.get(r.vendor_id)!.add(r.client_id);
  }
  return links;
}

export function viewerFor(ctx: TenantContext, directory: DirectoryPerson[]): MailViewer {
  const me = directory.find((p) => p.userId === ctx.userId);
  const membership = me?.memberships.find((m) => m.orgId === ctx.tenantId);
  return { userId: ctx.userId, orgId: ctx.tenantId, orgType: ctx.orgType, companyOrgIds: membership?.companyOrgIds ?? [] };
}

export async function visibleDirectory(tx: SqlClient, ctx: TenantContext) {
  const [directory, links] = [await loadDirectory(tx), await loadVendorClientLinks(tx)];
  const viewer = viewerFor(ctx, directory);
  return { all: directory, visible: visiblePeople(viewer, directory, links), viewer };
}

// ─── Context values (links, sender, release) ────────────────────────────────

export interface ReleaseInfo {
  id: string;
  number: string;
  title: string;
  notes: string | null;
  testingUrl: string | null;
  status: string;
}

export async function currentRelease(tx: SqlClient, releaseId?: string): Promise<ReleaseInfo | null> {
  const row = (
    await tx.query<{ id: string; release_number: string; title: string; notes: string | null; testing_url: string | null; status: string }>(
      `SELECT id, release_number, title, notes, testing_url, status FROM devops.releases
       WHERE ($1::uuid IS NULL AND status IN ('IN_TESTING', 'QA_PASSED', 'QA_FAILED')) OR id = $1::uuid
       ORDER BY created_at DESC LIMIT 1`,
      [releaseId ?? null]
    )
  ).rows[0];
  if (row) {
    return { id: row.id, number: row.release_number, title: row.title, notes: row.notes, testingUrl: row.testing_url, status: row.status };
  }
  // No open round: the newest Testing deploy still gives testers a link.
  const dep = (
    await tx.query<{ environment_url: string | null }>(
      `SELECT environment_url FROM devops.deployments WHERE environment = 'staging' AND deploy_status = 'DEPLOYED'
       ORDER BY created_at DESC LIMIT 1`
    )
  ).rows[0];
  return dep?.environment_url
    ? { id: "", number: "", title: "the latest version", notes: null, testingUrl: dep.environment_url, status: "DEPLOYED" }
    : null;
}

function baseUrl(): string {
  try {
    return appBaseUrl();
  } catch {
    return "";
  }
}

function todayIst(): string {
  return new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
}

export interface Sender {
  userId: string | null;
  name: string;
  email: string | null;
  orgName: string;
}

export async function senderFor(tx: SqlClient, userId: string | null, tenantId: string | null): Promise<Sender> {
  const row = userId
    ? (
        await tx.query<{ full_name: string; email: string | null; org: string | null }>(
          `SELECT u.full_name, u.email, (SELECT display_name FROM core_tenancy.organizations WHERE id = $2) AS org
           FROM core_iam.users u WHERE u.id = $1`,
          [userId, tenantId]
        )
      ).rows[0]
    : undefined;
  return { userId, name: row?.full_name ?? "Cookhouse IT Team", email: row?.email ?? null, orgName: row?.org ?? "INhouseFM" };
}

export function sharedValues(sender: Sender, release: ReleaseInfo | null): MailValues {
  const base = baseUrl();
  return {
    app_name: APP_NAME,
    live_link: base,
    login_link: base ? `${base}/login` : "",
    date: todayIst(),
    sender_name: sender.name,
    sender_email: sender.email ?? "",
    sender_organisation: sender.orgName,
    devops_link: base ? `${base}/admin/inhouse-devops-pm` : "",
    testing_link: release?.testingUrl ?? "",
    release_number: release?.number ?? "",
    release_title: release?.title ?? "",
    release_notes: release?.notes?.trim() || "Everything in this version. Details are on the DevOps page.",
  };
}

export function recipientValues(p: { name: string; email: string; memberships?: DirectoryMembership[] }): MailValues {
  const m = p.memberships?.[0];
  return {
    name: p.name,
    first_name: p.name.trim().split(/\s+/)[0] || p.name,
    email: p.email,
    organisation: m?.orgName ?? "",
    role: m?.roleNames[0] ?? "",
  };
}

// ─── Templates ──────────────────────────────────────────────────────────────

export const TEMPLATE_CATEGORIES = ["ONBOARDING", "TESTING", "NOTICE", "REMINDER", "REPORT", "OTHER"] as const;

export const SaveTemplateSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(2, "Give the template a name.").max(120),
  category: z.enum(TEMPLATE_CATEGORIES),
  subject: z.string().trim().min(1, "Add a subject.").max(300).refine((v) => !/[\r\n]/.test(v), "Keep the subject on one line."),
  body: z.string().trim().min(1, "The email has no text.").max(20000),
  /** PLATFORM: everyone's template (needs platform.mail:manage). ORG: your organisation only. */
  scope: z.enum(["PLATFORM", "ORG"]).default("ORG"),
});

export function assertKnownPlaceholders(subject: string, body: string) {
  const unknown = unknownPlaceholders(subject, body);
  if (unknown.length) {
    throw new ValidationError(
      `Unknown placeholder${unknown.length > 1 ? "s" : ""}: ${unknown.map((k) => `{{${k}}}`).join(", ")}. Pick one from the list.`
    );
  }
}

export type TemplateRow = {
  id: string;
  tenant_id: string | null;
  system_key: string | null;
  name: string;
  category: string;
  subject: string;
  body: string;
  archived: boolean;
  updated_at: Date;
};

function templateView(t: TemplateRow, ctx: TenantContext) {
  const caps = mailCapabilities(ctx);
  return {
    id: t.id,
    name: t.name,
    category: t.category,
    subject: t.subject,
    body: t.body,
    systemKey: t.system_key,
    scope: t.tenant_id ? "ORG" : "PLATFORM",
    placeholders: placeholdersIn(t.subject, t.body),
    canEdit: t.tenant_id ? t.tenant_id === ctx.tenantId && caps.canSend : caps.canManage,
    updatedAt: new Date(t.updated_at).toISOString(),
  };
}

export async function loadTemplate(tx: SqlClient, ctx: TenantContext | null, id: string): Promise<TemplateRow> {
  const t = (await tx.query<TemplateRow>("SELECT * FROM core_platform.mail_templates WHERE id = $1", [id])).rows[0];
  if (!t || (ctx && t.tenant_id && t.tenant_id !== ctx.tenantId)) throw new NotFoundError("Template not found.");
  return t;
}

export async function saveTemplate(ctx: TenantContext, raw: z.input<typeof SaveTemplateSchema>) {
  requireSend(ctx);
  const input = SaveTemplateSchema.parse(raw);
  assertKnownPlaceholders(input.subject, input.body);
  return withSystemTx(async (tx) => {
    let tenantId: string | null = input.scope === "PLATFORM" ? null : ctx.tenantId;
    if (input.id) {
      const existing = await loadTemplate(tx, ctx, input.id);
      tenantId = existing.tenant_id;
      if (existing.tenant_id === null) requireManage(ctx);
      await tx.query(
        `UPDATE core_platform.mail_templates SET name = $2, category = $3, subject = $4, body = $5, updated_by = $6, updated_at = now()
         WHERE id = $1`,
        [input.id, input.name, input.category, input.subject, input.body, ctx.userId]
      );
    } else {
      if (tenantId === null) requireManage(ctx);
      input.id = uuidv7();
      await tx.query(
        `INSERT INTO core_platform.mail_templates (id, tenant_id, name, category, subject, body, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
        [input.id, tenantId, input.name, input.category, input.subject, input.body, ctx.userId]
      );
    }
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.template_saved",
      resourceType: "mail_template",
      resourceId: input.id,
      diff: { name: input.name, scope: tenantId ? "ORG" : "PLATFORM" },
    });
    return templateView(await loadTemplate(tx, ctx, input.id), ctx);
  });
}

export async function archiveTemplate(ctx: TenantContext, id: string) {
  requireSend(ctx);
  await withSystemTx(async (tx) => {
    const t = await loadTemplate(tx, ctx, id);
    if (t.tenant_id === null) requireManage(ctx);
    if (t.system_key) throw new ConflictError("Built-in templates can be edited but not removed.");
    const inUse = await tx.query("SELECT name FROM core_platform.mail_automations WHERE template_id = $1 AND status <> 'REJECTED' LIMIT 1", [id]);
    if (inUse.rows[0]) throw new ConflictError(`The automation "${(inUse.rows[0] as any).name}" uses this template. Change it first.`);
    await tx.query("UPDATE core_platform.mail_templates SET archived = true, updated_by = $2, updated_at = now() WHERE id = $1", [id, ctx.userId]);
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.template_archived",
      resourceType: "mail_template",
      resourceId: id,
      diff: { name: t.name },
    });
  });
}

// ─── Recipient lists ────────────────────────────────────────────────────────

export const SaveListSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(2, "Give the list a name.").max(80),
  userIds: z.array(z.string().uuid()).max(500).default([]),
  emails: z.array(z.string().trim().toLowerCase()).max(200).default([]),
});

async function assertRecipientsAllowed(tx: SqlClient, ctx: TenantContext, userIds: string[], emails: string[]) {
  if (emails.length && !ctx.permissions.has(MAIL_MANAGE_PERMISSION)) {
    throw new ForbiddenError("Only mail administrators can add addresses that are not users. Pick people from the list.");
  }
  for (const e of emails) if (!isValidEmail(e)) throw new ValidationError(`"${e}" is not a valid email address.`);
  const { visible } = await visibleDirectory(tx, ctx);
  const ok = new Set(visible.map((p) => p.userId));
  const hidden = userIds.filter((id) => !ok.has(id));
  if (hidden.length) throw new ForbiddenError(`${hidden.length} of the chosen people are outside the people you can email.`);
}

export async function saveList(ctx: TenantContext, raw: z.input<typeof SaveListSchema>) {
  requireSend(ctx);
  const input = SaveListSchema.parse(raw);
  const userIds = [...new Set(input.userIds)];
  const emails = [...new Set(input.emails)];
  if (!userIds.length && !emails.length) throw new ValidationError("Add at least one person to the list.");
  return withSystemTx(async (tx) => {
    await assertRecipientsAllowed(tx, ctx, userIds, emails);
    const same = (
      await tx.query<{ id: string }>("SELECT id FROM core_platform.mail_lists WHERE tenant_id = $1 AND lower(name) = lower($2)", [
        ctx.tenantId,
        input.name,
      ])
    ).rows[0];
    if (same && same.id !== input.id) throw new ConflictError(`A list called "${input.name}" already exists.`);
    const id = input.id ?? uuidv7();
    if (input.id) {
      const res = await tx.query(
        `UPDATE core_platform.mail_lists SET name = $3, user_ids = $4, emails = $5, updated_by = $6, updated_at = now()
         WHERE id = $1 AND tenant_id = $2`,
        [id, ctx.tenantId, input.name, userIds, emails, ctx.userId]
      );
      if (!res.rowCount) throw new NotFoundError("List not found.");
    } else {
      await tx.query(
        `INSERT INTO core_platform.mail_lists (id, tenant_id, name, user_ids, emails, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6)`,
        [id, ctx.tenantId, input.name, userIds, emails, ctx.userId]
      );
    }
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.list_saved",
      resourceType: "mail_list",
      resourceId: id,
      diff: { name: input.name, people: userIds.length, addresses: emails.length },
    });
    return { id };
  });
}

export async function deleteList(ctx: TenantContext, id: string) {
  requireSend(ctx);
  await withSystemTx(async (tx) => {
    const inUse = (
      await tx.query<{ name: string }>(
        "SELECT name FROM core_platform.mail_automations WHERE audience ->> 'listId' = $1 AND status <> 'REJECTED' LIMIT 1",
        [id]
      )
    ).rows[0];
    if (inUse) throw new ConflictError(`The automation "${inUse.name}" sends to this list. Change it first.`);
    const res = await tx.query<{ name: string }>("DELETE FROM core_platform.mail_lists WHERE id = $1 AND tenant_id = $2 RETURNING name", [
      id,
      ctx.tenantId,
    ]);
    if (!res.rows[0]) throw new NotFoundError("List not found.");
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.list_deleted",
      resourceType: "mail_list",
      resourceId: id,
      diff: { name: res.rows[0].name },
    });
  });
}

// ─── Sending ────────────────────────────────────────────────────────────────

interface Recipient {
  userId: string | null;
  email: string;
  name: string;
  memberships?: DirectoryMembership[];
}

interface DeliverInput {
  tenantId: string | null;
  source: "COMPOSE" | "AUTOMATION";
  automationId?: string | null;
  templateId?: string | null;
  subject: string;
  body: string;
  recipients: Recipient[];
  sender: Sender;
  release: ReleaseInfo | null;
  purpose: string;
}

export interface DeliverResult {
  batchId: string;
  sent: number;
  failed: number;
  failures: Array<{ email: string; error: string }>;
}

async function deliverBatch(input: DeliverInput): Promise<DeliverResult> {
  const batchId = uuidv7();
  await withSystemTx((tx) =>
    tx.query(
      `INSERT INTO core_platform.mail_batches (id, tenant_id, source, automation_id, template_id, subject, sent_by, recipient_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        batchId,
        input.tenantId,
        input.source,
        input.automationId ?? null,
        input.templateId ?? null,
        input.subject.slice(0, 300),
        input.sender.userId,
        input.recipients.length,
      ]
    )
  );
  const shared = sharedValues(input.sender, input.release);
  const needsLink = placeholdersIn(input.subject, input.body).includes("set_password_link");
  const footer = `Sent by ${input.sender.name} (${input.sender.orgName}) through ${APP_NAME}.`;
  const replyTo = input.sender.email && isValidEmail(input.sender.email) ? input.sender.email : undefined;
  let sent = 0;
  const failures: DeliverResult["failures"] = [];

  const queue = [...input.recipients];
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      try {
        const values: MailValues = { ...shared, ...recipientValues(r) };
        if (needsLink) {
          const link = r.userId
            ? await issueOnboardingLink({ userId: r.userId, issuedBy: input.sender.userId, tenantId: input.tenantId })
            : null;
          values.set_password_link = link ?? (shared.live_link ? `${shared.live_link}/forgot-password` : "");
        }
        const mail = renderMail(input.subject, input.body, values, { appName: APP_NAME, footer });
        const res = await sendMail({
          to: r.email,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          purpose: input.purpose,
          tenantId: input.tenantId,
          requestedBy: input.sender.userId,
          replyTo,
          batchId,
        });
        if (res.status === "SENT") sent++;
        else failures.push({ email: r.email, error: res.error ?? res.status });
      } catch (err) {
        failures.push({ email: r.email, error: err instanceof Error ? err.message : String(err) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SEND_CONCURRENCY, queue.length) }, worker));
  await withSystemTx((tx) =>
    tx.query("UPDATE core_platform.mail_batches SET sent_count = $2, failed_count = $3 WHERE id = $1", [batchId, sent, failures.length])
  );
  return { batchId, sent, failed: failures.length, failures: failures.slice(0, 20) };
}

export const SendSchema = z.object({
  templateId: z.string().uuid().optional(),
  subject: z.string().trim().min(1, "Add a subject.").max(300),
  body: z.string().trim().min(1, "The email has no text.").max(20000),
  userIds: z.array(z.string().uuid()).max(500).default([]),
  emails: z.array(z.string().trim().toLowerCase()).max(200).default([]),
  listIds: z.array(z.string().uuid()).max(20).default([]),
});

/** People the send goes to, after lists are expanded and visibility is checked. */
async function resolveRecipients(tx: SqlClient, ctx: TenantContext, input: z.infer<typeof SendSchema>) {
  const { visible } = await visibleDirectory(tx, ctx);
  const byId = new Map(visible.map((p) => [p.userId, p]));
  const userIds = new Set(input.userIds);
  const emails = new Set(input.emails);
  if (input.listIds.length) {
    const lists = (
      await tx.query<{ id: string; user_ids: string[]; emails: string[] }>(
        "SELECT id, user_ids, emails FROM core_platform.mail_lists WHERE id = ANY($1::uuid[]) AND tenant_id = $2",
        [input.listIds, ctx.tenantId]
      )
    ).rows;
    if (lists.length !== input.listIds.length) throw new NotFoundError("One of the chosen lists was not found.");
    for (const l of lists) {
      l.user_ids.forEach((id) => userIds.add(id));
      l.emails.forEach((e) => emails.add(e));
    }
  }
  const skipped: string[] = [];
  const recipients: Recipient[] = [];
  for (const id of userIds) {
    const p = byId.get(id);
    if (!p) {
      skipped.push(id);
      continue;
    }
    recipients.push({ userId: p.userId, email: p.email, name: p.name, memberships: p.memberships });
  }
  // Explicitly typed addresses only for mail administrators; list addresses were checked on save.
  if (input.emails.length && !ctx.permissions.has(MAIL_MANAGE_PERMISSION)) {
    throw new ForbiddenError("Only mail administrators can send to addresses that are not users. Pick people from the list.");
  }
  const have = new Set(recipients.map((r) => r.email.toLowerCase()));
  for (const e of emails) {
    if (!isValidEmail(e)) throw new ValidationError(`"${e}" is not a valid email address.`);
    if (have.has(e)) continue;
    const known = visible.find((p) => p.email.toLowerCase() === e);
    recipients.push(known ? { userId: known.userId, email: known.email, name: known.name, memberships: known.memberships } : { userId: null, email: e, name: e.split("@")[0] });
    have.add(e);
  }
  return { recipients, skipped };
}

export async function sendFromCompose(ctx: TenantContext, raw: z.input<typeof SendSchema>): Promise<DeliverResult & { skipped: number }> {
  requireSend(ctx);
  const input = SendSchema.parse(raw);
  assertKnownPlaceholders(input.subject, input.body);
  const prep = await withSystemTx(async (tx) => {
    const { recipients, skipped } = await resolveRecipients(tx, ctx, input);
    if (!recipients.length) throw new ValidationError("Choose at least one person to send to.");
    if (recipients.length > MAX_RECIPIENTS_PER_SEND) {
      throw new ValidationError(`At most ${MAX_RECIPIENTS_PER_SEND} people per send; you chose ${recipients.length}. Split it into smaller groups.`);
    }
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
      if (today + recipients.length > DAILY_SEND_LIMIT) {
        throw new ValidationError(`You can send ${DAILY_SEND_LIMIT} emails in 24 hours; ${Math.max(0, DAILY_SEND_LIMIT - today)} are left.`);
      }
    }
    const template = input.templateId ? await loadTemplate(tx, ctx, input.templateId) : null;
    const usesTesting = placeholdersIn(input.subject, input.body).some((k) => ["testing_link", "release_number", "release_title", "release_notes"].includes(k));
    const release = usesTesting ? await currentRelease(tx) : null;
    if (usesTesting && !release?.testingUrl) throw new ConflictError("Nothing is on the Testing site yet, so the testing link would be empty.");
    const sender = await senderFor(tx, ctx.userId, ctx.tenantId);
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.compose_sent",
      resourceType: "mail_template",
      resourceId: template?.id ?? "custom",
      diff: { subject: input.subject, recipients: recipients.length, skipped: skipped.length },
    });
    return { recipients, skipped, template, release, sender };
  });
  const result = await deliverBatch({
    tenantId: ctx.tenantId,
    source: "COMPOSE",
    templateId: prep.template?.id ?? null,
    subject: input.subject,
    body: input.body,
    recipients: prep.recipients,
    sender: prep.sender,
    release: prep.release,
    purpose: prep.template?.system_key ?? "mail_center",
  });
  return { ...result, skipped: prep.skipped.length };
}

export const PreviewSchema = z.object({
  subject: z.string().max(300).default(""),
  body: z.string().max(20000).default(""),
  userId: z.string().uuid().optional(),
});

/** The email as one recipient (or an example person) would see it. Creates no links. */
export async function previewMail(ctx: TenantContext, raw: z.input<typeof PreviewSchema>) {
  requireSend(ctx);
  const input = PreviewSchema.parse(raw);
  return withSystemTx(async (tx) => {
    const { visible } = await visibleDirectory(tx, ctx);
    const person = input.userId ? visible.find((p) => p.userId === input.userId) : undefined;
    const sender = await senderFor(tx, ctx.userId, ctx.tenantId);
    const release = await currentRelease(tx);
    const values: MailValues = {
      ...exampleValues(),
      ...sharedValues(sender, release),
      ...(person ? recipientValues(person) : {}),
    };
    values.set_password_link = `${values.live_link || "https://example.test"}/reset-password?welcome=1&token=(created-when-sent)`;
    if (!release?.testingUrl) values.testing_link = "https://(testing-site-link)";
    const mail = renderMail(input.subject, input.body, values, {
      appName: APP_NAME,
      footer: `Sent by ${sender.name} (${sender.orgName}) through ${APP_NAME}.`,
    });
    return { ...mail, unknown: unknownPlaceholders(input.subject, input.body), recipient: person ? person.email : null };
  });
}

// ─── Automations ────────────────────────────────────────────────────────────

const AudienceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("TRIGGER_USER") }),
  z.object({ kind: z.literal("TESTERS") }),
  z.object({ kind: z.literal("LIST"), listId: z.string().uuid() }),
  z.object({ kind: z.literal("USERS"), userIds: z.array(z.string().uuid()).min(1).max(200) }),
]);

export const SaveAutomationSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(2, "Give the automation a name.").max(100),
  triggerType: z.enum(["USER_CREATED", "TESTING_ROUND_STARTED", "SCHEDULE"]),
  triggerConfig: z
    .object({
      orgTypes: z.array(z.enum(["PLATFORM_OPERATOR", "VENDOR", "CLIENT"])).optional(),
      frequency: z.enum(["DAILY", "WEEKLY", "MONTHLY"]).optional(),
      weekday: z.number().int().min(1).max(7).optional(),
      monthDay: z.number().int().min(1).max(31).optional(),
    })
    .default({}),
  templateId: z.string().uuid(),
  audience: AudienceSchema,
});

export async function saveAutomation(ctx: TenantContext, raw: z.input<typeof SaveAutomationSchema>) {
  requireManage(ctx);
  const input = SaveAutomationSchema.parse(raw);
  if (input.audience.kind === "TRIGGER_USER" && input.triggerType !== "USER_CREATED") {
    throw new ValidationError("“The new user” only works with the “When a user is created” trigger.");
  }
  if (input.triggerType === "SCHEDULE" && !input.triggerConfig.frequency) {
    throw new ValidationError("Choose how often the scheduled email goes out.");
  }
  return withSystemTx(async (tx) => {
    const template = await loadTemplate(tx, null, input.templateId);
    if (template.tenant_id !== null) throw new ValidationError("Automations use platform templates only.");
    if (template.archived) throw new ValidationError("That template was removed.");
    if (input.audience.kind === "LIST") {
      const l = await tx.query("SELECT 1 FROM core_platform.mail_lists WHERE id = $1", [input.audience.listId]);
      if (!l.rowCount) throw new NotFoundError("List not found.");
    }
    const same = (await tx.query<{ id: string }>("SELECT id FROM core_platform.mail_automations WHERE lower(name) = lower($1)", [input.name])).rows[0];
    if (same && same.id !== input.id) throw new ConflictError(`An automation called "${input.name}" already exists.`);
    const id = input.id ?? uuidv7();
    if (input.id) {
      const made = (await tx.query<{ page_key: string | null }>("SELECT page_key FROM core_platform.mail_automations WHERE id = $1", [input.id])).rows[0];
      if (made?.page_key) {
        throw new ConflictError("This schedule was made with a page's email button. Delete it and schedule it again from that page.");
      }
      // Any change needs a fresh approval before it sends again.
      const res = await tx.query(
        `UPDATE core_platform.mail_automations SET name = $2, trigger_type = $3, trigger_config = $4::jsonb, template_id = $5,
           audience = $6::jsonb, status = 'PENDING_APPROVAL', requested_by = $7, approved_by = NULL, approved_at = NULL,
           self_approved = false, decision_note = NULL, updated_at = now()
         WHERE id = $1`,
        [id, input.name, input.triggerType, JSON.stringify(input.triggerConfig), input.templateId, JSON.stringify(input.audience), ctx.userId]
      );
      if (!res.rowCount) throw new NotFoundError("Automation not found.");
    } else {
      await tx.query(
        `INSERT INTO core_platform.mail_automations (id, name, trigger_type, trigger_config, template_id, audience, requested_by)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7)`,
        [id, input.name, input.triggerType, JSON.stringify(input.triggerConfig), input.templateId, JSON.stringify(input.audience), ctx.userId]
      );
    }
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: input.id ? "platform.mail.automation_changed" : "platform.mail.automation_created",
      resourceType: "mail_automation",
      resourceId: id,
      diff: { name: input.name, trigger: input.triggerType, audience: input.audience.kind, status: "PENDING_APPROVAL" },
    });
    return { id, status: "PENDING_APPROVAL" as const };
  });
}

export async function decideAutomation(ctx: TenantContext, input: { id: string; decision: "APPROVE" | "REJECT"; note?: string }) {
  requireApprove(ctx);
  if (input.decision === "REJECT" && !input.note?.trim()) throw new ValidationError("Say why it is rejected.");
  return withSystemTx(async (tx) => {
    const a = (
      await tx.query<{ id: string; name: string; status: string; requested_by: string | null }>(
        "SELECT id, name, status, requested_by FROM core_platform.mail_automations WHERE id = $1 FOR UPDATE",
        [input.id]
      )
    ).rows[0];
    if (!a) throw new NotFoundError("Automation not found.");
    if (!["PENDING_APPROVAL", "PAUSED"].includes(a.status)) throw new ConflictError(`"${a.name}" is not waiting for a decision.`);
    const status = input.decision === "APPROVE" ? "ACTIVE" : "REJECTED";
    const selfApproved = a.requested_by === ctx.userId;
    await tx.query(
      `UPDATE core_platform.mail_automations SET status = $2, approved_by = $3, approved_at = now(), self_approved = $4,
         decision_note = $5, updated_at = now() WHERE id = $1`,
      [a.id, status, ctx.userId, input.decision === "APPROVE" && selfApproved, input.note?.trim() || null]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: input.decision === "APPROVE" ? "platform.mail.automation_approved" : "platform.mail.automation_rejected",
      resourceType: "mail_automation",
      resourceId: a.id,
      diff: { name: a.name, selfApproved, note: input.note ?? null },
    });
    return { status };
  });
}

export async function pauseAutomation(ctx: TenantContext, id: string) {
  if (!mailCapabilities(ctx).canManage && !mailCapabilities(ctx).canApprove) requireManage(ctx);
  await withSystemTx(async (tx) => {
    const res = await tx.query<{ name: string }>(
      "UPDATE core_platform.mail_automations SET status = 'PAUSED', updated_at = now() WHERE id = $1 AND status = 'ACTIVE' RETURNING name",
      [id]
    );
    if (!res.rows[0]) throw new ConflictError("Only a running automation can be paused.");
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.automation_paused",
      resourceType: "mail_automation",
      resourceId: id,
      diff: { name: res.rows[0].name },
    });
  });
}

export async function deleteAutomation(ctx: TenantContext, id: string) {
  requireManage(ctx);
  await withSystemTx(async (tx) => {
    const res = await tx.query<{ name: string }>("DELETE FROM core_platform.mail_automations WHERE id = $1 RETURNING name", [id]);
    if (!res.rows[0]) throw new NotFoundError("Automation not found.");
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.automation_deleted",
      resourceType: "mail_automation",
      resourceId: id,
      diff: { name: res.rows[0].name },
    });
  });
}

type AutomationRow = {
  id: string;
  name: string;
  trigger_type: "USER_CREATED" | "TESTING_ROUND_STARTED" | "SCHEDULE";
  trigger_config: { orgTypes?: OrgType[]; frequency?: "DAILY" | "WEEKLY" | "MONTHLY"; weekday?: number; monthDay?: number };
  template_id: string;
  /** ADDRESSES: a schedule made with a page's email button (mail-module.service). */
  audience: z.infer<typeof AudienceSchema> | { kind: "ADDRESSES"; to: unknown; cc: unknown; bcc: unknown };
  status: string;
  requested_by: string | null;
  approved_by: string | null;
  page_key: string | null;
  report_key: string | null;
  report_params: unknown;
  mail_subject: string | null;
  mail_body: string | null;
};

export type MailEvent = { type: "USER_CREATED"; userId: string } | { type: "TESTING_ROUND_STARTED"; releaseId: string };

/**
 * Runs one automation for one event. The (automation, event) pair is claimed first, so the
 * same new user or testing round is never mailed twice, even if two servers fire together.
 */
async function runAutomation(a: AutomationRow, eventKey: string, event: MailEvent | null): Promise<string> {
  const claimed = await withSystemTx((tx) =>
    tx.query(
      `INSERT INTO core_platform.mail_automation_runs (id, automation_id, event_key, status)
       VALUES ($1, $2, $3, 'NO_RECIPIENTS') ON CONFLICT (automation_id, event_key) DO NOTHING RETURNING id`,
      [uuidv7(), a.id, eventKey]
    )
  );
  const runId = (claimed.rows[0] as { id: string } | undefined)?.id;
  if (!runId) return "ALREADY_DONE";

  let status = "NO_RECIPIENTS";
  let detail: string | null = null;
  let batchId: string | null = null;
  try {
    if (a.audience.kind === "ADDRESSES") {
      // One email (To / CC / BCC) with the page's report attached.
      const { runAddressedAutomation } = await import("@/src/core/notify/mail-module.service");
      const r = await runAddressedAutomation(a);
      if (r) {
        batchId = r.batchId;
        status = r.status === "SENT" ? "SENT" : "FAILED";
        detail = r.status === "SENT" ? `${r.recipients} sent${r.attachments.length ? `, ${r.attachments.join(", ")}` : ""}` : (r.error ?? r.status).slice(0, 500);
      }
    } else {
      const prep = await withSystemTx(async (tx) => {
        const template = await loadTemplate(tx, null, a.template_id);
        const directory = await loadDirectory(tx);
        const byId = new Map(directory.map((p) => [p.userId, p]));
        let people: DirectoryPerson[] = [];
        let extra: string[] = [];
        if (a.audience.kind === "TRIGGER_USER" && event?.type === "USER_CREATED") {
          const p = byId.get(event.userId);
          const orgTypes = a.trigger_config.orgTypes ?? [];
          if (p && (orgTypes.length === 0 || p.memberships.some((m) => orgTypes.includes(m.orgType)))) people = [p];
        } else if (a.audience.kind === "TESTERS") {
          people = directory.filter((p) => p.isTester);
        } else if (a.audience.kind === "LIST") {
          const l = (
            await tx.query<{ user_ids: string[]; emails: string[] }>("SELECT user_ids, emails FROM core_platform.mail_lists WHERE id = $1", [
              a.audience.listId,
            ])
          ).rows[0];
          people = (l?.user_ids ?? []).map((id) => byId.get(id)).filter((p): p is DirectoryPerson => Boolean(p));
          extra = l?.emails ?? [];
        } else if (a.audience.kind === "USERS") {
          people = a.audience.userIds.map((id) => byId.get(id)).filter((p): p is DirectoryPerson => Boolean(p));
        }
        const recipients: Recipient[] = people.map((p) => ({ userId: p.userId, email: p.email, name: p.name, memberships: p.memberships }));
        const have = new Set(recipients.map((r) => r.email.toLowerCase()));
        for (const e of extra) if (!have.has(e.toLowerCase())) recipients.push({ userId: null, email: e, name: e.split("@")[0] });
        const release =
          event?.type === "TESTING_ROUND_STARTED" ? await currentRelease(tx, event.releaseId) : await currentRelease(tx);
        // Automated emails go out in the approver's name.
        const sender = await senderFor(tx, a.approved_by ?? a.requested_by, null);
        return { template, recipients, release, sender };
      });
      if (prep.recipients.length) {
        const r = await deliverBatch({
          tenantId: null,
          source: "AUTOMATION",
          automationId: a.id,
          templateId: prep.template.id,
          subject: prep.template.subject,
          body: prep.template.body,
          recipients: prep.recipients.slice(0, MAX_RECIPIENTS_PER_SEND),
          sender: prep.sender,
          release: prep.release,
          purpose: prep.template.system_key ?? "mail_automation",
        });
        batchId = r.batchId;
        status = r.failed === 0 ? "SENT" : r.sent === 0 ? "FAILED" : "PARTIAL";
        detail = r.failed ? r.failures.map((f) => `${f.email}: ${f.error}`).join("; ").slice(0, 500) : `${r.sent} sent`;
      }
    }
  } catch (err) {
    status = "FAILED";
    detail = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    logger.error("Mail automation failed", { meta: { automationId: a.id, eventKey, error: detail } });
  }
  await withSystemTx(async (tx) => {
    await tx.query("UPDATE core_platform.mail_automation_runs SET status = $2, detail = $3, batch_id = $4 WHERE id = $1", [
      runId,
      status,
      detail,
      batchId,
    ]);
    await tx.query(
      `UPDATE core_platform.mail_automations SET last_run_at = now(), last_run_status = $2,
         run_count = run_count + CASE WHEN $2 = 'NO_RECIPIENTS' THEN 0 ELSE 1 END WHERE id = $1`,
      [a.id, status]
    );
  });
  return status;
}

/** Sends what the approved automations for this event say. Never throws. */
export async function runMailEvent(event: MailEvent): Promise<void> {
  try {
    const automations = (
      await withSystemTx((tx) =>
        tx.query<AutomationRow>("SELECT * FROM core_platform.mail_automations WHERE trigger_type = $1 AND status = 'ACTIVE'", [event.type])
      )
    ).rows;
    const key = event.type === "USER_CREATED" ? `user:${event.userId}` : `release:${event.releaseId}`;
    for (const a of automations) await runAutomation(a, key, event);
  } catch (err) {
    logger.error("Mail automations could not run", { meta: { event: event.type, error: err instanceof Error ? err.message : String(err) } });
  }
}

/** Is a scheduled automation due on this IST date? */
export function scheduleDue(cfg: AutomationRow["trigger_config"], isoDate: string): boolean {
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (cfg.frequency === "DAILY") return true;
  if (cfg.frequency === "WEEKLY") return (d.getUTCDay() || 7) === (cfg.weekday ?? 1);
  if (cfg.frequency === "MONTHLY") {
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    return d.getUTCDate() === Math.min(cfg.monthDay ?? 1, last);
  }
  return false;
}

export function istDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Daily cron: sends the approved scheduled automations due today. */
export async function runScheduledMailAutomations(now = new Date()) {
  const today = istDate(now);
  const automations = (
    await withSystemTx((tx) =>
      tx.query<AutomationRow>("SELECT * FROM core_platform.mail_automations WHERE trigger_type = 'SCHEDULE' AND status = 'ACTIVE'")
    )
  ).rows;
  const results: Array<{ name: string; status: string }> = [];
  for (const a of automations) {
    if (!scheduleDue(a.trigger_config, today)) continue;
    results.push({ name: a.name, status: await runAutomation(a, `day:${today}`, null) });
  }
  return { date: today, ran: results };
}

/** "Send now" for an approved automation (a test run, or a one-off extra send). */
export async function runAutomationNow(ctx: TenantContext, id: string) {
  requireApprove(ctx);
  const a = (await withSystemTx((tx) => tx.query<AutomationRow>("SELECT * FROM core_platform.mail_automations WHERE id = $1", [id]))).rows[0];
  if (!a) throw new NotFoundError("Automation not found.");
  if (a.status !== "ACTIVE") throw new ConflictError("Approve the automation before sending it.");
  if (a.audience.kind === "TRIGGER_USER") throw new ConflictError("This automation sends to each new user; it cannot be sent by hand.");
  let event: MailEvent | null = null;
  if (a.trigger_type === "TESTING_ROUND_STARTED") {
    const release = await withSystemTx((tx) => currentRelease(tx));
    if (!release?.id) throw new ConflictError("There is no open testing round to send about.");
    event = { type: "TESTING_ROUND_STARTED", releaseId: release.id };
  }
  const status = await runAutomation(a, `manual:${new Date().toISOString()}:${ctx.userId}`, event);
  await withSystemTx((tx) =>
    recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.automation_run_now",
      resourceType: "mail_automation",
      resourceId: id,
      diff: { name: a.name, status },
    })
  );
  return { status };
}

// ─── Overview ───────────────────────────────────────────────────────────────

export async function getMailCenter(ctx: TenantContext) {
  const caps = mailCapabilities(ctx);
  if (!caps.canSend && !caps.canApprove) throw new ForbiddenError(`Missing required permission: ${MAIL_SEND_PERMISSION}`);
  return withSystemTx(async (tx) => {
    const { visible } = await visibleDirectory(tx, ctx);
    const templates = (
      await tx.query<TemplateRow>(
        `SELECT * FROM core_platform.mail_templates WHERE NOT archived AND (tenant_id IS NULL OR tenant_id = $1)
         ORDER BY (system_key IS NULL), category, name`,
        [ctx.tenantId]
      )
    ).rows.map((t) => templateView(t, ctx));
    const lists = (
      await tx.query<{ id: string; name: string; user_ids: string[]; emails: string[]; updated_at: Date }>(
        "SELECT id, name, user_ids, emails, updated_at FROM core_platform.mail_lists WHERE tenant_id = $1 ORDER BY name",
        [ctx.tenantId]
      )
    ).rows.map((l) => ({ id: l.id, name: l.name, userIds: l.user_ids, emails: l.emails, updatedAt: new Date(l.updated_at).toISOString() }));
    const seeAll = ctx.orgType === "PLATFORM_OPERATOR" && caps.canManage;
    const batches = (
      await tx.query(
        `SELECT b.id, b.source, b.subject, b.recipient_count, b.sent_count, b.failed_count, b.created_at, b.page_key, b.report_key,
                u.full_name AS sent_by, a.name AS automation, t.name AS template
         FROM core_platform.mail_batches b
         LEFT JOIN core_iam.users u ON u.id = b.sent_by
         LEFT JOIN core_platform.mail_automations a ON a.id = b.automation_id
         LEFT JOIN core_platform.mail_templates t ON t.id = b.template_id
         WHERE $1::boolean OR b.tenant_id = $2 OR b.sent_by = $3
         ORDER BY b.created_at DESC LIMIT 50`,
        [seeAll, ctx.tenantId, ctx.userId]
      )
    ).rows;
    const automations =
      caps.canManage || caps.canApprove
        ? (
            await tx.query(
              `SELECT a.id, a.name, a.trigger_type, a.trigger_config, a.template_id, a.audience, a.status, a.self_approved,
                      a.page_key, a.report_key, a.report_params, a.mail_subject,
                      a.decision_note, a.approved_at, a.last_run_at, a.last_run_status, a.run_count, a.updated_at,
                      t.name AS template_name, rq.full_name AS requested_by, ap.full_name AS approved_by, a.requested_by AS requested_by_id
               FROM core_platform.mail_automations a
               JOIN core_platform.mail_templates t ON t.id = a.template_id
               LEFT JOIN core_iam.users rq ON rq.id = a.requested_by
               LEFT JOIN core_iam.users ap ON ap.id = a.approved_by
               ORDER BY (a.status = 'PENDING_APPROVAL') DESC, a.name`
            )
          ).rows
        : [];
    const release = await currentRelease(tx);
    const org = (await tx.query<{ display_name: string }>("SELECT display_name FROM core_tenancy.organizations WHERE id = $1", [ctx.tenantId])).rows[0];
    return {
      me: { ...caps, userId: ctx.userId, orgType: ctx.orgType, orgName: org?.display_name ?? "" },
      limits: { perSend: MAX_RECIPIENTS_PER_SEND, perDay: caps.canManage ? null : DAILY_SEND_LIMIT },
      people: visible
        .filter((p) => p.userId !== ctx.userId)
        .map((p) => ({
          userId: p.userId,
          name: p.name,
          email: p.email,
          lastLoginAt: p.lastLoginAt,
          isTester: p.isTester,
          orgs: p.memberships.map((m) => ({ id: m.orgId, name: m.orgName, type: m.orgType, roles: m.roleNames })),
        })),
      templates,
      lists,
      automations,
      batches,
      variables: MAIL_VARIABLES,
      release: release ? { number: release.number, title: release.title, testingUrl: release.testingUrl, status: release.status } : null,
    };
  });
}

/** Each email in one send, for the Sent tab. */
export async function getBatchDeliveries(ctx: TenantContext, batchId: string) {
  const caps = mailCapabilities(ctx);
  if (!caps.canSend && !caps.canApprove) throw new ForbiddenError(`Missing required permission: ${MAIL_SEND_PERMISSION}`);
  return withSystemTx(async (tx) => {
    const b = (await tx.query<{ tenant_id: string | null; sent_by: string | null }>("SELECT tenant_id, sent_by FROM core_platform.mail_batches WHERE id = $1", [batchId])).rows[0];
    const seeAll = ctx.orgType === "PLATFORM_OPERATOR" && caps.canManage;
    if (!b || (!seeAll && b.tenant_id !== ctx.tenantId && b.sent_by !== ctx.userId)) throw new NotFoundError("Send not found.");
    return (
      await tx.query(
        `SELECT id, recipients, status, error, created_at FROM core_platform.mail_deliveries WHERE batch_id = $1 ORDER BY created_at`,
        [batchId]
      )
    ).rows;
  });
}
