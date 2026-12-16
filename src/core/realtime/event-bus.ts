import { EventEmitter } from "node:events";
import IORedis from "ioredis";
import { getEnv } from "@/src/core/config/env";

export type LiveEventTopic =
  | "ticket"
  | "notification"
  | "approval"
  | "attendance"
  | "session"
  | "stock";

export interface LiveEventPayload {
  id: string;
  topic: LiveEventTopic;
  action: "created" | "updated" | "deleted" | "alert";
  entityId?: string;
  companyId?: string;
  vendorId?: string;
  userId?: string;
  summary?: string;
  ts: string;
}

const REDIS_CHANNEL = "inhousefm:live_events";
const localBus = new EventEmitter();
localBus.setMaxListeners(500);

let pubClient: IORedis | null = null;
let subClient: IORedis | null = null;
let subInitialized = false;

function getPubClient(): IORedis | null {
  const env = getEnv();
  if (!env.REDIS_URL) return null;
  if (!pubClient) {
    pubClient = new IORedis(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 750,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    pubClient.on("error", () => {});
  }
  return pubClient;
}

async function ensureRedisSubscriber(): Promise<void> {
  if (subInitialized) return;
  const env = getEnv();
  if (!env.REDIS_URL) return;
  subInitialized = true;
  try {
    subClient = new IORedis(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
      retryStrategy: () => null,
    });
    subClient.on("error", () => {});
    await subClient.connect();
    await subClient.subscribe(REDIS_CHANNEL);
    subClient.on("message", (_chan, raw) => {
      try {
        const parsed = JSON.parse(raw) as LiveEventPayload;
        localBus.emit("event", parsed);
      } catch {
        // ignore malformed pubsub event
      }
    });
  } catch {
    subInitialized = false;
    subClient = null;
  }
}

/**
 * Publishes a lightweight real-time UI invalidation/activity event to SSE subscribers
 * across the local process and Redis Pub/Sub (when configured).
 */
export async function publishLiveEvent(
  event: Omit<LiveEventPayload, "id" | "ts">
): Promise<LiveEventPayload> {
  const full: LiveEventPayload = {
    ...event,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: new Date().toISOString(),
  };

  localBus.emit("event", full);

  const pub = getPubClient();
  if (pub) {
    try {
      if ((pub.status as string) === "wait" || (pub.status as string) === "close") {
        await pub.connect();
      }
      if ((pub.status as string) === "ready") {
        await pub.publish(REDIS_CHANNEL, JSON.stringify(full));
      }
    } catch {
      // Redis publish is best-effort; local emitter already delivered within this instance
    }
  }
  return full;
}

/**
 * Subscribes an authenticated caller to live UI events (filtered cleanly if scoped).
 */
export async function subscribeLiveEvents(
  listener: (ev: LiveEventPayload) => void
): Promise<() => void> {
  await ensureRedisSubscriber();
  localBus.on("event", listener);
  return () => {
    localBus.off("event", listener);
  };
}
