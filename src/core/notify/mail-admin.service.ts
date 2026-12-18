/**
 * Mail Servers page: set up SMTP servers, pick the default, send a test email, read the
 * delivery log. Requires platform.mail:manage. Passwords are write-only: they are stored
 * encrypted and never returned.
 */
import { z } from "zod";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { ConflictError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import { authorize } from "@/src/core/iam/policy";
import { encryptSecret, uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { assertSafeMailHost, describeMailSetup, isValidEmail, sendMail } from "@/src/core/notify/mail.service";

export const MAIL_MANAGE_PERMISSION = "platform.mail:manage";

const oneLine = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !/[\r\n]/.test(v), `${label} must be on one line.`);

export const SaveMailServerSchema = z.object({
  id: z.string().uuid().optional(),
  name: oneLine("Name", 80).pipe(z.string().min(2, "Give the server a name.")),
  host: z.string().trim().toLowerCase().min(3).max(253),
  port: z.coerce.number().int().min(1).max(65535),
  security: z.enum(["SSL", "STARTTLS", "NONE"]),
  username: oneLine("Username", 254).optional().or(z.literal("")),
  /** Omit to keep the saved password; "" removes it. */
  password: z.string().max(512).optional(),
  fromName: oneLine("Sender name", 100).optional().or(z.literal("")),
  fromEmail: z.string().trim().refine(isValidEmail, "Sender email is not a valid address."),
  replyTo: z.string().trim().refine((v) => v === "" || isValidEmail(v), "Reply-to is not a valid address.").optional(),
  enabled: z.boolean().default(true),
  makeDefault: z.boolean().default(false),
});
export type SaveMailServerInput = z.input<typeof SaveMailServerSchema>;

export interface MailServerView {
  id: string;
  name: string;
  host: string;
  port: number;
  security: "SSL" | "STARTTLS" | "NONE";
  username: string | null;
  hasPassword: boolean;
  fromName: string | null;
  fromEmail: string;
  replyTo: string | null;
  isDefault: boolean;
  enabled: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  updatedAt: string;
}

function toView(r: any): MailServerView {
  return {
    id: r.id,
    name: r.name,
    host: r.host,
    port: r.port,
    security: r.security,
    username: r.username,
    hasPassword: Boolean(r.has_password),
    fromName: r.from_name,
    fromEmail: r.from_email,
    replyTo: r.reply_to,
    isDefault: r.is_default,
    enabled: r.enabled,
    lastTestedAt: r.last_tested_at ? new Date(r.last_tested_at).toISOString() : null,
    lastTestOk: r.last_test_ok,
    lastTestMessage: r.last_test_message,
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

const VIEW_COLUMNS = `id, name, host, port, security, username, password_enc IS NOT NULL AS has_password, from_name,
  from_email, reply_to, is_default, enabled, last_tested_at, last_test_ok, last_test_message, updated_at`;

export async function getMailSetup(ctx: TenantContext, opts: { logLimit?: number; purpose?: string } = {}) {
  authorize(ctx, MAIL_MANAGE_PERMISSION);
  const limit = Math.min(200, Math.max(1, opts.logLimit ?? 50));
  const { servers, deliveries, counts } = await withSystemTx(async (tx) => {
    const servers = await tx.query(`SELECT ${VIEW_COLUMNS} FROM core_platform.mail_servers ORDER BY is_default DESC, name`);
    const deliveries = await tx.query(
      `SELECT d.id, d.purpose, d.recipients, d.subject, d.attachment_names, d.attachment_bytes, d.status, d.error,
              d.duration_ms, d.created_at, COALESCE(s.name, d.server_label) AS server, u.email AS requested_by_email
       FROM core_platform.mail_deliveries d
       LEFT JOIN core_platform.mail_servers s ON s.id = d.server_id
       LEFT JOIN core_iam.users u ON u.id = d.requested_by
       WHERE ($2::text IS NULL OR d.purpose = $2)
       ORDER BY d.created_at DESC LIMIT $1`,
      [limit, opts.purpose ?? null]
    );
    const counts = await tx.query<{ status: string; n: string }>(
      `SELECT status, count(*) AS n FROM core_platform.mail_deliveries
       WHERE created_at > now() - interval '7 days' GROUP BY status`
    );
    return { servers: servers.rows, deliveries: deliveries.rows, counts: counts.rows };
  });
  return {
    servers: servers.map(toView),
    deliveries,
    last7Days: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) as Record<string, number>,
    active: await describeMailSetup(),
  };
}

export async function saveMailServer(ctx: TenantContext, raw: SaveMailServerInput): Promise<MailServerView> {
  authorize(ctx, MAIL_MANAGE_PERMISSION);
  const input = SaveMailServerSchema.parse(raw);
  assertSafeMailHost(input.host);
  const username = input.username || null;
  if (input.security === "NONE" && username) {
    throw new ValidationError("Use SSL or STARTTLS when the server needs a login: the password would be sent unencrypted.");
  }
  const passwordEnc = input.password === undefined ? undefined : input.password === "" ? null : encryptSecret(input.password);

  return withSystemTx(async (tx) => {
    // A password without a username is never used (no login happens), and Gmail then
    // answers "530 Authentication Required". Catch it here instead.
    const keepsSavedPassword =
      passwordEnc === undefined && input.id
        ? Boolean(
            (await tx.query<{ has: boolean }>(
              "SELECT password_enc IS NOT NULL AS has FROM core_platform.mail_servers WHERE id = $1",
              [input.id]
            )).rows[0]?.has
          )
        : false;
    if (!username && (passwordEnc || keepsSavedPassword)) {
      throw new ValidationError(
        "Add the username: the login for the mail server, usually the full email address (e.g. it-team@cookhouse.in)."
      );
    }
    const sameName = await tx.query<{ id: string }>(
      "SELECT id FROM core_platform.mail_servers WHERE lower(name) = lower($1)",
      [input.name]
    );
    if (sameName.rows[0] && sameName.rows[0].id !== input.id) {
      throw new ConflictError(`A mail server called "${input.name}" already exists.`);
    }
    const isFirst = Number((await tx.query<{ n: string }>("SELECT count(*) AS n FROM core_platform.mail_servers")).rows[0].n) === 0;
    const makeDefault = input.enabled && (input.makeDefault || isFirst);
    if (makeDefault) {
      await tx.query("UPDATE core_platform.mail_servers SET is_default = false WHERE is_default AND id IS DISTINCT FROM $1", [
        input.id ?? null,
      ]);
    }

    let id = input.id;
    if (id) {
      const existing = await tx.query("SELECT 1 FROM core_platform.mail_servers WHERE id = $1 FOR UPDATE", [id]);
      if (existing.rowCount === 0) throw new NotFoundError("Mail server not found.");
      await tx.query(
        `UPDATE core_platform.mail_servers SET name = $2, host = $3, port = $4, security = $5, username = $6,
           password_enc = CASE WHEN $7::boolean THEN $8::bytea ELSE password_enc END,
           from_name = $9, from_email = $10, reply_to = $11, enabled = $12,
           is_default = CASE WHEN $13::boolean THEN true WHEN NOT $12::boolean THEN false ELSE is_default END,
           last_tested_at = NULL, last_test_ok = NULL, last_test_message = NULL,
           updated_by = $14, updated_at = now()
         WHERE id = $1`,
        [
          id, input.name, input.host, input.port, input.security, username,
          passwordEnc !== undefined, passwordEnc ?? null,
          input.fromName || null, input.fromEmail, input.replyTo || null, input.enabled, makeDefault, ctx.userId,
        ]
      );
    } else {
      id = uuidv7();
      await tx.query(
        `INSERT INTO core_platform.mail_servers (id, name, host, port, security, username, password_enc, from_name,
           from_email, reply_to, enabled, is_default, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13)`,
        [
          id, input.name, input.host, input.port, input.security, username, passwordEnc ?? null,
          input.fromName || null, input.fromEmail, input.replyTo || null, input.enabled, makeDefault, ctx.userId,
        ]
      );
    }
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: input.id ? "platform.mail.server_updated" : "platform.mail.server_added",
      resourceType: "mail_server",
      resourceId: id,
      diff: {
        name: input.name, host: input.host, port: input.port, security: input.security, username,
        passwordChanged: passwordEnc !== undefined, fromEmail: input.fromEmail, enabled: input.enabled, isDefault: makeDefault,
      },
    });
    const row = await tx.query(`SELECT ${VIEW_COLUMNS} FROM core_platform.mail_servers WHERE id = $1`, [id]);
    return toView(row.rows[0]);
  });
}

export async function setDefaultMailServer(ctx: TenantContext, id: string): Promise<void> {
  authorize(ctx, MAIL_MANAGE_PERMISSION);
  await withSystemTx(async (tx) => {
    const row = await tx.query<{ enabled: boolean }>("SELECT enabled FROM core_platform.mail_servers WHERE id = $1 FOR UPDATE", [id]);
    if (!row.rows[0]) throw new NotFoundError("Mail server not found.");
    if (!row.rows[0].enabled) throw new ConflictError("Switch the server on before making it the default.");
    await tx.query("UPDATE core_platform.mail_servers SET is_default = false WHERE is_default AND id <> $1", [id]);
    await tx.query("UPDATE core_platform.mail_servers SET is_default = true, updated_by = $2, updated_at = now() WHERE id = $1", [
      id,
      ctx.userId,
    ]);
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.default_changed",
      resourceType: "mail_server",
      resourceId: id,
    });
  });
}

export async function deleteMailServer(ctx: TenantContext, id: string): Promise<void> {
  authorize(ctx, MAIL_MANAGE_PERMISSION);
  await withSystemTx(async (tx) => {
    const row = await tx.query<{ name: string; is_default: boolean }>(
      "DELETE FROM core_platform.mail_servers WHERE id = $1 RETURNING name, is_default",
      [id]
    );
    if (!row.rows[0]) throw new NotFoundError("Mail server not found.");
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.server_removed",
      resourceType: "mail_server",
      resourceId: id,
      diff: { name: row.rows[0].name, wasDefault: row.rows[0].is_default },
    });
  });
}

/** Sends a test email through one server and records the outcome on it. */
export async function testMailServer(ctx: TenantContext, input: { id: string; to: string }) {
  authorize(ctx, MAIL_MANAGE_PERMISSION);
  const to = input.to.trim();
  if (!isValidEmail(to)) throw new ValidationError("Enter the address to send the test email to.");
  const server = await withSystemTx((tx) =>
    tx.query<{ name: string; host: string; enabled: boolean }>(
      "SELECT name, host, enabled FROM core_platform.mail_servers WHERE id = $1",
      [input.id]
    )
  );
  if (!server.rows[0]) throw new NotFoundError("Mail server not found.");
  if (!server.rows[0].enabled) throw new ConflictError("Switch the server on to test it.");

  const sentAt = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  const result = await sendMail({
    to,
    subject: "Test email from Cookhouse Admin",
    text: `This is a test from the Mail Servers page.\n\nServer: ${server.rows[0].name} (${server.rows[0].host})\nSent: ${sentAt} IST\n\nIf you can read this, the server works.`,
    html: `<p>This is a test from the <strong>Mail Servers</strong> page.</p><p>Server: ${escapeHtml(server.rows[0].name)} (${escapeHtml(
      server.rows[0].host
    )})<br>Sent: ${sentAt} IST</p><p>If you can read this, the server works.</p>`,
    purpose: "test",
    serverId: input.id,
    tenantId: ctx.tenantId,
    requestedBy: ctx.userId,
  });
  const ok = result.status === "SENT";
  const message = ok ? `Sent to ${to}` : result.error ?? result.status;
  await withSystemTx(async (tx) => {
    await tx.query(
      `UPDATE core_platform.mail_servers SET last_tested_at = now(), last_test_ok = $2, last_test_message = $3 WHERE id = $1`,
      [input.id, ok, message.slice(0, 500)]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "platform.mail.server_tested",
      resourceType: "mail_server",
      resourceId: input.id,
      diff: { ok, to },
    });
  });
  return { ok, message, deliveryId: result.deliveryId };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
