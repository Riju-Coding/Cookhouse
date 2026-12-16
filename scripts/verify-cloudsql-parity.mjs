import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    let v = trimmed.slice(eqIdx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

async function main() {
  loadEnvLocal();
  const dbUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL is required");

  const pool = new Pool({ connectionString: dbUrl });
  const pg = await pool.connect();

  try {
    const rlsRes = await pg.query(`
      SELECT schemaname, tablename, rowsecurity
      FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY schemaname, tablename
    `);

    const migRes = await pg.query(
      "SELECT count(*)::int AS total_migrations, max(filename) AS latest FROM core_platform.schema_migrations"
    );

    const legacyTables = rlsRes.rows.filter(
      (r) =>
        r.tablename.startsWith("legacy_") ||
        ["organizations", "users", "menu_items", "categories", "buildings", "vendors"].includes(r.tablename)
    );

    const counts = [];
    for (const r of legacyTables) {
      const cnt = await pg.query(`SELECT count(*)::int AS c FROM "${r.schemaname}"."${r.tablename}"`);
      counts.push({
        table: `${r.schemaname}.${r.tablename}`,
        rls: Boolean(r.rowsecurity),
        rows: cnt.rows[0].c,
      });
    }

    const rlsDisabledCount = rlsRes.rows.filter((r) => !r.rowsecurity && r.tablename !== "schema_migrations").length;

    console.log("Migrations:", migRes.rows[0]);
    console.log("Total user tables:", rlsRes.rows.length, "| Tables with RLS enabled:", rlsRes.rows.length - rlsDisabledCount);
    console.table(counts);

    const sslEnv = dbUrl.toLowerCase().includes("sslmode=");
    console.log("SECURITY NOTES:");
    console.log("- SSL parameter in DATABASE_URL:", sslEnv ? "present" : "missing (add ?sslmode=require for Cloud SQL TCP)");
    console.log(
      "- Session secret secure:",
      process.env.INHOUSE_SESSION_SECRET && !process.env.INHOUSE_SESSION_SECRET.startsWith("dev_only_")
        ? "OK"
        : "WARNING: set strong INHOUSE_SESSION_SECRET"
    );
    console.log(
      "- Encryption key secure:",
      process.env.INHOUSE_ENCRYPTION_KEY && !process.env.INHOUSE_ENCRYPTION_KEY.startsWith("dev_only_")
        ? "OK"
        : "WARNING: set strong INHOUSE_ENCRYPTION_KEY"
    );
  } finally {
    pg.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[verify-parity] Failed:", err);
  process.exit(1);
});
