import fs from "fs";
import path from "path";
import { Pool, type PoolClient } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { getEnv } from "@/src/core/config/env";
import type { QueryResult, QueryResultRow, SqlClient } from "@/src/core/db/types";

let pgPool: Pool | null = null;
let pgliteInstance: PGlite | null = null;
let pgliteLockChain: Promise<void> = Promise.resolve();

function wrapPgClient(client: Pool | PoolClient): SqlClient {
  return {
    async query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
      const res = await client.query<T>(text, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    },
    async exec(sql: string): Promise<void> {
      await client.query(sql);
    },
  };
}

function wrapPglite(db: PGlite): SqlClient {
  return {
    async query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
      const res = await db.query<T>(text, params);
      return { rows: res.rows, rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0) };
    },
    async exec(sql: string): Promise<void> {
      await db.exec(sql);
    },
  };
}

async function getPglite(): Promise<PGlite> {
  if (pgliteInstance) return pgliteInstance;
  const env = getEnv();
  if (env.NODE_ENV === "test" || env.INHOUSE_PGLITE_DIR === "memory://") {
    pgliteInstance = new PGlite();
  } else {
    const dir = path.resolve(process.cwd(), env.INHOUSE_PGLITE_DIR);
    fs.mkdirSync(dir, { recursive: true });
    pgliteInstance = new PGlite(dir);
  }
  await pgliteInstance.waitReady;
  return pgliteInstance;
}

export function resolvePgSslConfig(
  connStr: string,
  sslMode = "auto",
  rejectUnauthorized = false
): false | { rejectUnauthorized: boolean } | undefined {
  if (!connStr || connStr.includes("/cloudsql/")) return undefined;
  const lower = connStr.toLowerCase();
  if (sslMode === "false" || lower.includes("sslmode=disable")) return false;
  if (
    sslMode === "true" ||
    lower.includes("sslmode=require") ||
    lower.includes("sslmode=verify-ca") ||
    lower.includes("sslmode=verify-full") ||
    lower.includes("sslmode=no-verify")
  ) {
    return { rejectUnauthorized };
  }
  return undefined;
}

export function getPgPool(): Pool {
  if (pgPool) return pgPool;
  const env = getEnv();
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required when INHOUSE_DB_ENGINE=pg");
  }
  const ssl = resolvePgSslConfig(
    env.DATABASE_URL,
    env.INHOUSE_DB_SSL,
    env.INHOUSE_DB_SSL_REJECT_UNAUTHORIZED
  );
  pgPool = new Pool({
    connectionString: env.DATABASE_URL,
    ...(ssl !== undefined ? { ssl } : {}),
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
  });
  return pgPool;
}

/**
 * Executes `fn` inside a serialized transaction boundary appropriate for either
 * production `pg.Pool` (PgBouncer-safe) or local/test `@electric-sql/pglite`.
 */
export async function runInTransaction<T>(fn: (client: SqlClient) => Promise<T>): Promise<T> {
  const env = getEnv();
  if (env.INHOUSE_DB_ENGINE === "pg") {
    const client = await getPgPool().connect();
    const wrapped = wrapPgClient(client);
    try {
      await wrapped.query("BEGIN");
      const result = await fn(wrapped);
      await wrapped.query("COMMIT");
      return result;
    } catch (err) {
      await wrapped.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // Serialize single-connection PGlite transactions cleanly
  let releaseLock!: () => void;
  const nextLock = new Promise<void>((res) => {
    releaseLock = res;
  });
  const prevLock = pgliteLockChain;
  pgliteLockChain = prevLock.then(() => nextLock);
  await prevLock;

  try {
    const db = await getPglite();
    const wrapped = wrapPglite(db);
    await wrapped.query("BEGIN");
    try {
      const result = await fn(wrapped);
      await wrapped.query("COMMIT");
      return result;
    } catch (err) {
      await wrapped.query("ROLLBACK").catch(() => {});
      throw err;
    }
  } finally {
    releaseLock();
  }
}

export async function getRawSqlClient(): Promise<SqlClient> {
  const env = getEnv();
  if (env.INHOUSE_DB_ENGINE === "pg") {
    return wrapPgClient(getPgPool());
  }
  return wrapPglite(await getPglite());
}

export async function resetTestDatabase(): Promise<void> {
  if (pgliteInstance) {
    await pgliteInstance.close().catch(() => {});
    pgliteInstance = null;
  }
  pgliteLockChain = Promise.resolve();
}

export async function closeDbPools(): Promise<void> {
  if (pgPool) {
    await pgPool.end().catch(() => {});
    pgPool = null;
  }
  await resetTestDatabase();
}
