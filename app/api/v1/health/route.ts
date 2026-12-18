import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { getRawSqlClient } from "@/src/core/db/pool";
import { getEnv } from "@/src/core/config/env";
import { cacheGetJson, cacheSetJson } from "@/src/core/cache/redis-cache";
import { describeMailSetup } from "@/src/core/notify/mail.service";

/** Settings a production deployment cannot run without. Names only are ever reported. */
const REQUIRED_IN_PRODUCTION = [
  "INHOUSE_DB_ENGINE",
  "DATABASE_URL",
  "INHOUSE_SESSION_SECRET",
  "INHOUSE_ENCRYPTION_KEY",
  "NEXT_PUBLIC_FIREBASE_API_KEY",
  "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
] as const;

/** Wanted on serverless hosts (Vercel): without them the app falls back to direct TCP. */
const RECOMMENDED_ON_SERVERLESS = ["INHOUSE_CLOUDSQL_INSTANCE", "INHOUSE_CLOUDSQL_CREDENTIALS_JSON"] as const;

function missing(names: readonly string[]): string[] {
  return names.filter((n) => !process.env[n] || !String(process.env[n]).trim());
}

/** Error class and code only; messages are trimmed and scrubbed of anything credential-shaped. */
function describeFailure(err: unknown) {
  const e = err as { name?: string; code?: string; message?: string };
  const message = String(e?.message ?? "")
    .replace(/[a-z]+:\/\/[^\s@]*@/gi, "<redacted>@")
    .replace(/-----BEGIN[\s\S]*?-----END[^-]*-----/g, "<redacted key>")
    .slice(0, 240);
  return { name: e?.name ?? "Error", code: e?.code ?? null, message };
}

export const GET = withApiHandler({ requireAuth: false }, async () => {
  const missingRequired = missing(REQUIRED_IN_PRODUCTION);
  const missingServerless = process.env.VERCEL ? missing(RECOMMENDED_ON_SERVERLESS) : [];

  let stage = "config";
  try {
    const env = getEnv();

    stage = "database";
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

    stage = "cache";
    const cacheStart = Date.now();
    const cacheMode = await cacheSetJson("platform:health:ping", { ts: cacheStart }, 15);
    const cacheRead = await cacheGetJson<{ ts: number }>("platform:health:ping");
    const cacheLatencyMs = Date.now() - cacheStart;

    const mail = await describeMailSetup().catch(() => ({ source: "unknown" as const }));

    return NextResponse.json({
      status: missingServerless.length ? "ok_with_warnings" : "ok",
      platform: "INhouseFM",
      stage: "Cloud SQL Cutover Ready",
      dbEngine: env.INHOUSE_DB_ENGINE,
      dbConnection: env.INHOUSE_CLOUDSQL_INSTANCE ? "cloud-sql-connector" : "direct-tcp",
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
      // Where emails (password resets, menus) go: a server set up on the Mail Servers page,
      // the INHOUSE_SMTP_* fallback variables, or nowhere yet.
      email: { configured: mail.source === "dashboard" || mail.source === "variables", source: mail.source },
      missingSettings: [...missingRequired, ...missingServerless],
      uptimeSeconds: Math.round(process.uptime()),
    });
  } catch (err) {
    return NextResponse.json(
      {
        status: "unhealthy",
        failedAt: stage,
        missingSettings: [...missingRequired, ...missingServerless],
        error: describeFailure(err),
      },
      { status: 503 }
    );
  }
});
