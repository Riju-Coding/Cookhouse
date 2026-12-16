import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { getRawSqlClient } from "@/src/core/db/pool";
import { getEnv } from "@/src/core/config/env";
import { cacheGetJson, cacheSetJson } from "@/src/core/cache/redis-cache";

export const GET = withApiHandler({ requireAuth: false }, async () => {
  const dbStart = Date.now();
  await ensureCoreDbReady();
  const db = await getRawSqlClient();
  const [migRes, tblRes] = await Promise.all([
    db.query<{ filename: string }>(
      "SELECT filename FROM core_platform.schema_migrations ORDER BY filename"
    ),
    db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"
    ),
  ]);
  const dbLatencyMs = Date.now() - dbStart;
  const env = getEnv();

  const cacheStart = Date.now();
  const cacheMode = await cacheSetJson("platform:health:ping", { ts: cacheStart }, 15);
  const cacheRead = await cacheGetJson<{ ts: number }>("platform:health:ping");
  const cacheLatencyMs = Date.now() - cacheStart;

  return NextResponse.json({
    status: "ok",
    platform: "INhouseFM",
    stage: "Cloud SQL Cutover Ready",
    dbEngine: env.INHOUSE_DB_ENGINE,
    dbLatencyMs,
    tableCount: Number(tblRes.rows[0]?.count || 0),
    migrationsApplied: migRes.rows.map((r) => r.filename),
    firebaseBridgeEnabled: env.INHOUSE_FIREBASE_BRIDGE_ENABLED,
    firestoreMirrorDisabled: env.NEXT_PUBLIC_DISABLE_FIRESTORE_MIRROR,
    cache: {
      backend: cacheMode,
      hitSource: cacheRead.source,
      latencyMs: cacheLatencyMs,
    },
    uptimeSeconds: Math.round(process.uptime()),
  });
});
