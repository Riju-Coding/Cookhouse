/**
 * Self-service password reset by email.
 *
 * - Asking for a link gives the same answer whether or not the address has an account,
 *   so the form cannot be used to discover who has one.
 * - The link carries a 256-bit random secret; only its SHA-256 is stored. It works once,
 *   for RESET_LINK_TTL_MIN minutes, and a newer link or any password change cancels it.
 * - Setting the new password applies the normal password policy, clears the
 *   "temporary password" flag and signs the account out everywhere. MFA still applies at
 *   the next sign-in: a reset never opens a session by itself.
 */
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { SqlClient } from "@/src/core/db/types";
import { AppError, RateLimitError, ValidationError } from "@/src/core/errors/problem";
import { hashPassword, randomToken, sha256Hex, uuidv7, verifyPassword } from "@/src/core/security/crypto";
import { describePasswordProblems } from "@/src/core/security/password-policy";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { getEnv } from "@/src/core/config/env";
import { sendMail } from "@/src/core/notify/mail.service";
import { logger } from "@/src/core/observability/logger";

export const RESET_LINK_TTL_MIN = 30;
/** Links one account can be sent per hour; further requests are answered but send nothing. */
export const RESET_LINKS_PER_ACCOUNT_PER_HOUR = 3;
/** Reset links one network address can trigger per hour (across all accounts). */
export const RESET_LINKS_PER_IP_PER_HOUR = 20;

export class ResetLinkInvalidError extends AppError {
  constructor() {
    super({
      status: 400,
      code: "RESET_LINK_INVALID",
      message: "This reset link is invalid, already used or expired. Ask for a new one.",
    });
  }
}

/**
 * Base address for links in emails. Never taken from the request's Host header in
 * production, so a forged header cannot point a reset link at another site.
 */
export function appBaseUrl(requestOrigin?: string): string {
  const env = getEnv();
  if (env.INHOUSE_APP_URL) return env.INHOUSE_APP_URL.replace(/\/+$/, "");
  if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  if (env.NODE_ENV !== "production" && requestOrigin) return requestOrigin.replace(/\/+$/, "");
  throw new Error("Set INHOUSE_APP_URL so password reset emails can link back to the app.");
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function resetEmail(name: string, link: string) {
  const greeting = name ? `Hello ${name},` : "Hello,";
  const text = [
    greeting,
    "",
    "Someone asked to reset the password of your Cookhouse Admin account.",
    `Open this link within ${RESET_LINK_TTL_MIN} minutes to choose a new password:`,
    "",
    link,
    "",
    "The link works once. If you did not ask for this, ignore this email: your password stays the same.",
    "",
    "Cookhouse IT Team",
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="480" cellspacing="0" cellpadding="0" style="background:#ffffff;border-radius:8px;padding:28px">
<tr><td style="font-size:18px;font-weight:bold;padding-bottom:16px">Cookhouse Admin</td></tr>
<tr><td style="font-size:14px;line-height:22px">
<p style="margin:0 0 12px">${escapeHtml(greeting)}</p>
<p style="margin:0 0 20px">Someone asked to reset the password of your account. Use the button within ${RESET_LINK_TTL_MIN} minutes to choose a new password.</p>
<p style="margin:0 0 20px"><a href="${escapeHtml(link)}" style="display:inline-block;background:#1c1917;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:bold">Choose a new password</a></p>
<p style="margin:0 0 12px;font-size:12px;color:#57534e">Or paste this address into your browser:<br><span style="word-break:break-all">${escapeHtml(link)}</span></p>
<p style="margin:0;font-size:12px;color:#57534e">The link works once. If you did not ask for this, ignore this email: your password stays the same.</p>
</td></tr></table>
<p style="font-size:11px;color:#a8a29e;margin-top:12px">Cookhouse IT Team</p>
</td></tr></table></body></html>`;
  return { subject: "Reset your Cookhouse Admin password", html, text };
}

/**
 * Sends a reset link if the address belongs to an active account. Always resolves the same
 * way for the caller; nothing about the account is returned.
 */
export async function requestPasswordReset(input: {
  email: string;
  ipAddress?: string;
  requestOrigin?: string;
}): Promise<void> {
  const email = input.email.trim().toLowerCase();
  const ip = input.ipAddress ?? "127.0.0.1";

  const perIp = await withSystemTx(async (tx) =>
    Number(
      (
        await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM core_iam.password_reset_tokens
           WHERE requested_ip = $1 AND created_at > now() - interval '1 hour'`,
          [ip]
        )
      ).rows[0].n
    )
  );
  if (perIp >= RESET_LINKS_PER_IP_PER_HOUR) {
    logger.security("Password reset request limit reached for an address", { meta: { ipAddress: ip } });
    throw new RateLimitError(3600);
  }

  const secret = randomToken(32);
  const issued = await withSystemTx(async (tx) => {
    const user = (
      await tx.query<{ id: string; email: string; full_name: string | null }>(
        `SELECT id, email, full_name FROM core_iam.users
         WHERE lower(email) = $1 AND status = 'ACTIVE'
         FOR UPDATE`,
        [email]
      )
    ).rows[0];
    if (!user) return null;

    const recent = Number(
      (
        await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM core_iam.password_reset_tokens
           WHERE user_id = $1 AND created_at > now() - interval '1 hour'`,
          [user.id]
        )
      ).rows[0].n
    );
    if (recent >= RESET_LINKS_PER_ACCOUNT_PER_HOUR) {
      logger.security("Password reset links per hour reached for an account", { meta: { ipAddress: ip } });
      return null;
    }

    // Only the newest link works.
    await tx.query(
      `UPDATE core_iam.password_reset_tokens SET superseded_at = now()
       WHERE user_id = $1 AND used_at IS NULL AND superseded_at IS NULL`,
      [user.id]
    );
    const id = uuidv7();
    await tx.query(
      `INSERT INTO core_iam.password_reset_tokens (id, user_id, token_hash, expires_at, requested_ip)
       VALUES ($1, $2, $3, now() + make_interval(mins => $4), $5)`,
      [id, user.id, sha256Hex(secret), RESET_LINK_TTL_MIN, ip]
    );
    await recordAuditInTx(tx, {
      tenantId: null,
      actorUserId: user.id,
      action: "auth.password_reset_requested",
      resourceType: "user",
      resourceId: user.id,
      ipAddress: ip,
      diff: { tokenId: id },
    });
    return { tokenId: id, user };
  });
  if (!issued) return;

  const link = `${appBaseUrl(input.requestOrigin)}/reset-password?token=${encodeURIComponent(secret)}`;
  const mail = resetEmail(issued.user.full_name ?? "", link);
  try {
    // Delivery problems are in the Mail Servers page's delivery log; the person still
    // gets the generic answer.
    await sendMail({
      to: issued.user.email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      purpose: "password_reset",
      requestedBy: issued.user.id,
    });
  } catch (err) {
    // The person still gets the generic answer; the failure is in the server log.
    logger.error("Password reset email could not be sent", {
      meta: { tokenId: issued.tokenId, error: err instanceof Error ? err.message : String(err) },
    });
  }
}

/** Welcome links in onboarding emails live longer than reset links: people open them days later. */
export const ONBOARDING_LINK_TTL_HOURS = 72;

/**
 * Creates a one-time "choose your password" link for an onboarding email. The link goes only
 * into the email sent to the account's own address; the sender never sees it. Returns null
 * when the account is not active or has had too many links this hour (the email then points
 * at "Forgot password" instead).
 */
export async function issueOnboardingLink(input: {
  userId: string;
  issuedBy: string | null;
  tenantId?: string | null;
  requestOrigin?: string;
}): Promise<string | null> {
  const secret = randomToken(32);
  const ok = await withSystemTx(async (tx) => {
    const user = (
      await tx.query<{ id: string }>(
        "SELECT id FROM core_iam.users WHERE id = $1 AND status = 'ACTIVE' AND email IS NOT NULL FOR UPDATE",
        [input.userId]
      )
    ).rows[0];
    if (!user) return false;
    const recent = Number(
      (
        await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM core_iam.password_reset_tokens
           WHERE user_id = $1 AND created_at > now() - interval '1 hour'`,
          [user.id]
        )
      ).rows[0].n
    );
    if (recent >= RESET_LINKS_PER_ACCOUNT_PER_HOUR) return false;
    await tx.query(
      `UPDATE core_iam.password_reset_tokens SET superseded_at = now()
       WHERE user_id = $1 AND used_at IS NULL AND superseded_at IS NULL`,
      [user.id]
    );
    const id = uuidv7();
    await tx.query(
      `INSERT INTO core_iam.password_reset_tokens (id, user_id, token_hash, expires_at, purpose)
       VALUES ($1, $2, $3, now() + make_interval(hours => $4), 'ONBOARDING')`,
      [id, user.id, sha256Hex(secret), ONBOARDING_LINK_TTL_HOURS]
    );
    await recordAuditInTx(tx, {
      tenantId: input.tenantId ?? null,
      actorUserId: input.issuedBy,
      action: "auth.onboarding_link_issued",
      resourceType: "user",
      resourceId: user.id,
      diff: { tokenId: id, ttlHours: ONBOARDING_LINK_TTL_HOURS },
    });
    return true;
  });
  if (!ok) return null;
  return `${appBaseUrl(input.requestOrigin)}/reset-password?welcome=1&token=${encodeURIComponent(secret)}`;
}

type ValidToken = { id: string; user_id: string; email: string; password_hash: string | null };

async function findUsableToken(secret: string, lock: boolean, tx: SqlClient) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(secret)) return null;
  const res = await tx.query<ValidToken>(
    `SELECT t.id, t.user_id, u.email, u.password_hash
     FROM core_iam.password_reset_tokens t
     JOIN core_iam.users u ON u.id = t.user_id
     WHERE t.token_hash = $1
       AND t.used_at IS NULL AND t.superseded_at IS NULL AND t.expires_at > now()
       AND u.status = 'ACTIVE'
     ${lock ? "FOR UPDATE OF t, u" : ""}`,
    [sha256Hex(secret)]
  );
  return res.rows[0] ?? null;
}

/** Sets a new password from a reset link. The person signs in afterwards. */
export async function resetPasswordWithToken(input: {
  token: string;
  newPassword: string;
  ipAddress?: string;
}): Promise<{ status: "PASSWORD_RESET" }> {
  const ip = input.ipAddress ?? "127.0.0.1";
  const peek = await withSystemTx((tx) => findUsableToken(input.token, false, tx));
  if (!peek) throw new ResetLinkInvalidError();

  const problems = describePasswordProblems(input.newPassword, { email: peek.email });
  if (problems.length > 0) throw new ValidationError(problems.join(" "));
  if (peek.password_hash && (await verifyPassword(input.newPassword, peek.password_hash))) {
    throw new ValidationError("The new password must be different from the current one.");
  }
  const newHash = await hashPassword(input.newPassword);

  await withSystemTx(async (tx) => {
    // Re-check under lock: two tabs submitting the same link cannot both succeed.
    const token = await findUsableToken(input.token, true, tx);
    if (!token) throw new ResetLinkInvalidError();
    await tx.query(
      `UPDATE core_iam.users
       SET password_hash = $2, must_change_password = false, password_changed_at = now(), updated_at = now()
       WHERE id = $1`,
      [token.user_id, newHash]
    );
    await tx.query("UPDATE core_iam.password_reset_tokens SET used_at = now() WHERE id = $1", [token.id]);
    await tx.query(
      `UPDATE core_iam.password_reset_tokens SET superseded_at = now()
       WHERE user_id = $1 AND id <> $2 AND used_at IS NULL AND superseded_at IS NULL`,
      [token.user_id, token.id]
    );
    const revoked = await tx.query(
      `UPDATE core_iam.refresh_token_families
       SET revoked_at = now(), revoked_reason = 'password_reset'
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [token.user_id]
    );
    await recordAuditInTx(tx, {
      tenantId: null,
      actorUserId: token.user_id,
      action: "auth.password_reset_completed",
      resourceType: "user",
      resourceId: token.user_id,
      ipAddress: ip,
      diff: { tokenId: token.id, sessionsRevoked: revoked.rowCount },
    });
  });
  return { status: "PASSWORD_RESET" };
}
