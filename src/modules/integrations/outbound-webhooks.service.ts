import crypto from "crypto";
import { z } from "zod";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { invalidateLegacyCollections } from "@/src/core/cache/legacy-collection-cache";
import { ForbiddenError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { decryptSecret, encryptSecret, randomToken, uuidv7 } from "@/src/core/security/crypto";
import { assertSafeOutboundHttpsUrl } from "@/src/core/security/ssrf";

export const WebhookProviderSchema = z.enum([
  "TALLY",
  "ZOHO_BOOKS",
  "XERO",
  "SAP",
  "SLACK",
  "TEAMS",
  "CUSTOM",
]);

export const WebhookEventTypeSchema = z.enum([
  "invoice.drafted",
  "invoice.finalized",
  "stock.variance_synced",
  "ticket.escalated",
  "compliance.alert",
]);

export type WebhookProvider = z.infer<typeof WebhookProviderSchema>;
export type WebhookEventType = z.infer<typeof WebhookEventTypeSchema>;

export const RegisterWebhookSchema = z.object({
  orgKey: z.string().min(1).max(80).optional(),
  name: z.string().min(2).max(120),
  provider: WebhookProviderSchema,
  targetUrl: z.string().url(),
  events: z.array(WebhookEventTypeSchema).min(1),
  signingSecret: z.string().min(12).max(256).optional(),
});

export const DispatchWebhookSchema = z.object({
  orgKey: z.string().min(1).max(80).optional(),
  eventType: WebhookEventTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  deliverHttp: z.boolean().default(false),
  webhookId: z.string().optional(),
});

interface StoredWebhookSubscription {
  id: string;
  name: string;
  provider: WebhookProvider;
  targetUrl: string;
  events: WebhookEventType[];
  secretEncB64: string;
  active: boolean;
  createdBy: string;
  createdAt: string;
}

export interface WebhookDeliveryRecord {
  deliveryId: string;
  webhookId: string;
  provider: WebhookProvider;
  eventType: WebhookEventType;
  targetUrl: string;
  status: "DELIVERED" | "FAILED" | "QUEUED_SIGNED";
  httpStatus: number | null;
  signatureHeader: string;
  timestampSec: number;
  errorMessage?: string;
  createdAt: string;
}

function assertWebhookManageRole(caller: LegacyCallerContext): void {
  if (!caller.isSuperAdmin && caller.userType !== "vendor_staff") {
    throw new ForbiddenError("Only Super Admins or Vendor Staff may manage ERP accounting webhooks.");
  }
}

function resolveOrgScope(caller: LegacyCallerContext, requestedOrgKey?: string): string {
  if (caller.isSuperAdmin && requestedOrgKey?.trim()) {
    return requestedOrgKey.trim();
  }
  if (caller.vendorId?.trim()) {
    return caller.vendorId.trim();
  }
  if (caller.companyIds?.length) {
    return caller.companyIds[0];
  }
  return "global";
}

function subsSettingKey(orgKey: string): string {
  return `outbound_webhooks:${orgKey}`;
}

function deliveriesSettingKey(orgKey: string): string {
  return `outbound_webhook_deliveries:${orgKey}`;
}

/**
 * Generates an HMAC-SHA256 signature header (`sha256=<hex>`) over `<timestampSec>.<rawBody>`.
 */
export function signOutboundWebhookPayload(
  rawBody: string,
  signingSecret: string,
  timestampSec: number
): string {
  const mac = crypto
    .createHmac("sha256", signingSecret)
    .update(`${timestampSec}.${rawBody}`, "utf8")
    .digest("hex");
  return `sha256=${mac}`;
}

async function readSubscriptions(
  orgKey: string
): Promise<StoredWebhookSubscription[]> {
  return withSystemTx(async (tx) => {
    const res = await tx.query<{ payload: { items?: StoredWebhookSubscription[] } }>(
      `SELECT payload FROM core_platform.legacy_settings WHERE setting_key = $1`,
      [subsSettingKey(orgKey)]
    );
    const items = res.rows[0]?.payload?.items;
    return Array.isArray(items) ? items : [];
  });
}

async function readDeliveries(orgKey: string): Promise<WebhookDeliveryRecord[]> {
  return withSystemTx(async (tx) => {
    const res = await tx.query<{ payload: { items?: WebhookDeliveryRecord[] } }>(
      `SELECT payload FROM core_platform.legacy_settings WHERE setting_key = $1`,
      [deliveriesSettingKey(orgKey)]
    );
    const items = res.rows[0]?.payload?.items;
    return Array.isArray(items) ? items : [];
  });
}

export async function listOutboundWebhooks(caller: LegacyCallerContext, orgKeyInput?: string) {
  assertWebhookManageRole(caller);
  await ensureCoreDbReady();
  const orgKey = resolveOrgScope(caller, orgKeyInput);

  const [subs, deliveries] = await Promise.all([
    readSubscriptions(orgKey),
    readDeliveries(orgKey),
  ]);

  return {
    orgKey,
    webhooks: subs.map((s) => ({
      id: s.id,
      name: s.name,
      provider: s.provider,
      targetUrl: s.targetUrl,
      events: s.events,
      active: s.active,
      hasSecret: Boolean(s.secretEncB64),
      createdBy: s.createdBy,
      createdAt: s.createdAt,
    })),
    recentDeliveries: deliveries.slice(0, 50),
  };
}

export async function registerOutboundWebhook(
  caller: LegacyCallerContext,
  rawInput: z.input<typeof RegisterWebhookSchema>
) {
  assertWebhookManageRole(caller);
  const input = RegisterWebhookSchema.parse(rawInput);
  assertSafeOutboundHttpsUrl(input.targetUrl, "Webhook targetUrl");

  await ensureCoreDbReady();
  const orgKey = resolveOrgScope(caller, input.orgKey);
  const plainSecret = input.signingSecret ?? `ihfm_whsec_${randomToken(24)}`;
  const secretEncB64 = encryptSecret(plainSecret).toString("base64");

  const entry: StoredWebhookSubscription = {
    id: `wh_${uuidv7().slice(0, 12)}`,
    name: input.name.trim(),
    provider: input.provider,
    targetUrl: input.targetUrl,
    events: Array.from(new Set(input.events)),
    secretEncB64,
    active: true,
    createdBy: caller.legacyUserId,
    createdAt: new Date().toISOString(),
  };

  await withSystemTx(async (tx) => {
    const curRes = await tx.query<{ payload: { items?: StoredWebhookSubscription[] } }>(
      `SELECT payload FROM core_platform.legacy_settings WHERE setting_key = $1 FOR UPDATE`,
      [subsSettingKey(orgKey)]
    );
    const existing = Array.isArray(curRes.rows[0]?.payload?.items)
      ? curRes.rows[0].payload.items
      : [];
    const updated = [entry, ...existing].slice(0, 50);

    await tx.query(
      `INSERT INTO core_platform.legacy_settings (setting_key, payload, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (setting_key) DO UPDATE
         SET payload = EXCLUDED.payload, updated_at = now()`,
      [subsSettingKey(orgKey), JSON.stringify({ items: updated })]
    );
  });
  await invalidateLegacyCollections("phase4", ["settings"]);

  return {
    id: entry.id,
    orgKey,
    name: entry.name,
    provider: entry.provider,
    targetUrl: entry.targetUrl,
    events: entry.events,
    active: entry.active,
    createdAt: entry.createdAt,
    // Returned only once upon registration unless user provided their own secret
    signingSecretPreview: input.signingSecret ? "********" : plainSecret,
  };
}

export async function deleteOutboundWebhook(
  caller: LegacyCallerContext,
  webhookId: string,
  orgKeyInput?: string
) {
  assertWebhookManageRole(caller);
  if (!webhookId?.trim()) {
    throw new ValidationError("webhookId is required.");
  }
  await ensureCoreDbReady();
  const orgKey = resolveOrgScope(caller, orgKeyInput);

  await withSystemTx(async (tx) => {
    const curRes = await tx.query<{ payload: { items?: StoredWebhookSubscription[] } }>(
      `SELECT payload FROM core_platform.legacy_settings WHERE setting_key = $1 FOR UPDATE`,
      [subsSettingKey(orgKey)]
    );
    const existing = Array.isArray(curRes.rows[0]?.payload?.items)
      ? curRes.rows[0].payload.items
      : [];
    const filtered = existing.filter((w) => w.id !== webhookId);
    if (filtered.length === existing.length) {
      throw new NotFoundError(`Webhook subscription "${webhookId}" not found.`);
    }

    await tx.query(
      `INSERT INTO core_platform.legacy_settings (setting_key, payload, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (setting_key) DO UPDATE
         SET payload = EXCLUDED.payload, updated_at = now()`,
      [subsSettingKey(orgKey), JSON.stringify({ items: filtered })]
    );
  });
  await invalidateLegacyCollections("phase4", ["settings"]);

  return { deleted: true as const, webhookId, orgKey };
}

export async function dispatchOutboundWebhookEvent(
  caller: LegacyCallerContext,
  rawInput: z.input<typeof DispatchWebhookSchema>
) {
  assertWebhookManageRole(caller);
  const input = DispatchWebhookSchema.parse(rawInput);
  await ensureCoreDbReady();
  const orgKey = resolveOrgScope(caller, input.orgKey);

  const subs = await readSubscriptions(orgKey);
  const matching = subs.filter(
    (s) =>
      s.active &&
      s.events.includes(input.eventType) &&
      (!input.webhookId || s.id === input.webhookId)
  );

  const deliveries: WebhookDeliveryRecord[] = [];
  const timestampSec = Math.floor(Date.now() / 1000);

  for (const sub of matching) {
    assertSafeOutboundHttpsUrl(sub.targetUrl, `Webhook ${sub.id} targetUrl`);
    const secret = decryptSecret(Buffer.from(sub.secretEncB64, "base64"));
    const bodyObj = {
      eventId: uuidv7(),
      eventType: input.eventType,
      provider: sub.provider,
      orgKey,
      timestamp: new Date(timestampSec * 1000).toISOString(),
      data: input.payload,
    };
    const rawBody = JSON.stringify(bodyObj);
    const signatureHeader = signOutboundWebhookPayload(rawBody, secret, timestampSec);

    let status: WebhookDeliveryRecord["status"] = "QUEUED_SIGNED";
    let httpStatus: number | null = null;
    let errorMessage: string | undefined;

    if (input.deliverHttp) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(sub.targetUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-inhousefm-event": input.eventType,
            "x-inhousefm-timestamp": String(timestampSec),
            "x-inhousefm-signature": signatureHeader,
          },
          body: rawBody,
          signal: controller.signal,
        });
        httpStatus = res.status;
        status = res.ok ? "DELIVERED" : "FAILED";
        if (!res.ok) {
          errorMessage = `HTTP ${res.status}`;
        }
      } catch (err) {
        status = "FAILED";
        errorMessage = err instanceof Error ? err.message : "Network delivery error";
      } finally {
        clearTimeout(timeout);
      }
    }

    deliveries.push({
      deliveryId: `del_${uuidv7().slice(0, 12)}`,
      webhookId: sub.id,
      provider: sub.provider,
      eventType: input.eventType,
      targetUrl: sub.targetUrl,
      status,
      httpStatus,
      signatureHeader,
      timestampSec,
      ...(errorMessage ? { errorMessage } : {}),
      createdAt: new Date().toISOString(),
    });
  }

  if (deliveries.length > 0) {
    await withSystemTx(async (tx) => {
      const curRes = await tx.query<{ payload: { items?: WebhookDeliveryRecord[] } }>(
        `SELECT payload FROM core_platform.legacy_settings WHERE setting_key = $1 FOR UPDATE`,
        [deliveriesSettingKey(orgKey)]
      );
      const existing = Array.isArray(curRes.rows[0]?.payload?.items)
        ? curRes.rows[0].payload.items
        : [];
      const updated = [...deliveries, ...existing].slice(0, 100);

      await tx.query(
        `INSERT INTO core_platform.legacy_settings (setting_key, payload, updated_at)
         VALUES ($1, $2::jsonb, now())
         ON CONFLICT (setting_key) DO UPDATE
           SET payload = EXCLUDED.payload, updated_at = now()`,
        [deliveriesSettingKey(orgKey), JSON.stringify({ items: updated })]
      );
    });
    await invalidateLegacyCollections("phase4", ["settings"]);
  }

  return {
    orgKey,
    eventType: input.eventType,
    matchedCount: matching.length,
    deliveries,
  };
}
