import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { ensureSystemRolesSeeded, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import { createUserAccount, grantOrgMembership, loginWithPassword } from "@/src/core/iam/auth.service";
import {
  RESET_LINKS_PER_ACCOUNT_PER_HOUR,
  RESET_LINKS_PER_IP_PER_HOUR,
  requestPasswordReset,
  resetPasswordWithToken,
} from "@/src/core/iam/password-reset.service";
import { setMailTransportForTest } from "@/src/core/notify/mail.service";
import { sha256Hex, uuidv7 } from "@/src/core/security/crypto";
import { RateLimitError, UnauthorizedError } from "@/src/core/errors/problem";

const OLD = "Temp-Pass-2026-xY";
const NEW = "Saffron-Kitchen-48-Store";
const ORIGIN = "http://localhost:3000";
const outbox: Array<{ to: string; subject: string; html: string; text?: string }> = [];

function lastLinkSecret(): string {
  const mail = outbox.at(-1)!;
  const m = /\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(mail.text ?? "");
  if (!m) throw new Error("no reset link in mail");
  return decodeURIComponent(m[1]);
}

async function sendLink(email: string, ip = "10.0.0.1") {
  await requestPasswordReset({ email, ipAddress: ip, requestOrigin: ORIGIN });
}

describe("Forgot password: reset link by email", () => {
  let ranjeetId: string;

  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    for (const k of ["VERCEL_URL", "VERCEL_ENV", "VERCEL_PROJECT_PRODUCTION_URL", "INHOUSE_APP_URL"]) delete process.env[k];
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();
    // A mail server is needed for anything to be sent; the transport is captured.
    process.env.INHOUSE_SMTP_HOST = "smtp.example.com";
    resetEnvCacheForTest();
    setMailTransportForTest(async (_server, msg) => {
      outbox.push({ to: String((msg.to as string[])[0]), subject: String(msg.subject), html: String(msg.html), text: msg.text as string });
      return { messageId: "test" };
    });

    const vendor = await provisionOrganization(null, { orgType: "VENDOR", legalName: "Cookhouse", displayName: "Cookhouse", slug: "pr-vendor" });
    const ranjeet = await createUserAccount({ email: "Ranjeet@Cookhouse.test", fullName: "Ranjeet Kumar", password: OLD });
    ranjeetId = ranjeet.id;
    await grantOrgMembership(null, { userId: ranjeet.id, tenantId: vendor.id, roleSlugs: ["vendor_store_keeper"] });
    await withSystemTx((tx) => tx.query("UPDATE core_iam.users SET must_change_password = true WHERE id = $1", [ranjeet.id]));

    const gone = await createUserAccount({ email: "left@cookhouse.test", fullName: "Former Staff", password: OLD });
    await grantOrgMembership(null, { userId: gone.id, tenantId: vendor.id, roleSlugs: ["vendor_store_keeper"] });
    await withSystemTx((tx) => tx.query("UPDATE core_iam.users SET status = 'DISABLED' WHERE id = $1", [gone.id]));
  });

  beforeEach(async () => {
    outbox.length = 0;
    // Each test starts with no links, so the per-hour limits do not leak between tests.
    await withSystemTx(async (tx) => {
      await tx.query("DELETE FROM core_iam.password_reset_tokens");
      await tx.query("DELETE FROM core_iam.login_attempts");
    });
  });

  afterAll(async () => {
    setMailTransportForTest(null);
    delete process.env.INHOUSE_SMTP_HOST;
    resetEnvCacheForTest();
    await closeDbPools();
  });

  it("unknown and disabled addresses get the same answer and no email", async () => {
    await expect(sendLink("nobody@cookhouse.test")).resolves.toBeUndefined();
    await expect(sendLink("left@cookhouse.test")).resolves.toBeUndefined();
    expect(outbox).toHaveLength(0);
  });

  it("emails a one-time link to the account; only a hash of it is stored", async () => {
    await sendLink("  ranjeet@cookhouse.TEST ");
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: "ranjeet@cookhouse.test", subject: "Reset your Cookhouse Admin password" });
    expect(outbox[0].html).toContain("Hello Ranjeet Kumar,");
    expect(outbox[0].text).toContain(`${ORIGIN}/reset-password?token=`);

    const secret = lastLinkSecret();
    const rows = await withSystemTx((tx) =>
      tx.query<{ token_hash: string; minutes: number }>(
        `SELECT token_hash, round(extract(epoch FROM expires_at - created_at) / 60)::int AS minutes
         FROM core_iam.password_reset_tokens WHERE user_id = $1`,
        [ranjeetId]
      )
    );
    expect(rows.rows).toEqual([{ token_hash: sha256Hex(secret), minutes: 30 }]);
    expect(JSON.stringify(rows.rows)).not.toContain(secret);
  });

  it("weak passwords are refused and the link stays usable", async () => {
    await sendLink("ranjeet@cookhouse.test");
    const secret = lastLinkSecret();
    await expect(resetPasswordWithToken({ token: secret, newPassword: "short" })).rejects.toThrow(/at least 12/i);
    await expect(resetPasswordWithToken({ token: secret, newPassword: OLD })).rejects.toThrow(/different from the current/);
    await expect(resetPasswordWithToken({ token: "not-a-real-link-secret-0123456789abc", newPassword: NEW })).rejects.toMatchObject({
      code: "RESET_LINK_INVALID",
    });
    const unused = await withSystemTx((tx) =>
      tx.query("SELECT 1 FROM core_iam.password_reset_tokens WHERE used_at IS NULL AND superseded_at IS NULL")
    );
    expect(unused.rowCount).toBe(1);
  });

  it("sets the password, clears the temporary flag, signs out everywhere, works once", async () => {
    // A session open before the reset (the temporary flag is lifted so it can sign in).
    await withSystemTx((tx) => tx.query("UPDATE core_iam.users SET must_change_password = false WHERE id = $1", [ranjeetId]));
    expect((await loginWithPassword({ email: "ranjeet@cookhouse.test", password: OLD })).status).toBe("AUTHENTICATED");
    await withSystemTx((tx) => tx.query("UPDATE core_iam.users SET must_change_password = true WHERE id = $1", [ranjeetId]));

    await sendLink("ranjeet@cookhouse.test");
    const secret = lastLinkSecret();
    expect(await resetPasswordWithToken({ token: secret, newPassword: NEW, ipAddress: "10.0.0.9" })).toEqual({ status: "PASSWORD_RESET" });

    const user = await withSystemTx((tx) =>
      tx.query<{ must_change_password: boolean; changed: boolean }>(
        "SELECT must_change_password, password_changed_at IS NOT NULL AS changed FROM core_iam.users WHERE id = $1",
        [ranjeetId]
      )
    );
    expect(user.rows[0]).toEqual({ must_change_password: false, changed: true });
    const open = await withSystemTx((tx) =>
      tx.query("SELECT 1 FROM core_iam.refresh_token_families WHERE user_id = $1 AND revoked_at IS NULL", [ranjeetId])
    );
    expect(open.rowCount).toBe(0);
    const audit = await withSystemTx((tx) =>
      tx.query<{ action: string }>(
        "SELECT action FROM core_platform.audit_logs WHERE resource_id = $1 AND action LIKE 'auth.password_reset%' ORDER BY created_at",
        [ranjeetId]
      )
    );
    expect(audit.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(["auth.password_reset_requested", "auth.password_reset_completed"])
    );

    expect((await loginWithPassword({ email: "ranjeet@cookhouse.test", password: NEW })).status).toBe("AUTHENTICATED");
    await expect(loginWithPassword({ email: "ranjeet@cookhouse.test", password: OLD })).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(resetPasswordWithToken({ token: secret, newPassword: "Another-Long-Phrase-77" })).rejects.toMatchObject({
      code: "RESET_LINK_INVALID",
    });
  });

  it("only the newest link works, and expired links do not", async () => {
    await sendLink("ranjeet@cookhouse.test");
    const first = lastLinkSecret();
    await sendLink("ranjeet@cookhouse.test");
    const second = lastLinkSecret();
    await expect(resetPasswordWithToken({ token: first, newPassword: "Mango-Pickle-Jar-2026" })).rejects.toMatchObject({
      code: "RESET_LINK_INVALID",
    });
    await withSystemTx((tx) =>
      tx.query("UPDATE core_iam.password_reset_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = $1", [
        sha256Hex(second),
      ])
    );
    await expect(resetPasswordWithToken({ token: second, newPassword: "Mango-Pickle-Jar-2026" })).rejects.toMatchObject({
      code: "RESET_LINK_INVALID",
    });
  });

  it("limits links per account (silently) and per network address", async () => {
    for (let i = 0; i < RESET_LINKS_PER_ACCOUNT_PER_HOUR + 2; i++) await sendLink("ranjeet@cookhouse.test");
    expect(outbox).toHaveLength(RESET_LINKS_PER_ACCOUNT_PER_HOUR);

    await withSystemTx(async (tx) => {
      for (let i = 0; i < RESET_LINKS_PER_IP_PER_HOUR; i++) {
        await tx.query(
          `INSERT INTO core_iam.password_reset_tokens (id, user_id, token_hash, expires_at, requested_ip, superseded_at)
           VALUES ($1, $2, $3, now() + interval '30 minutes', '10.9.9.9', now())`,
          [uuidv7(), ranjeetId, sha256Hex(`flood-${i}`)]
        );
      }
    });
    await expect(sendLink("ranjeet@cookhouse.test", "10.9.9.9")).rejects.toBeInstanceOf(RateLimitError);
  });

  it("a reset lifts the sign-in lockout from earlier wrong passwords", async () => {
    for (let i = 0; i < 5; i++) {
      await expect(loginWithPassword({ email: "ranjeet@cookhouse.test", password: "wrong-guess" })).rejects.toBeInstanceOf(
        UnauthorizedError
      );
    }
    await expect(loginWithPassword({ email: "ranjeet@cookhouse.test", password: NEW })).rejects.toBeInstanceOf(RateLimitError);

    await sendLink("ranjeet@cookhouse.test");
    await resetPasswordWithToken({ token: lastLinkSecret(), newPassword: "Mango-Pickle-Jar-2026" });
    expect((await loginWithPassword({ email: "ranjeet@cookhouse.test", password: "Mango-Pickle-Jar-2026" })).status).toBe(
      "AUTHENTICATED"
    );
  });
});
