import fs from "fs";
import path from "path";
import { getRawSqlClient } from "@/src/core/db/pool";
import { sha256Hex } from "@/src/core/security/crypto";
import { logger } from "@/src/core/observability/logger";

export interface MigrationReport {
  applied: string[];
  skipped: string[];
}

export async function runMigrations(
  migrationsDir = path.resolve(process.cwd(), "db/migrations")
): Promise<MigrationReport> {
  const client = await getRawSqlClient();

  await client.exec(`
    CREATE SCHEMA IF NOT EXISTS core_platform;
    CREATE TABLE IF NOT EXISTS core_platform.schema_migrations (
      filename TEXT PRIMARY KEY,
      sha256 CHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const existing = await client.query<{ filename: string; sha256: string }>(
    "SELECT filename, sha256 FROM core_platform.schema_migrations ORDER BY filename"
  );
  const appliedMap = new Map(existing.rows.map((r) => [r.filename, r.sha256]));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const fullPath = path.join(migrationsDir, file);
    const sql = fs.readFileSync(fullPath, "utf8");
    const digest = sha256Hex(sql);

    const prevHash = appliedMap.get(file);
    if (prevHash) {
      if (prevHash !== digest) {
        throw new Error(`Migration checksum mismatch for ${file}. Never edit applied migrations.`);
      }
      skipped.push(file);
      continue;
    }

    await client.exec(sql);
    await client.query(
      "INSERT INTO core_platform.schema_migrations (filename, sha256) VALUES ($1, $2)",
      [file, digest]
    );
    applied.push(file);
    logger.info("Applied migration", { meta: { file, digest } });
  }

  return { applied, skipped };
}
