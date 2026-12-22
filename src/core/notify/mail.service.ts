/**
 * Platform mail system.
 *
 * Every email the platform sends goes through sendMail(): password resets today, menu
 * delivery with Excel attachments next. The SMTP server comes from the Mail Servers page
 * (core_platform.mail_servers, password encrypted with the app key); the INHOUSE_SMTP_*
 * variables are only a fallback for when no server has been set up there. Every attempt,
 * sent or failed, is written to the delivery log (core_platform.mail_deliveries).
 */
import nodemailer, { type SendMailOptions } from "nodemailer";
import { getEnv } from "@/src/core/config/env";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { ValidationError } from "@/src/core/errors/problem";
import { decryptSecret, uuidv7 } from "@/src/core/security/crypto";
import { assertSafeOutboundHttpsUrl } from "@/src/core/security/ssrf";
import { logger } from "@/src/core/observability/logger";

export type MailSecurity = "SSL" | "STARTTLS" | "NONE";

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface OutgoingMail {
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  subject: string;
  html?: string;
  text?: string;
  attachments?: MailAttachment[];
  /** What the email is for, shown in the delivery log: password_reset, test, menu_delivery, ... */
  purpose: string;
  tenantId?: string | null;
  requestedBy?: string | null;
  /** Send through this server instead of the default one. */
  serverId?: string;
  replyTo?: string;
  /** Mail Center send this email belongs to (core_platform.mail_batches). */
  batchId?: string;
}

export interface MailResult {
  status: "SENT" | "FAILED" | "NOT_CONFIGURED";
  deliveryId: string;
  messageId?: string;
  error?: string;
  server?: string;
}

/** The SMTP connection details actually used for one send. */
export interface ResolvedMailServer {
  id: string | null;
  label: string;
  host: string;
  port: number;
  security: MailSecurity;
  username: string | null;
  password: string | null;
  fromName: string | null;
  fromEmail: string;
  replyTo: string | null;
}

export const MAX_RECIPIENTS = 50;
export const MAX_ATTACHMENTS = 10;
/** Raw bytes; base64 adds about a third, and most providers stop at 25 MB per message. */
export const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;

const EMAIL_RE = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/;

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

/** Host names only (no URLs, no private or loopback addresses). */
export function assertSafeMailHost(host: string): void {
  if (!/^[a-z0-9.-]{1,253}$/i.test(host) || host.startsWith(".") || host.endsWith(".")) {
    throw new ValidationError("Mail server host must be a host name such as smtp.gmail.com.");
  }
  assertSafeOutboundHttpsUrl(`https://${host}`, "Mail server host");
}

function noHeaderBreaks(value: string, label: string): string {
  if (/[\r\n]/.test(value)) throw new ValidationError(`${label} must be on one line.`);
  return value;
}

function recipientList(value: string | string[] | undefined, label: string): string[] {
  const list = (Array.isArray(value) ? value : value ? value.split(/[,;]/) : []).map((s) => s.trim()).filter(Boolean);
  for (const r of list) {
    if (!isValidEmail(r)) throw new ValidationError(`${label}: "${r}" is not a valid email address.`);
  }
  return list;
}

type Transport = (server: ResolvedMailServer, message: SendMailOptions) => Promise<{ messageId?: string }>;

let transportForTest: Transport | null = null;
/** Tests capture outgoing mail (with the server it would have used) instead of using SMTP. */
export function setMailTransportForTest(fn: Transport | null) {
  transportForTest = fn;
}

const smtpTransport: Transport = async (server, message) => {
  assertSafeMailHost(server.host);
  const transport = nodemailer.createTransport({
    host: server.host,
    port: server.port,
    secure: server.security === "SSL",
    requireTLS: server.security === "STARTTLS",
    ignoreTLS: server.security === "NONE",
    ...(server.username ? { auth: { user: server.username, pass: server.password ?? "" } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    tls: { minVersion: "TLSv1.2", servername: server.host },
  });
  const info = await transport.sendMail(message);
  return { messageId: info.messageId };
};

type ServerRow = {
  id: string;
  name: string;
  host: string;
  port: number;
  security: MailSecurity;
  username: string | null;
  password_enc: Buffer | null;
  from_name: string | null;
  from_email: string;
  reply_to: string | null;
};

function fromRow(r: ServerRow): ResolvedMailServer {
  return {
    id: r.id,
    label: r.name,
    host: r.host,
    port: r.port,
    security: r.security,
    username: r.username,
    password: r.password_enc ? decryptSecret(r.password_enc) : null,
    fromName: r.from_name,
    fromEmail: r.from_email,
    replyTo: r.reply_to,
  };
}

function fromEnv(): ResolvedMailServer | null {
  const env = getEnv();
  if (!env.INHOUSE_SMTP_HOST) return null;
  const m = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(env.INHOUSE_SMTP_FROM);
  return {
    id: null,
    label: "Vercel variables (INHOUSE_SMTP_*)",
    host: env.INHOUSE_SMTP_HOST,
    port: env.INHOUSE_SMTP_PORT,
    security: env.INHOUSE_SMTP_PORT === 465 ? "SSL" : "STARTTLS",
    username: env.INHOUSE_SMTP_USER ?? null,
    password: env.INHOUSE_SMTP_PASS ?? null,
    fromName: m ? m[1] || null : null,
    fromEmail: m ? m[2] : env.INHOUSE_SMTP_FROM,
    replyTo: null,
  };
}

const SERVER_COLUMNS = "id, name, host, port, security, username, password_enc, from_name, from_email, reply_to";

/** The server a send would use: the given one, else the default, else the variables. */
export async function resolveMailServer(serverId?: string): Promise<ResolvedMailServer | null> {
  const row = await withSystemTx(async (tx) => {
    const res = serverId
      ? await tx.query<ServerRow>(
          `SELECT ${SERVER_COLUMNS} FROM core_platform.mail_servers WHERE id = $1 AND enabled`,
          [serverId]
        )
      : await tx.query<ServerRow>(
          `SELECT ${SERVER_COLUMNS} FROM core_platform.mail_servers WHERE is_default AND enabled LIMIT 1`
        );
    return res.rows[0] ?? null;
  });
  if (row) return fromRow(row);
  if (serverId) throw new ValidationError("That mail server does not exist or is switched off.");
  return fromEnv();
}

/** Where mail currently goes, for the health check and the setup page. Never includes secrets. */
export async function describeMailSetup(): Promise<{ source: "dashboard" | "variables" | "none"; server: string | null }> {
  const row = await withSystemTx((tx) =>
    tx.query<{ name: string; host: string }>(
      "SELECT name, host FROM core_platform.mail_servers WHERE is_default AND enabled LIMIT 1"
    )
  );
  if (row.rows[0]) return { source: "dashboard", server: `${row.rows[0].name} (${row.rows[0].host})` };
  const env = fromEnv();
  return env ? { source: "variables", server: env.host } : { source: "none", server: null };
}

function scrubError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/(pass(word)?|auth)[^\s]*\s*[:=]\s*\S+/gi, "$1=<redacted>").slice(0, 500);
}

/**
 * Sends one email and records it in the delivery log. Never throws for delivery problems:
 * the result says SENT, FAILED (with the server's error) or NOT_CONFIGURED. Throws only for
 * invalid input (bad address, too many or too large attachments).
 */
export async function sendMail(mail: OutgoingMail): Promise<MailResult> {
  const to = recipientList(mail.to, "To");
  const cc = recipientList(mail.cc, "Cc");
  const bcc = recipientList(mail.bcc, "Bcc");
  if (to.length === 0) throw new ValidationError("Add at least one recipient.");
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) {
    throw new ValidationError(`At most ${MAX_RECIPIENTS} recipients per email.`);
  }
  const subject = noHeaderBreaks(mail.subject.trim(), "Subject").slice(0, 300);
  if (!subject) throw new ValidationError("Add a subject.");
  if (!mail.html && !mail.text) throw new ValidationError("The email has no body.");
  const attachments = mail.attachments ?? [];
  if (attachments.length > MAX_ATTACHMENTS) throw new ValidationError(`At most ${MAX_ATTACHMENTS} attachments.`);
  const attachmentBytes = attachments.reduce((n, a) => n + a.content.length, 0);
  if (attachmentBytes > MAX_ATTACHMENT_BYTES) {
    throw new ValidationError(`Attachments are ${(attachmentBytes / 1048576).toFixed(1)} MB; the limit is 18 MB per email.`);
  }
  for (const a of attachments) noHeaderBreaks(a.filename, "Attachment name");
  if (mail.replyTo && !isValidEmail(mail.replyTo)) throw new ValidationError("Reply-to is not a valid email address.");

  const started = Date.now();
  let server: ResolvedMailServer | null = null;
  let status: MailResult["status"];
  let messageId: string | undefined;
  let error: string | undefined;
  try {
    server = await resolveMailServer(mail.serverId);
    if (!server) {
      status = "NOT_CONFIGURED";
      error = "No mail server is set up. Add one on the Mail Servers page.";
    } else {
      const send = transportForTest ?? smtpTransport;
      const result = await send(server, {
        from: server.fromName ? { name: server.fromName, address: server.fromEmail } : server.fromEmail,
        to,
        cc: cc.length ? cc : undefined,
        bcc: bcc.length ? bcc : undefined,
        replyTo: mail.replyTo ?? server.replyTo ?? undefined,
        subject,
        html: mail.html,
        text: mail.text,
        attachments: attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
      });
      status = "SENT";
      messageId = result.messageId;
    }
  } catch (err) {
    if (err instanceof ValidationError && mail.serverId && !server) throw err;
    status = "FAILED";
    error = scrubError(err);
  }

  const deliveryId = uuidv7();
  try {
    await withSystemTx((tx) =>
      tx.query(
        `INSERT INTO core_platform.mail_deliveries (id, server_id, server_label, purpose, tenant_id, requested_by,
           recipients, subject, attachment_names, attachment_bytes, status, provider_message_id, error, duration_ms, batch_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          deliveryId,
          server?.id ?? null,
          server ? (server.id ? server.label : "env") : null,
          mail.purpose.slice(0, 60),
          mail.tenantId ?? null,
          mail.requestedBy ?? null,
          [...to, ...cc, ...bcc],
          subject,
          attachments.map((a) => a.filename),
          attachmentBytes,
          status,
          messageId ?? null,
          error ?? null,
          Date.now() - started,
          mail.batchId ?? null,
        ]
      )
    );
  } catch (logErr) {
    logger.error("Could not write the mail delivery log", { meta: { error: scrubError(logErr) } });
  }
  if (status !== "SENT") {
    logger.error("Email not delivered", { meta: { purpose: mail.purpose, status, error } });
  }
  return { status, deliveryId, messageId, error, server: server?.label };
}
