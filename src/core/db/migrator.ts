import fs from "fs";
import path from "path";
import { withDedicatedConnection } from "@/src/core/db/pool";
import type { SqlClient } from "@/src/core/db/types";
import { sha256Hex } from "@/src/core/security/crypto";
import { logger } from "@/src/core/observability/logger";

export interface MigrationReport {
  applied: string[];
  skipped: string[];
}

/** Same key in every instance: only one server applies migrations at a time. */
const MIGRATION_LOCK_SQL = "SELECT pg_advisory_lock(hashtext('inhousefm.schema_migrations'))";
const MIGRATION_UNLOCK_SQL = "SELECT pg_advisory_unlock(hashtext('inhousefm.schema_migrations'))";

async function appliedMigrations(client: SqlClient): Promise<Map<string, string>> {
  const existing = await client.query<{ filename: string; sha256: string }>(
    "SELECT filename, sha256 FROM core_platform.schema_migrations ORDER BY filename"
  );
  return new Map(existing.rows.map((r) => [r.filename, r.sha256]));
}

export async function runMigrations(
  migrationsDir = path.resolve(process.cwd(), "db/migrations")
): Promise<MigrationReport> {
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((file) => {
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      return { file, sql, digest: sha256Hex(sql) };
    });

  // One connection for the whole run: the advisory lock is held by this session, and
  // migrations bring their own BEGIN/COMMIT, so they cannot share an outer transaction.
  return withDedicatedConnection(async (client) => {
    await client.exec(`
      CREATE SCHEMA IF NOT EXISTS core_platform;
      CREATE TABLE IF NOT EXISTS core_platform.schema_migrations (
        filename TEXT PRIMARY KEY,
        sha256 CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const verify = (appliedMap: Map<string, string>) => {
      for (const { file, digest } of files) {
        const prev = appliedMap.get(file);
        if (prev && prev !== digest) {
          throw new Error(`Migration checksum mismatch for ${file}. Never edit applied migrations.`);
        }
      }
    };

    // Fast path (every cold start): nothing pending, no lock taken.
    let appliedMap = await appliedMigrations(client);
    verify(appliedMap);
    if (files.every(({ file }) => appliedMap.has(file))) {
      return { applied: [], skipped: files.map((f) => f.file) };
    }

    await client.query(MIGRATION_LOCK_SQL);
    try {
      // Another server may have applied them while we waited for the lock.
      appliedMap = await appliedMigrations(client);
      verify(appliedMap);

      const applied: string[] = [];
      const skipped: string[] = [];
      for (const { file, sql, digest } of files) {
        if (appliedMap.has(file)) {
          skipped.push(file);
          continue;
        }
        await client.exec(sql);
        await client.query("INSERT INTO core_platform.schema_migrations (filename, sha256) VALUES ($1, $2)", [
          file,
          digest,
        ]);
        applied.push(file);
        logger.info("Applied migration", { meta: { file, digest } });
      }
      return { applied, skipped };
    } finally {
      await client.query(MIGRATION_UNLOCK_SQL).catch(() => {});
    }
  });
}
