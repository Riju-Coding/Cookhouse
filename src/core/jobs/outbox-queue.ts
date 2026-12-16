import { Queue } from "bullmq";
import IORedis from "ioredis";
import { getEnv } from "@/src/core/config/env";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { SqlClient } from "@/src/core/db/types";
import { uuidv7 } from "@/src/core/security/crypto";
import { logger } from "@/src/core/observability/logger";

export interface OutboxEventInput {
  tenantId: string | null;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
}

export type OutboxJobProcessor = (event: {
  id: string;
  tenantId: string | null;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}) => Promise<void>;

const inProcessHandlers = new Map<string, OutboxJobProcessor>();

export function registerOutboxHandler(eventType: string, handler: OutboxJobProcessor): void {
  inProcessHandlers.set(eventType, handler);
}

/**
 * Inserts an event into `core_platform.outbox_events` inside the caller's ACID transaction.
 */
export async function enqueueOutboxEventInTx(tx: SqlClient, input: OutboxEventInput): Promise<string> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO core_platform.outbox_events (
       id, tenant_id, event_type, aggregate_type, aggregate_id, payload_json, idempotency_key, status
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 'PENDING')
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [
      id,
      input.tenantId,
      input.eventType,
      input.aggregateType,
      input.aggregateId,
      JSON.stringify(input.payload),
      input.idempotencyKey,
    ]
  );
  return id;
}

let bullQueue: Queue | null = null;
let redisConn: IORedis | null = null;

function getBullQueue(): Queue | null {
  const env = getEnv();
  if (!env.REDIS_URL) return null;
  if (!redisConn) {
    redisConn = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
  }
  if (!bullQueue) {
    bullQueue = new Queue("inhousefm-events", {
      connection: redisConn as any,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: "exponential", delay: 30_000 },
        removeOnComplete: 500,
        removeOnFail: false, // keep Dead-Letter jobs inspectable
      },
    });
  }
  return bullQueue;
}

/**
 * Relays `PENDING` outbox rows either to Redis BullMQ (staging/prod) or
 * registered in-process async handlers (local/test without Redis).
 */
export async function relayPendingOutboxEvents(batchSize = 25): Promise<{
  dispatched: number;
  failed: number;
}> {
  const events = await withSystemTx(async (tx) => {
    const res = await tx.query<{
      id: string;
      tenant_id: string | null;
      event_type: string;
      aggregate_type: string;
      aggregate_id: string;
      payload_json: Record<string, unknown>;
      idempotency_key: string;
      attempts: number;
    }>(
      `SELECT id, tenant_id, event_type, aggregate_type, aggregate_id, payload_json, idempotency_key, attempts
       FROM core_platform.outbox_events
       WHERE status = 'PENDING' AND available_at <= now()
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [batchSize]
    );
    return res.rows;
  });

  const queue = getBullQueue();
  let dispatched = 0;
  let failed = 0;

  for (const ev of events) {
    try {
      if (queue) {
        await queue.add(
          ev.event_type,
          {
            id: ev.id,
            tenantId: ev.tenant_id,
            eventType: ev.event_type,
            aggregateType: ev.aggregate_type,
            aggregateId: ev.aggregate_id,
            payload: ev.payload_json,
          },
          { jobId: ev.idempotency_key }
        );
      } else {
        const handler = inProcessHandlers.get(ev.event_type);
        if (handler) {
          await handler({
            id: ev.id,
            tenantId: ev.tenant_id,
            eventType: ev.event_type,
            aggregateType: ev.aggregate_type,
            aggregateId: ev.aggregate_id,
            payload: ev.payload_json,
          });
        }
      }

      await withSystemTx((tx) =>
        tx.query(
          "UPDATE core_platform.outbox_events SET status = 'DISPATCHED', dispatched_at = now() WHERE id = $1",
          [ev.id]
        )
      );
      dispatched++;
    } catch (err) {
      const nextAttempt = ev.attempts + 1;
      const deadLetter = nextAttempt >= 5;
      await withSystemTx((tx) =>
        tx.query(
          `UPDATE core_platform.outbox_events
           SET attempts = $2,
               status = $3,
               available_at = now() + ($2 * interval '30 seconds')
           WHERE id = $1`,
          [ev.id, nextAttempt, deadLetter ? "FAILED" : "PENDING"]
        )
      );
      failed++;
      logger.error("Outbox dispatch failed", {
        tenantId: ev.tenant_id ?? undefined,
        meta: { eventId: ev.id, nextAttempt, deadLetter, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  return { dispatched, failed };
}
