/** Shared helpers for the IAM admin scripts (super admin bootstrap, user creation). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";

export function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
    const eq = line.indexOf("=");
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!process.env[key]) process.env[key] = val;
  }
}

export async function connectAdminClient() {
  loadEnvLocal();
  const connStr = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  if (!connStr) throw new Error("DATABASE_URL is not set (.env.local).");
  const url = new URL(connStr);
  const lower = connStr.toLowerCase();
  const useSsl = !connStr.includes("/cloudsql/") && (process.env.INHOUSE_DB_SSL === "true" || lower.includes("sslmode="));
  url.searchParams.delete("sslmode");
  url.searchParams.delete("uselibpqcompat");
  const client = new pg.Client({
    connectionString: url.toString(),
    ...(useSsl ? { ssl: { rejectUnauthorized: process.env.INHOUSE_DB_SSL_REJECT_UNAUTHORIZED === "true" } } : {}),
  });
  await client.connect();
  return client;
}

/** Same format as src/core/security/crypto.ts hashPassword(). */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const N = 16384, r = 8, p = 1;
  const derived = await new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, 64, { N, r, p }, (err, key) => (err ? reject(err) : resolve(key)))
  );
  return `scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/** 4 groups of 5 unambiguous characters, e.g. "Kq7mX-p3Tvr-..." (~110 bits). */
export function generatePassword() {
  const all = "abcdefghijkmnpqrstuvwxyz" + "ABCDEFGHJKLMNPQRSTUVWXYZ" + "23456789";
  for (;;) {
    const groups = [];
    for (let g = 0; g < 4; g++) {
      let s = "";
      for (let i = 0; i < 5; i++) s += all[crypto.randomInt(all.length)];
      groups.push(s);
    }
    const pw = groups.join("-");
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /[0-9]/.test(pw)) return pw;
  }
}

export async function requireMigration0025(client) {
  const col = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'core_iam' AND table_name = 'users' AND column_name = 'must_change_password'`
  );
  if (col.rowCount === 0) throw new Error("Migration 0025 is not applied yet. Run: node scripts/db-migrate.mjs");
}

/** Writes the temporary password to a private file in the user's home folder (never printed). */
export function writePasswordFile(email, password) {
  const file = path.join(os.homedir(), `INhouseFM-initial-password-${email.split("@")[0]}.txt`);
  fs.writeFileSync(
    file,
    [
      "INhouseFM / Cookhouse Admin - temporary password",
      "",
      `Account:  ${email}`,
      `Password: ${password}`,
      "",
      "Sign in at /login. You will be asked to choose your own password straight away.",
      "Hand this to the person privately, then delete this file.",
      "",
    ].join(os.EOL),
    { encoding: "utf8", mode: 0o600 }
  );
  return file;
}

export async function audit(client, actorUserId, action, resourceId, diff) {
  await client.query(
    `INSERT INTO core_platform.audit_logs (id, tenant_id, actor_user_id, action, resource_type, resource_id, diff_json)
     VALUES ($1, NULL, $2::uuid, $3, 'user', $4::text, $5::jsonb)`,
    [crypto.randomUUID(), actorUserId, action, resourceId, JSON.stringify(diff)]
  );
}
