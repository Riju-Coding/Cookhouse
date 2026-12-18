import nodemailer from "nodemailer";
import { getEnv } from "@/src/core/config/env";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { SqlClient, TenantContext } from "@/src/core/db/types";
import { uuidv7 } from "@/src/core/security/crypto";
import { enqueueOutboxEventInTx } from "@/src/core/jobs/outbox-queue";

export interface NotificationInput {
  tenantId: string;
  recipientUserId: string;
  channel: "IN_APP" | "EMAIL" | "PUSH" | "WEBHOOK";
  title: string;
  body: string;
  referenceType?: string;
  referenceId?: string;
}

export async function queueNotificationInTx(tx: SqlClient, input: NotificationInput): Promise<string> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO core_platform.notifications (
       id, tenant_id, recipient_id, channel, title, body, reference_type, reference_id, status
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'QUEUED')`,
    [
      id,
      input.tenantId,
      input.recipientUserId,
      input.channel,
      input.title,
      input.body,
      input.referenceType ?? null,
      input.referenceId ?? null,
    ]
  );

  await enqueueOutboxEventInTx(tx, {
    tenantId: input.tenantId,
    eventType: `notify.${input.channel.toLowerCase()}`,
    aggregateType: "notification",
    aggregateId: id,
    payload: { ...input },
    idempotencyKey: `notify:${id}`,
  });

  return id;
}

export async function listMyNotifications(ctx: TenantContext, limit = 30) {
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      `SELECT id, channel, title, body, reference_type, reference_id, status, read_at, created_at
       FROM core_platform.notifications
       WHERE recipient_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [ctx.userId, Math.min(limit, 100)]
    );
    return res.rows;
  });
}

export function isSmtpConfigured(): boolean {
  return Boolean(getEnv().INHOUSE_SMTP_HOST);
}

type MailSender = (mail: { from: string; to: string; subject: string; html: string; text?: string }) => Promise<void>;
let mailSenderForTest: MailSender | null = null;
/** Tests capture outgoing mail instead of talking to an SMTP server. */
export function setMailSenderForTest(fn: MailSender | null) {
  mailSenderForTest = fn;
}

/** Sends one email. Returns false (and sends nothing) when no SMTP server is configured. */
export async function sendSmtpEmail(to: string, subject: string, html: string, text?: string): Promise<boolean> {
  const env = getEnv();
  const mail = { from: env.INHOUSE_SMTP_FROM, to, subject, html, ...(text ? { text } : {}) };
  if (mailSenderForTest) {
    await mailSenderForTest(mail);
    return true;
  }
  if (!env.INHOUSE_SMTP_HOST) return false;
  const transport = nodemailer.createTransport({
    host: env.INHOUSE_SMTP_HOST,
    port: env.INHOUSE_SMTP_PORT,
    secure: env.INHOUSE_SMTP_PORT === 465,
    ...(env.INHOUSE_SMTP_USER ? { auth: { user: env.INHOUSE_SMTP_USER, pass: env.INHOUSE_SMTP_PASS ?? "" } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  await transport.sendMail(mail);
  return true;
}
