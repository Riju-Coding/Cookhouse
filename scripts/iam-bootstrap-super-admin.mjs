/**
 * One-time super admin bootstrap for Cloud SQL login.
 *
 *   node scripts/iam-bootstrap-super-admin.mjs                 # dry run (shows the plan, writes nothing)
 *   node scripts/iam-bootstrap-super-admin.mjs --apply         # do it
 *   node scripts/iam-bootstrap-super-admin.mjs --apply --email someone@cookhouse.in
 *
 * What it does (in one transaction):
 *   - generates a strong temporary password and stores ONLY its scrypt hash
 *   - marks the account "must change password" (the temporary password cannot open a session)
 *   - re-activates the account if needed and revokes any existing sessions
 *   - ensures memberships: Platform Operator org -> platform_super_admin,
 *     the Cookhouse vendor org -> vendor_owner
 *   - writes an audit log entry
 * The password is written to a file in your user folder (never printed). Delete the file
 * after your first sign-in.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const emailArgIdx = args.indexOf("--email");
const EMAIL = (emailArgIdx >= 0 ? args[emailArgIdx + 1] : "it-team@cookhouse.in").trim().toLowerCase();

function loadEnvLocal() {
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

/** Same format as src/core/security/crypto.ts hashPassword(). */
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const N = 16384, r = 8, p = 1;
  const derived = await new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, 64, { N, r, p }, (err, key) => (err ? reject(err) : resolve(key)))
  );
  return `scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/** 4 groups of 5 unambiguous characters, e.g. "Kq7mX-p3Tvr-..." (~110 bits). */
function generatePassword() {
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "23456789";
  const all = lower + upper + digits;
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

async function main() {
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

  try {
    const col = await client.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'core_iam' AND table_name = 'users' AND column_name = 'must_change_password'`
    );
    if (col.rowCount === 0) {
      throw new Error("Migration 0025 is not applied yet. Run: node scripts/db-migrate.mjs");
    }

    await client.query("BEGIN");

    let user = (await client.query(
      "SELECT id, status, full_name FROM core_iam.users WHERE lower(email) = $1 FOR UPDATE",
      [EMAIL]
    )).rows[0];
    const plan = [];
    if (!user) {
      user = { id: crypto.randomUUID(), status: "ACTIVE", full_name: "Cookhouse IT Team" };
      await client.query(
        "INSERT INTO core_iam.users (id, email, full_name, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [user.id, EMAIL, user.full_name]
      );
      plan.push(`create user ${EMAIL}`);
    } else if (user.status !== "ACTIVE") {
      await client.query("UPDATE core_iam.users SET status = 'ACTIVE' WHERE id = $1", [user.id]);
      plan.push(`re-activate account (was ${user.status})`);
    }

    const password = generatePassword();
    await client.query(
      `UPDATE core_iam.users
       SET password_hash = $2, must_change_password = true, password_changed_at = NULL
       WHERE id = $1`,
      [user.id, await hashPassword(password)]
    );
    plan.push("set a temporary password (scrypt hash only) and require a change on first sign-in");

    const revoked = await client.query(
      `UPDATE core_iam.refresh_token_families SET revoked_at = now(), revoked_reason = 'super_admin_bootstrap'
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [user.id]
    );
    if (revoked.rowCount) plan.push(`revoke ${revoked.rowCount} existing session(s)`);

    const wanted = [
      { orgType: "PLATFORM_OPERATOR", role: "platform_super_admin" },
      { orgType: "VENDOR", role: "vendor_owner" },
    ];
    for (const w of wanted) {
      const orgs = (await client.query(
        "SELECT id, display_name FROM core_tenancy.organizations WHERE org_type = $1 AND status = 'ACTIVE' ORDER BY created_at",
        [w.orgType]
      )).rows;
      if (orgs.length !== 1) {
        plan.push(`SKIP ${w.orgType}: expected exactly one active org, found ${orgs.length}`);
        continue;
      }
      const org = orgs[0];
      const role = (await client.query(
        "SELECT id FROM core_iam.roles WHERE tenant_id IS NULL AND slug = $1",
        [w.role]
      )).rows[0];
      if (!role) throw new Error(`System role ${w.role} not found (start the app once to seed roles).`);

      let membership = (await client.query(
        "SELECT id, status FROM core_iam.org_memberships WHERE user_id = $1 AND tenant_id = $2",
        [user.id, org.id]
      )).rows[0];
      if (!membership) {
        membership = { id: crypto.randomUUID(), status: "ACTIVE" };
        await client.query(
          `INSERT INTO core_iam.org_memberships (id, user_id, tenant_id, designation, status)
           VALUES ($1, $2, $3, 'IT Super Admin', 'ACTIVE')`,
          [membership.id, user.id, org.id]
        );
        plan.push(`add membership: ${org.display_name}`);
      } else if (membership.status !== "ACTIVE") {
        await client.query("UPDATE core_iam.org_memberships SET status = 'ACTIVE' WHERE id = $1", [membership.id]);
        plan.push(`re-activate membership: ${org.display_name}`);
      }
      const granted = await client.query(
        `INSERT INTO core_iam.membership_roles (membership_id, role_id, granted_by)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [membership.id, role.id, user.id]
      );
      if (granted.rowCount) plan.push(`grant ${w.role} in ${org.display_name}`);
    }

    await client.query(
      `INSERT INTO core_platform.audit_logs (id, tenant_id, actor_user_id, action, resource_type, resource_id, diff_json)
       VALUES ($1, NULL, $2::uuid, 'iam.super_admin.bootstrapped', 'user', $2::text, $3::jsonb)`,
      [crypto.randomUUID(), user.id, JSON.stringify({ email: EMAIL, steps: plan })]
    );

    console.log(`Plan for ${EMAIL}:`);
    for (const step of plan) console.log(`  - ${step}`);

    if (!APPLY) {
      await client.query("ROLLBACK");
      console.log("\nDRY RUN: nothing was written. Re-run with --apply.");
      return;
    }
    await client.query("COMMIT");

    const file = path.join(os.homedir(), `INhouseFM-initial-password-${EMAIL.split("@")[0]}.txt`);
    fs.writeFileSync(
      file,
      [
        "INhouseFM / Cookhouse Admin - temporary password",
        "",
        `Account:  ${EMAIL}`,
        `Password: ${password}`,
        "",
        "Sign in at /login (for local testing: http://localhost:3000/login).",
        "You will be asked to choose your own password straight away.",
        "Delete this file after you have signed in.",
        "",
      ].join(os.EOL),
      { encoding: "utf8", mode: 0o600 }
    );
    console.log(`\nCOMMITTED. The temporary password is in:\n  ${file}\n(It was not printed. Delete the file after your first sign-in.)`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`FAILED: ${err.message}`);
  process.exit(1);
});
