#!/usr/bin/env node
/**
 * Copy the live (production) database into the testing database so testers work on
 * realistic data without being able to touch production.
 *
 *   node scripts/db-clone-to-staging.mjs                 # dry run: shows what would happen
 *   node scripts/db-clone-to-staging.mjs --apply         # create/refresh inhousefm_staging
 *   node scripts/db-clone-to-staging.mjs --target other_db --apply
 *
 * Safety:
 *  - The source is read inside a READ ONLY, REPEATABLE READ transaction (one consistent
 *    snapshot, no writes possible).
 *  - The target must not be the source database and its name must contain "staging" or "test".
 *  - The target schema is built by the normal migrations (scripts/db-migrate.mjs), then
 *    every table is emptied and refilled; nothing else on the instance is touched.
 * No PostgreSQL client tools are needed (no pg_dump/psql).
 */
import { spawnSync } from "child_process";
import { createRequire } from "module";
import { loadEnvLocal } from "./lib/iam-script-utils.mjs";

const require = createRequire(import.meta.url);
const { Client } = require("pg");

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const targetName = args.includes("--target") ? args[args.indexOf("--target") + 1] : "inhousefm_staging";
const BATCH = 5000;

function urlWithDatabase(url, db) {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

function clientFor(url) {
  const lower = url.toLowerCase();
  const ssl = /sslmode=(require|verify-ca|verify-full|no-verify)/.test(lower) || process.env.INHOUSE_DB_SSL === "true";
  return new Client({ connectionString: url, ssl: ssl ? { rejectUnauthorized: false } : undefined });
}

const q = (ident) => `"${ident.replace(/"/g, '""')}"`;

async function main() {
  loadEnvLocal();
  const sourceUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  if (!sourceUrl) throw new Error("DATABASE_MIGRATE_URL or DATABASE_URL must be set.");
  const sourceName = new URL(sourceUrl).pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(targetName)) throw new Error("Target database name may only use a-z, 0-9 and _.");
  if (targetName === sourceName) throw new Error("Target database must differ from the source database.");
  if (!/staging|test/.test(targetName)) throw new Error('Target database name must contain "staging" or "test".');
  const targetUrl = urlWithDatabase(sourceUrl, targetName);

  const source = clientFor(sourceUrl);
  await source.connect();
  await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");

  const tables = (
    await source.query(`
      SELECT n.nspname AS schema, c.relname AS name,
             (SELECT reltuples::bigint FROM pg_class WHERE oid = c.oid) AS estimate
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
        AND NOT (n.nspname = 'core_platform' AND c.relname = 'schema_migrations')
      ORDER BY 1, 2`)
  ).rows;

  console.log(`Source: ${sourceName}   Target: ${targetName}`);
  console.log(`Tables to copy: ${tables.length}`);
  if (!apply) {
    console.log("\nDRY RUN: nothing was written. Re-run with --apply.");
    await source.query("ROLLBACK");
    await source.end();
    return;
  }

  // 1. Create the target database if needed (outside any transaction).
  const admin = clientFor(sourceUrl);
  await admin.connect();
  const exists = (await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [targetName])).rowCount > 0;
  if (!exists) {
    await admin.query(`CREATE DATABASE ${q(targetName)}`);
    console.log(`Created database ${targetName}`);
  }
  await admin.end();

  // 2. Same schema as production, through the normal migration runner.
  const mig = spawnSync(process.execPath, ["scripts/db-migrate.mjs"], {
    env: { ...process.env, DATABASE_MIGRATE_URL: targetUrl, DATABASE_URL: targetUrl },
    stdio: "inherit",
  });
  if (mig.status !== 0) throw new Error("Migrations on the target database failed.");

  // 3. Empty the target, then copy table by table with FK checks deferred to the end.
  const target = clientFor(targetUrl);
  await target.connect();
  // Cloud SQL does not allow session_replication_role, so instead (on the TARGET only):
  // make every FK deferrable for the copy, pause user triggers, then restore both exactly.
  // The source decides the final state, so an earlier interrupted run can never leave
  // constraints deferrable on the target.
  const sourceDeferrable = new Set(
    (
      await source.query(
        `SELECT conrelid::regclass::text || '.' || conname AS k FROM pg_constraint WHERE contype = 'f' AND condeferrable`
      )
    ).rows.map((r) => r.k)
  );
  const fks = (
    await target.query(`
      SELECT c.conrelid::regclass::text AS tbl, c.conname
      FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE c.contype = 'f' AND c.conparentid = 0 AND n.nspname NOT IN ('pg_catalog', 'information_schema')`)
  ).rows;
  const tableList = tables.map((t) => `${q(t.schema)}.${q(t.name)}`);

  const restore = async () => {
    for (const t of tableList) await target.query(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
    for (const fk of fks) {
      const keep = sourceDeferrable.has(`${fk.tbl}.${fk.conname}`);
      await target.query(`ALTER TABLE ${fk.tbl} ALTER CONSTRAINT ${q(fk.conname)} ${keep ? "DEFERRABLE" : "NOT DEFERRABLE"}`);
    }
  };

  // Cloud SQL does not allow session_replication_role, so instead (on the TARGET only):
  // make every FK deferrable for the copy, pause user triggers, then restore both.
  try {
    for (const fk of fks) {
      await target.query(`ALTER TABLE ${fk.tbl} ALTER CONSTRAINT ${q(fk.conname)} DEFERRABLE INITIALLY IMMEDIATE`);
    }
    for (const t of tableList) await target.query(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  } catch (err) {
    await restore();
    throw err;
  }

  const report = [];
  let seqs = [];
  try {
    await target.query("BEGIN");
    await target.query("SET CONSTRAINTS ALL DEFERRED");
    await target.query(`TRUNCATE ${tableList.join(", ")} CASCADE`);

  for (const t of tables) {
    const full = `${q(t.schema)}.${q(t.name)}`;
    const cols = (
      await source.query(
        `SELECT a.attname FROM pg_attribute a
         WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
         ORDER BY a.attnum`,
        [full]
      )
    ).rows.map((r) => r.attname);
    const colList = cols.map(q).join(", ");
    const cursor = `c_${report.length}`;
    await source.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR SELECT row_to_json(x) AS j FROM (SELECT ${colList} FROM ${full}) x`);
    let copied = 0;
    for (;;) {
      const batch = await source.query(`FETCH ${BATCH} FROM ${cursor}`);
      if (batch.rowCount === 0) break;
      await target.query(
        `INSERT INTO ${full} (${colList}) OVERRIDING SYSTEM VALUE
         SELECT ${colList} FROM json_populate_recordset(NULL::${full}, $1::json)`,
        [JSON.stringify(batch.rows.map((r) => r.j))]
      );
      copied += batch.rowCount;
    }
    await source.query(`CLOSE ${cursor}`);
    report.push({ table: `${t.schema}.${t.name}`, copied });
  }

  // 4. Sequences follow the copied data.
  seqs = (
    await target.query(`
      SELECT s.seqrelid::regclass::text AS seq, a.attrelid::regclass::text AS tbl, a.attname AS col
      FROM pg_sequence s
      JOIN pg_depend d ON d.objid = s.seqrelid AND d.deptype IN ('a', 'i')
      JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid`)
  ).rows;
  for (const s of seqs) {
    await target.query(
      `SELECT setval($1, COALESCE((SELECT max(${q(s.col)}) FROM ${s.tbl}), 0) + 1, false)`,
      [s.seq]
    );
  }
    await target.query("COMMIT"); // deferred FK checks run here: any broken reference fails the copy
  } catch (err) {
    await target.query("ROLLBACK").catch(() => {});
    await restore();
    throw err;
  }
  await restore();
  await source.query("COMMIT");

  // 5. Verify row counts against the same snapshot moment (best effort: source is live).
  let mismatches = 0;
  for (const r of report) {
    const [schema, name] = r.table.split(".");
    const n = Number((await target.query(`SELECT count(*) FROM ${q(schema)}.${q(name)}`)).rows[0].count);
    if (n !== r.copied) {
      mismatches++;
      console.log(`  MISMATCH ${r.table}: copied ${r.copied}, target has ${n}`);
    }
  }
  const total = report.reduce((a, r) => a + r.copied, 0);
  console.log(`Copied ${total} rows across ${report.length} tables; ${seqs.length} sequences reset; mismatches: ${mismatches}.`);
  for (const r of report.filter((x) => x.copied > 0).sort((a, b) => b.copied - a.copied).slice(0, 8)) {
    console.log(`  ${r.table}: ${r.copied}`);
  }
  await target.end();
  await source.end();
}

main().catch((err) => {
  console.error("FAILED:", err.message);
  process.exit(1);
});
