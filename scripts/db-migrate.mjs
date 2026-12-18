import fs from "fs";
import path from "path";
import crypto from "crypto";
import { Client } from "pg";

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
    const eqIdx = line.indexOf("=");
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val.replace(/\\n/g, "\n");
    }
  }
}

async function main() {
  loadEnvLocal();
  const connStr = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  if (!connStr) {
    throw new Error("DATABASE_MIGRATE_URL or DATABASE_URL must be set in .env.local or environment.");
  }

  const lower = connStr.toLowerCase();
  const useSsl =
    !connStr.includes("/cloudsql/") &&
    (process.env.INHOUSE_DB_SSL === "true" ||
      lower.includes("sslmode=require") ||
      lower.includes("sslmode=verify-ca") ||
      lower.includes("sslmode=verify-full") ||
      lower.includes("sslmode=no-verify"));

  const client = new Client({
    connectionString: connStr,
    ...(useSsl ? { ssl: { rejectUnauthorized: process.env.INHOUSE_DB_SSL_REJECT_UNAUTHORIZED === "true" } } : {}),
  });
  await client.connect();

  await client.query(`
    CREATE SCHEMA IF NOT EXISTS core_platform;
    CREATE TABLE IF NOT EXISTS core_platform.schema_migrations (
      filename TEXT PRIMARY KEY,
      sha256 CHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const migDir = path.resolve(process.cwd(), "db/migrations");
  const files = fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  // Same lock as the app's boot-time runner (src/core/db/migrator.ts): never two at once.
  // Session-level, released when the connection closes at the end of this script.
  await client.query("SELECT pg_advisory_lock(hashtext('inhousefm.schema_migrations'))");

  const existingRes = await client.query("SELECT filename, sha256 FROM core_platform.schema_migrations");
  const existing = new Map(existingRes.rows.map((r) => [r.filename, r.sha256]));

  let applied = 0;
  let skipped = 0;
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migDir, file), "utf8");
    const digest = crypto.createHash("sha256").update(sql, "utf8").digest("hex");
    if (existing.has(file)) {
      if (existing.get(file) !== digest) {
        throw new Error(`Checksum mismatch for already-applied migration: ${file}`);
      }
      skipped++;
      continue;
    }
    await client.query(sql);
    await client.query(
      "INSERT INTO core_platform.schema_migrations (filename, sha256) VALUES ($1, $2) ON CONFLICT (filename) DO NOTHING",
      [file, digest]
    );
    applied++;
    console.log(`[db:migrate] Applied ${file}`);
  }

  const countRes = await client.query(
    "SELECT COUNT(*)::int AS cnt FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')"
  );
  console.log(
    `[db:migrate] Complete. Applied=${applied}, Skipped=${skipped}, Total Tables=${countRes.rows[0].cnt}`
  );
  await client.end();
}

main().catch((err) => {
  console.error("[db:migrate] Failed:", err.message);
  process.exit(1);
});
