/**
 * Create (or give SQL login to) a user, with one role in one organization.
 *
 *   node scripts/iam-create-user.mjs --email ravi@cookhouse.in --name "Ravi Kumar" --role vendor_store_keeper
 *   node scripts/iam-create-user.mjs ... --apply                     # dry run without --apply
 *   node scripts/iam-create-user.mjs ... --org cookhouse --designation "Store Keeper" --apply
 *   node scripts/iam-create-user.mjs ... --reset-password --apply   # issue a new temporary password
 *
 * Stock roles: vendor_stock_viewer (read-only), vendor_store_keeper (record purchases & issues),
 * vendor_stock_controller (also opening stock, deletes, imports, exports).
 * --org is an organization slug; without it the single active VENDOR organization is used.
 *
 * The temporary password is stored only as a hash, written to a file in your user folder
 * (never printed), and must be changed at first sign-in. Platform super admin is not
 * granted here (use iam-bootstrap-super-admin.mjs).
 */
import crypto from "node:crypto";
import {
  audit,
  connectAdminClient,
  generatePassword,
  hashPassword,
  requireMigration0025,
  writePasswordFile,
} from "./lib/iam-script-utils.mjs";

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const APPLY = process.argv.includes("--apply");
const RESET = process.argv.includes("--reset-password");
const email = (arg("email") || "").trim().toLowerCase();
const fullName = (arg("name") || "").trim();
const roleSlug = (arg("role") || "").trim();
const orgSlug = (arg("org") || "").trim();
const designation = (arg("designation") || "").trim() || null;

async function main() {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("--email is required (a valid address).");
  if (!roleSlug) throw new Error("--role is required, e.g. vendor_store_keeper.");
  if (roleSlug === "platform_super_admin") throw new Error("Use scripts/iam-bootstrap-super-admin.mjs for super admins.");

  const client = await connectAdminClient();
  try {
    await requireMigration0025(client);
    await client.query("BEGIN");
    const plan = [];

    const role = (await client.query(
      "SELECT id, name, org_type_scope::text AS org_type FROM core_iam.roles WHERE tenant_id IS NULL AND slug = $1",
      [roleSlug]
    )).rows[0];
    if (!role) throw new Error(`Role "${roleSlug}" not found. Start the app once so new system roles are seeded.`);

    const orgs = (await client.query(
      `SELECT id, display_name, org_type::text AS org_type, slug FROM core_tenancy.organizations
       WHERE status = 'ACTIVE' AND ($1 = '' AND org_type::text = $2 OR slug = $1)`,
      [orgSlug, role.org_type || "VENDOR"]
    )).rows;
    if (orgs.length !== 1) {
      throw new Error(
        orgSlug
          ? `Organization "${orgSlug}" not found or not active.`
          : `Expected one active ${role.org_type} organization, found ${orgs.length}. Pass --org <slug>.`
      );
    }
    const org = orgs[0];
    if (role.org_type && role.org_type !== org.org_type) {
      throw new Error(`Role ${roleSlug} is for ${role.org_type} organizations; ${org.display_name} is ${org.org_type}.`);
    }

    const actor = (await client.query("SELECT id FROM core_iam.users WHERE lower(email) = 'it-team@cookhouse.in'")).rows[0]?.id ?? null;

    let user = (await client.query(
      "SELECT id, status, full_name, (password_hash IS NOT NULL) AS has_password FROM core_iam.users WHERE lower(email) = $1 FOR UPDATE",
      [email]
    )).rows[0];
    let password = null;
    if (!user) {
      if (!fullName) throw new Error("--name is required for a new user.");
      user = { id: crypto.randomUUID(), status: "ACTIVE", has_password: false };
      await client.query(
        "INSERT INTO core_iam.users (id, email, full_name, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [user.id, email, fullName]
      );
      plan.push(`create user ${email} (${fullName})`);
    } else {
      plan.push(`user exists (${user.full_name}, ${user.status})`);
      if (user.status === "DISABLED") throw new Error("This account is DISABLED. Re-enable it deliberately first.");
    }

    if (!user.has_password || RESET) {
      password = generatePassword();
      await client.query(
        "UPDATE core_iam.users SET password_hash = $2, must_change_password = true, password_changed_at = NULL WHERE id = $1",
        [user.id, await hashPassword(password)]
      );
      const revoked = await client.query(
        `UPDATE core_iam.refresh_token_families SET revoked_at = now(), revoked_reason = 'temporary_password_issued'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.id]
      );
      plan.push("set a temporary password (hash only); must change at first sign-in");
      if (revoked.rowCount) plan.push(`revoke ${revoked.rowCount} existing session(s)`);
    } else {
      plan.push("keep existing password (pass --reset-password to issue a temporary one)");
    }

    let membership = (await client.query(
      "SELECT id, status FROM core_iam.org_memberships WHERE user_id = $1 AND tenant_id = $2",
      [user.id, org.id]
    )).rows[0];
    if (!membership) {
      membership = { id: crypto.randomUUID() };
      await client.query(
        `INSERT INTO core_iam.org_memberships (id, user_id, tenant_id, designation, status)
         VALUES ($1, $2, $3, $4, 'ACTIVE')`,
        [membership.id, user.id, org.id, designation ?? role.name]
      );
      plan.push(`add membership: ${org.display_name}`);
    } else if (membership.status !== "ACTIVE") {
      await client.query("UPDATE core_iam.org_memberships SET status = 'ACTIVE' WHERE id = $1", [membership.id]);
      plan.push(`re-activate membership: ${org.display_name}`);
    }

    const granted = await client.query(
      `INSERT INTO core_iam.membership_roles (membership_id, role_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [membership.id, role.id, actor]
    );
    plan.push(granted.rowCount ? `grant role ${role.name} in ${org.display_name}` : `role ${role.name} already held`);

    const perms = (await client.query(
      `SELECT DISTINCT psi.permission_key FROM core_iam.role_permission_sets rps
       JOIN core_iam.permission_set_items psi ON psi.set_id = rps.set_id WHERE rps.role_id = $1
       UNION SELECT permission_key FROM core_iam.role_permissions WHERE role_id = $1 ORDER BY 1`,
      [role.id]
    )).rows.map((r) => r.permission_key);

    await audit(client, actor, "iam.user.provisioned", user.id, { email, org: org.slug, role: roleSlug, steps: plan });

    console.log(`Plan for ${email}:`);
    for (const step of plan) console.log(`  - ${step}`);
    console.log(`  - resulting permissions from this role: ${perms.join(", ") || "(none)"}`);

    if (!APPLY) {
      await client.query("ROLLBACK");
      console.log("\nDRY RUN: nothing was written. Re-run with --apply.");
      return;
    }
    await client.query("COMMIT");
    if (password) {
      const file = writePasswordFile(email, password);
      console.log(`\nCOMMITTED. Temporary password file (not printed):\n  ${file}`);
    } else {
      console.log("\nCOMMITTED.");
    }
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
