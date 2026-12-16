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

export async function sendSmtpEmail(to: string, subject: string, html: string): Promise<void> {
  const env = getEnv();
  if (!env.INHOUSE_SMTP_HOST) return;
  const transport = nodemailer.createTransport({
    host: env.INHOUSE_SMTP_HOST,
    port: env.INHOUSE_SMTP_PORT,
    secure: env.INHOUSE_SMTP_PORT === 465,
  });
  await transport.sendMail({
    from: env.INHOUSE_SMTP_FROM,
    to,
    subject,
    html,
  });
}
