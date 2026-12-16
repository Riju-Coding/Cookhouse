import IORedis from "ioredis";
import { getEnv } from "@/src/core/config/env";

export type CacheHitSource = "redis" | "memory" | "miss";

interface MemoryEntry {
  json: string;
  expiresAt: number;
}

const memoryCache = new Map<string, MemoryEntry>();
const MAX_MEMORY_ENTRIES = 250;

let redisClient: IORedis | null = null;
let lastRedisFailureAt = 0;
const REDIS_RETRY_COOLDOWN_MS = 15_000;

function pruneMemoryCache(): void {
  const now = Date.now();
  for (const [k, v] of memoryCache.entries()) {
    if (v.expiresAt <= now) memoryCache.delete(k);
  }
  while (memoryCache.size > MAX_MEMORY_ENTRIES) {
    const firstKey = memoryCache.keys().next().value;
    if (!firstKey) break;
    memoryCache.delete(firstKey);
  }
}

async function getReadyRedis(): Promise<IORedis | null> {
  const env = getEnv();
  if (!env.REDIS_URL) return null;

  const now = Date.now();
  if (lastRedisFailureAt > 0 && now - lastRedisFailureAt < REDIS_RETRY_COOLDOWN_MS) {
    return null;
  }

  if (!redisClient) {
    redisClient = new IORedis(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 750,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    redisClient.on("error", () => {
      lastRedisFailureAt = Date.now();
    });
  }

  if (redisClient.status === "ready") {
    return redisClient;
  }

  try {
    if (redisClient.status === "wait" || redisClient.status === "close" || redisClient.status === "end") {
      await redisClient.connect();
    }
    return (redisClient.status as string) === "ready" ? redisClient : null;
  } catch {
    lastRedisFailureAt = Date.now();
    return null;
  }
}

/**
 * Reads a JSON-serialized entry from Redis (falling back to bounded in-memory TTL cache
 * when REDIS_URL is absent or unreachable).
 */
export async function cacheGetJson<T>(key: string): Promise<{ value: T | null; source: CacheHitSource }> {
  const redis = await getReadyRedis();
  if (redis) {
    try {
      const raw = await redis.get(key);
      if (raw) {
        return { value: JSON.parse(raw) as T, source: "redis" };
      }
    } catch {
      lastRedisFailureAt = Date.now();
    }
  }

  const mem = memoryCache.get(key);
  if (mem && mem.expiresAt > Date.now()) {
    return { value: JSON.parse(mem.json) as T, source: "memory" };
  }
  if (mem) memoryCache.delete(key);

  return { value: null, source: "miss" };
}

/**
 * Stores a JSON-serialized entry in Redis (and in-process TTL cache) for `ttlSec` seconds.
 */
export async function cacheSetJson<T>(key: string, value: T, ttlSec = 90): Promise<"redis" | "memory"> {
  const json = JSON.stringify(value);
  pruneMemoryCache();
  memoryCache.set(key, { json, expiresAt: Date.now() + ttlSec * 1000 });

  const redis = await getReadyRedis();
  if (redis) {
    try {
      await redis.set(key, json, "EX", ttlSec);
      return "redis";
    } catch {
      lastRedisFailureAt = Date.now();
    }
  }
  return "memory";
}

/**
 * Deletes all cached keys matching `prefix` from both Redis and in-memory fallback.
 */
export async function cacheDeleteByPrefix(prefix: string): Promise<void> {
  for (const k of Array.from(memoryCache.keys())) {
    if (k.startsWith(prefix)) memoryCache.delete(k);
  }

  const redis = await getReadyRedis();
  if (redis) {
    try {
      let cursor = "0";
      do {
        const [nextCursor, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 100);
        cursor = nextCursor;
        if (keys.length > 0) await redis.del(...keys);
      } while (cursor !== "0");
    } catch {
      lastRedisFailureAt = Date.now();
    }
  }
}

export async function resetCacheForTest(): Promise<void> {
  memoryCache.clear();
  if (redisClient) {
    try {
      await redisClient.quit();
    } catch {
      // Ignore cleanup errors
    }
    redisClient = null;
  }
  lastRedisFailureAt = 0;
}
