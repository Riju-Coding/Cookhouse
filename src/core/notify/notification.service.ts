import { sendMail } from "@/src/core/notify/mail.service";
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

/**
 * Sends one notification email through the platform mail system (Mail Servers page).
 * Returns true when it was sent; the delivery log has the details either way.
 */
export async function sendSmtpEmail(to: string, subject: string, html: string, text?: string): Promise<boolean> {
  const result = await sendMail({ to, subject, html, text, purpose: "notification" });
  return result.status === "SENT";
}
