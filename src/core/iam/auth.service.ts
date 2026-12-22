import { z } from "zod";
import { withSystemTx, withTenantTx } from "@/src/core/db/tenant-tx";
import type { OrgType, TenantContext } from "@/src/core/db/types";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  UnauthorizedError,
  ValidationError,
} from "@/src/core/errors/problem";
import {
  decryptSecret,
  encryptSecret,
  generateBase32Secret,
  hashPassword,
  randomToken,
  sha256Hex,
  signTokenPayload,
  uuidv7,
  verifyPassword,
  verifySignedToken,
  verifyTotpCode,
} from "@/src/core/security/crypto";
import { recordAuditInTx, recordSecurityAudit } from "@/src/core/audit/audit.service";
import { ensureSystemRolesSeeded } from "@/src/core/tenancy/organizations.service";
import { verifyFirebaseIdTokenServer } from "@/src/core/iam/firebase-bridge";
import { authorize } from "@/src/core/iam/policy";
import { loadEffectivePermissions } from "@/src/core/iam/permission-catalog";
import { describePasswordProblems } from "@/src/core/security/password-policy";
import { logger } from "@/src/core/observability/logger";
import { runMailEvent } from "@/src/core/notify/mail-center.service";

export interface SessionTokenClaims {
  sub: string; // userId
  tid: string; // active tenantId
  fam: string; // refresh family id
  typ: "access" | "mfa_pending";
}

export const ACCESS_TOKEN_TTL_SEC = 15 * 60; // 15 minutes
export const REFRESH_TOKEN_TTL_DAYS = 14;
const MAX_LOGIN_FAILURES_15M = 5;

export const CreateUserSchema = z.object({
  email: z.string().email().optional(),
  phoneE164: z.string().min(8).max(20).optional(),
  fullName: z.string().min(2).max(120),
  password: z.string().min(10).max(128).optional(),
  firebaseUid: z.string().min(4).optional(),
});

export async function createUserAccount(rawInput: z.input<typeof CreateUserSchema>) {
  const input = CreateUserSchema.parse(rawInput);
  const normalizedEmail = input.email?.toLowerCase();
  if (!input.email && !input.phoneE164 && !input.firebaseUid) {
    throw new ConflictError("At least one identifier (email, phone, or firebaseUid) is required.");
  }

  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const userId = uuidv7();

  return withSystemTx(async (tx) => {
    if (normalizedEmail) {
      const dup = await tx.query("SELECT id FROM core_iam.users WHERE email = $1", [normalizedEmail]);
      if (dup.rowCount > 0) throw new ConflictError("A user with this email already exists.");
    }

    await tx.query(
      `INSERT INTO core_iam.users (id, firebase_uid, email, phone_e164, full_name, password_hash, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE')`,
      [userId, input.firebaseUid ?? null, normalizedEmail ?? null, input.phoneE164 ?? null, input.fullName, passwordHash]
    );

    return { id: userId, email: normalizedEmail, fullName: input.fullName };
  });
}

export async function enrollUserMfa(userId: string) {
  const secret = generateBase32Secret();
  const enc = encryptSecret(secret);
  await withSystemTx(async (tx) => {
    await tx.query(
      "UPDATE core_iam.users SET mfa_enabled = true, mfa_secret_enc = $2 WHERE id = $1",
      [userId, enc]
    );
  });
  return { secretBase32: secret };
}

export const GrantMembershipSchema = z.object({
  userId: z.string().uuid(),
  tenantId: z.string().uuid(),
  roleSlugs: z.array(z.string()).min(1),
  scopedLocationIds: z.array(z.string().uuid()).default([]),
  employeeCode: z.string().optional(),
  department: z.string().optional(),
  designation: z.string().optional(),
});

export async function grantOrgMembership(
  ctx: TenantContext | null,
  rawInput: z.input<typeof GrantMembershipSchema>
) {
  if (ctx) {
    authorize(ctx, "iam.membership:manage", { tenantId: rawInput.tenantId });
  }
  const input = GrantMembershipSchema.parse(rawInput);
  const roleMap = await ensureSystemRolesSeeded();

  let firstAccess = false;
  const granted = await withSystemTx(async (tx) => {
    const orgRes = await tx.query<{ org_type: string }>(
      "SELECT org_type::text FROM core_tenancy.organizations WHERE id = $1",
      [input.tenantId]
    );
    const targetOrgType = orgRes.rows[0]?.org_type;
    if (!targetOrgType) throw new NotFoundError("Target organization not found.");

    const existing = await tx.query<{ id: string }>(
      "SELECT id FROM core_iam.org_memberships WHERE user_id = $1 AND tenant_id = $2",
      [input.userId, input.tenantId]
    );
    const membershipId = existing.rows[0]?.id ?? uuidv7();

    if (existing.rowCount === 0) {
      // The person's first access anywhere: the moment a welcome email makes sense.
      firstAccess =
        (await tx.query("SELECT 1 FROM core_iam.org_memberships WHERE user_id = $1 LIMIT 1", [input.userId])).rowCount === 0;
      await tx.query(
        `INSERT INTO core_iam.org_memberships (
           id, user_id, tenant_id, employee_code, department, designation, scoped_location_ids, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], 'ACTIVE')`,
        [
          membershipId,
          input.userId,
          input.tenantId,
          input.employeeCode ?? null,
          input.department ?? null,
          input.designation ?? null,
          input.scopedLocationIds,
        ]
      );
    } else {
      await tx.query(
        `UPDATE core_iam.org_memberships
         SET scoped_location_ids = $2::uuid[], status = 'ACTIVE'
         WHERE id = $1`,
        [membershipId, input.scopedLocationIds]
      );
      await tx.query("DELETE FROM core_iam.membership_roles WHERE membership_id = $1", [membershipId]);
    }

    for (const slug of input.roleSlugs) {
      const roleRow = await tx.query<{ id: string; org_type_scope: string | null }>(
        `SELECT id, org_type_scope::text
         FROM core_iam.roles
         WHERE slug = $1 AND (tenant_id = $2 OR tenant_id IS NULL)
         ORDER BY tenant_id NULLS LAST LIMIT 1`,
        [slug, input.tenantId]
      );
      const role = roleRow.rows[0] ?? (roleMap.get(slug) ? { id: roleMap.get(slug)!, org_type_scope: null } : undefined);
      if (!role) throw new NotFoundError(`Role '${slug}' does not exist.`);

      if (role.org_type_scope && role.org_type_scope !== targetOrgType) {
        throw new ForbiddenError(
          `Role firewall blocked '${slug}' (${role.org_type_scope}) inside ${targetOrgType} organization.`,
          "ROLE_SCOPE_MISMATCH"
        );
      }

      await tx.query(
        `INSERT INTO core_iam.membership_roles (membership_id, role_id, granted_by)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [membershipId, role.id, ctx?.userId ?? null]
      );
    }

    await recordAuditInTx(tx, {
      tenantId: input.tenantId,
      actorUserId: ctx?.userId ?? null,
      action: "membership.granted",
      resourceType: "org_membership",
      resourceId: membershipId,
      diff: { userId: input.userId, roleSlugs: input.roleSlugs, scopedLocationIds: input.scopedLocationIds },
    });

    return { membershipId, ...input };
  });
  // After the commit: approved "new user" automations (e.g. the welcome email). Never throws.
  if (firstAccess) await runMailEvent({ type: "USER_CREATED", userId: input.userId });
  return granted;
}

async function checkAndRecordLoginRateLimit(identifier: string, ipAddress: string): Promise<string> {
  const idHash = sha256Hex(identifier.toLowerCase());
  const recentFailures = await withSystemTx(async (tx) => {
    // Failures from before the latest password change (e.g. a reset by email) no longer count.
    const res = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM core_iam.login_attempts
       WHERE identifier_hash = $1
         AND succeeded = false
         AND attempted_at > now() - interval '15 minutes'
         AND attempted_at > COALESCE(
               (SELECT max(password_changed_at) FROM core_iam.users WHERE lower(email) = lower($2)),
               '-infinity'::timestamptz)`,
      [idHash, identifier]
    );
    return Number(res.rows[0]?.cnt ?? "0");
  });

  if (recentFailures >= MAX_LOGIN_FAILURES_15M) {
    logger.security("Login brute-force limit triggered", { meta: { ipAddress } });
    throw new RateLimitError(900);
  }
  return idHash;
}

async function issueSessionBundle(userId: string, preferredTenantId?: string, ipAddress?: string) {
  return withSystemTx(async (tx) => {
    const memberships = await tx.query<{
      membership_id: string;
      tenant_id: string;
      org_type: OrgType;
      display_name: string;
    }>(
      `SELECT m.id AS membership_id, m.tenant_id, o.org_type, o.display_name
       FROM core_iam.org_memberships m
       JOIN core_tenancy.organizations o ON o.id = m.tenant_id
       WHERE m.user_id = $1 AND m.status = 'ACTIVE' AND o.status = 'ACTIVE'
       ORDER BY m.created_at ASC`,
      [userId]
    );

    if (memberships.rowCount === 0) {
      throw new ForbiddenError("No active organization memberships found for this account.");
    }

    const active =
      (preferredTenantId && memberships.rows.find((m) => m.tenant_id === preferredTenantId)) ||
      memberships.rows[0];

    const familyId = uuidv7();
    const rawRefresh = randomToken(32);
    const refreshHash = sha256Hex(rawRefresh);
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 86400 * 1000).toISOString();

    await tx.query(
      `INSERT INTO core_iam.refresh_token_families (
         id, user_id, active_tenant_id, current_token_hash, expires_at
       ) VALUES ($1, $2, $3, $4, $5::timestamptz)`,
      [familyId, userId, active.tenant_id, refreshHash, expiresAt]
    );

    await tx.query("UPDATE core_iam.users SET last_login_at = now() WHERE id = $1", [userId]);

    const accessToken = signTokenPayload<SessionTokenClaims>(
      { sub: userId, tid: active.tenant_id, fam: familyId, typ: "access" },
      ACCESS_TOKEN_TTL_SEC
    );

    await recordAuditInTx(tx, {
      tenantId: active.tenant_id,
      actorUserId: userId,
      action: "auth.session_issued",
      resourceType: "refresh_token_family",
      resourceId: familyId,
      ipAddress,
    });

    return {
      status: "AUTHENTICATED" as const,
      accessToken,
      refreshToken: `${familyId}.${rawRefresh}`,
      activeTenant: {
        tenantId: active.tenant_id,
        orgType: active.org_type,
        displayName: active.display_name,
      },
      availableTenants: memberships.rows.map((m) => ({
        tenantId: m.tenant_id,
        orgType: m.org_type,
        displayName: m.display_name,
      })),
    };
  });
}

type CredentialCheck =
  | { kind: "ok"; userId: string; email: string; mustChangePassword: boolean }
  | { kind: "mfa_required"; userId: string };

async function recordLoginAttempt(idHash: string, ip: string, succeeded: boolean): Promise<void> {
  await withSystemTx((tx) =>
    tx.query(
      "INSERT INTO core_iam.login_attempts (id, identifier_hash, ip_address, succeeded) VALUES ($1, $2, $3, $4)",
      [uuidv7(), idHash, ip, succeeded]
    )
  );
}

/**
 * Rate-limited email + password (+ TOTP when enrolled) verification shared by sign-in and
 * password change. Failures are recorded and surface as one generic error (no account enumeration).
 */
async function verifyPasswordCredentials(input: {
  email: string;
  password: string;
  totpCode?: string;
  ip: string;
}): Promise<CredentialCheck> {
  const idHash = await checkAndRecordLoginRateLimit(input.email, input.ip);

  const user = await withSystemTx(async (tx) => {
    const res = await tx.query<{
      id: string;
      email: string;
      password_hash: string | null;
      mfa_enabled: boolean;
      mfa_secret_enc: Buffer | null;
      status: string;
      must_change_password: boolean;
    }>(
      `SELECT id, email, password_hash, mfa_enabled, mfa_secret_enc, status, must_change_password
       FROM core_iam.users WHERE lower(email) = lower($1)`,
      [input.email]
    );
    return res.rows[0] ?? null;
  });

  const valid = user && user.status === "ACTIVE" && user.password_hash
    ? await verifyPassword(input.password, user.password_hash)
    : false;

  if (!valid || !user) {
    await recordLoginAttempt(idHash, input.ip, false);
    throw new UnauthorizedError("Invalid credentials.", "INVALID_CREDENTIALS");
  }

  if (user.mfa_enabled) {
    if (!input.totpCode || !user.mfa_secret_enc) {
      return { kind: "mfa_required", userId: user.id };
    }
    const secret = decryptSecret(user.mfa_secret_enc);
    if (!verifyTotpCode(secret, input.totpCode)) {
      await recordLoginAttempt(idHash, input.ip, false);
      throw new UnauthorizedError("Invalid MFA verification code.", "INVALID_MFA_CODE");
    }
  }

  await recordLoginAttempt(idHash, input.ip, true);
  return { kind: "ok", userId: user.id, email: user.email, mustChangePassword: Boolean(user.must_change_password) };
}

function mfaChallenge(userId: string) {
  return {
    status: "MFA_REQUIRED" as const,
    mfaChallengeToken: signTokenPayload<SessionTokenClaims>(
      { sub: userId, tid: userId, fam: uuidv7(), typ: "mfa_pending" },
      300
    ),
  };
}

export async function loginWithPassword(input: {
  email: string;
  password: string;
  totpCode?: string;
  preferredTenantId?: string;
  ipAddress?: string;
}) {
  const ip = input.ipAddress ?? "127.0.0.1";
  const check = await verifyPasswordCredentials({ ...input, ip });
  if (check.kind === "mfa_required") return mfaChallenge(check.userId);

  // A temporary / admin-set password never opens a session: it must be replaced first.
  if (check.mustChangePassword) {
    return { status: "PASSWORD_CHANGE_REQUIRED" as const };
  }

  return issueSessionBundle(check.userId, input.preferredTenantId, ip);
}

/**
 * Self-service password change, also used to replace a temporary password on first sign-in.
 * Re-verifies the current password (+ MFA), enforces the password policy, revokes every
 * existing session of the user and opens a fresh one.
 */
export async function changePasswordWithCurrent(input: {
  email: string;
  currentPassword: string;
  newPassword: string;
  totpCode?: string;
  preferredTenantId?: string;
  ipAddress?: string;
}) {
  const ip = input.ipAddress ?? "127.0.0.1";
  const check = await verifyPasswordCredentials({
    email: input.email,
    password: input.currentPassword,
    totpCode: input.totpCode,
    ip,
  });
  if (check.kind === "mfa_required") return mfaChallenge(check.userId);

  if (input.newPassword === input.currentPassword) {
    throw new ValidationError("The new password must be different from the current one.");
  }
  const problems = describePasswordProblems(input.newPassword, { email: check.email });
  if (problems.length > 0) {
    throw new ValidationError(problems.join(" "));
  }

  const newHash = await hashPassword(input.newPassword);
  await withSystemTx(async (tx) => {
    await tx.query(
      `UPDATE core_iam.users
       SET password_hash = $2, must_change_password = false, password_changed_at = now()
       WHERE id = $1`,
      [check.userId, newHash]
    );
    const revoked = await tx.query(
      `UPDATE core_iam.refresh_token_families
       SET revoked_at = now(), revoked_reason = 'password_changed'
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [check.userId]
    );
    await recordAuditInTx(tx, {
      tenantId: null,
      actorUserId: check.userId,
      action: "auth.password_changed",
      resourceType: "user",
      resourceId: check.userId,
      ipAddress: ip,
      diff: { sessionsRevoked: revoked.rowCount, wasTemporary: check.mustChangePassword },
    });
  });

  return issueSessionBundle(check.userId, input.preferredTenantId, ip);
}

/**
 * Hybrid Auth Bridge (`Option B -> Option A`):
 * Exchanges a server-verified Firebase ID token for an INhouseFM server session.
 */
export async function exchangeFirebaseIdToken(input: {
  idToken: string;
  preferredTenantId?: string;
  ipAddress?: string;
}) {
  const claims = await verifyFirebaseIdTokenServer(input.idToken);
  if (!claims.uid) {
    throw new UnauthorizedError("Invalid Firebase token payload.");
  }

  const user = await withSystemTx(async (tx) => {
    const byUid = await tx.query<{ id: string; status: string }>(
      "SELECT id, status FROM core_iam.users WHERE firebase_uid = $1",
      [claims.uid]
    );
    if (byUid.rows[0]) return byUid.rows[0];

    // Check Phase 1 legacy profile table (firebase_uid / legacy_fs_id / verified email)
    const byLegacy = await tx.query<{ core_user_id: string | null; status: string }>(
      `SELECT core_user_id, CASE WHEN status = 'inactive' THEN 'DISABLED' ELSE 'ACTIVE' END AS status
       FROM core_iam.legacy_user_profiles
       WHERE firebase_uid = $1 OR legacy_fs_id = $1
          OR ($2::text IS NOT NULL AND lower(email) = lower($2))
       LIMIT 1`,
      [claims.uid, claims.emailVerified !== false && claims.email ? claims.email.toLowerCase() : null]
    );
    if (byLegacy.rows[0]?.core_user_id) {
      const coreUser = await tx.query<{ id: string; status: string }>(
        "SELECT id, status FROM core_iam.users WHERE id = $1",
        [byLegacy.rows[0].core_user_id]
      );
      if (coreUser.rows[0]) {
        await tx.query("UPDATE core_iam.users SET firebase_uid = $2 WHERE id = $1 AND firebase_uid IS DISTINCT FROM $2", [
          coreUser.rows[0].id,
          claims.uid,
        ]);
        await tx.query(
          "UPDATE core_iam.legacy_user_profiles SET firebase_uid = $2 WHERE core_user_id = $1 AND firebase_uid IS DISTINCT FROM $2",
          [coreUser.rows[0].id, claims.uid]
        );
        return coreUser.rows[0];
      }
    }

    if (claims.email && claims.emailVerified !== false) {
      const byEmail = await tx.query<{ id: string; status: string }>(
        "SELECT id, status FROM core_iam.users WHERE lower(email) = lower($1)",
        [claims.email.toLowerCase()]
      );
      if (byEmail.rows[0]) {
        await tx.query("UPDATE core_iam.users SET firebase_uid = $2 WHERE id = $1", [
          byEmail.rows[0].id,
          claims.uid,
        ]);
        return byEmail.rows[0];
      }
    }
    return null;
  });

  if (!user || user.status !== "ACTIVE") {
    throw new ForbiddenError(
      "Account is not provisioned with an active INhouseFM organization membership."
    );
  }

  return issueSessionBundle(user.id, input.preferredTenantId, input.ipAddress);
}

/**
 * Refresh Token Rotation with Reuse Detection:
 * Replaying an already-rotated token immediately revokes the whole session family.
 */
export async function rotateRefreshToken(compositeRefreshToken: string, ipAddress?: string) {
  const [familyId, secretPart] = compositeRefreshToken.split(".");
  if (!familyId || !secretPart) {
    throw new UnauthorizedError("Malformed refresh token.");
  }
  const incomingHash = sha256Hex(secretPart);

  const outcome = await withSystemTx(async (tx) => {
    const res = await tx.query<{
      id: string;
      user_id: string;
      active_tenant_id: string;
      current_token_hash: string;
      revoked_at: string | null;
      expires_at: string;
    }>(
      `SELECT id, user_id, active_tenant_id, current_token_hash, revoked_at, expires_at
       FROM core_iam.refresh_token_families WHERE id = $1 FOR UPDATE`,
      [familyId]
    );
    const fam = res.rows[0];
    if (!fam) throw new UnauthorizedError("Refresh session not found.");
    if (fam.revoked_at) throw new UnauthorizedError("Session has been revoked.");
    if (new Date(fam.expires_at).getTime() < Date.now()) {
      throw new UnauthorizedError("Refresh token expired.");
    }

    if (fam.current_token_hash !== incomingHash) {
      // TOKEN REUSE ATTACK DETECTED -> Commit revocation & security audit BEFORE throwing!
      await tx.query(
        `UPDATE core_iam.refresh_token_families
         SET revoked_at = now(), revoked_reason = 'TOKEN_REUSE_DETECTED'
         WHERE id = $1`,
        [familyId]
      );
      await recordAuditInTx(tx, {
        tenantId: fam.active_tenant_id,
        actorUserId: fam.user_id,
        action: "security.refresh_token_reuse_detected",
        resourceType: "refresh_token_family",
        resourceId: familyId,
        ipAddress,
      });
      return { kind: "REUSE_DETECTED" as const };
    }

    const nextRaw = randomToken(32);
    const nextHash = sha256Hex(nextRaw);
    await tx.query(
      "UPDATE core_iam.refresh_token_families SET current_token_hash = $2, updated_at = now() WHERE id = $1",
      [familyId, nextHash]
    );

    const nextAccessToken = signTokenPayload<SessionTokenClaims>(
      { sub: fam.user_id, tid: fam.active_tenant_id, fam: familyId, typ: "access" },
      ACCESS_TOKEN_TTL_SEC
    );

    return {
      kind: "ROTATED" as const,
      accessToken: nextAccessToken,
      refreshToken: `${familyId}.${nextRaw}`,
    };
  });

  if (outcome.kind === "REUSE_DETECTED") {
    throw new UnauthorizedError("Refresh token reuse detected. Session revoked.", "TOKEN_REUSE_REVOKED");
  }

  return { accessToken: outcome.accessToken, refreshToken: outcome.refreshToken };
}

/**
 * Resolves live `TenantContext` from server DB on every request—never trusting
 * client-supplied tenant headers. Immediately blocks revoked/offboarded members.
 */
export async function resolveTenantContextFromToken(
  accessToken: string,
  meta: { traceId: string; ipAddress?: string; userAgent?: string }
): Promise<TenantContext> {
  const claims = verifySignedToken<SessionTokenClaims>(accessToken);
  if (!claims || claims.typ !== "access") {
    throw new UnauthorizedError("Invalid or expired session token.");
  }

  return withSystemTx(async (tx) => {
    const fam = await tx.query<{ active_tenant_id: string; revoked_at: string | null }>(
      "SELECT active_tenant_id, revoked_at FROM core_iam.refresh_token_families WHERE id = $1 AND user_id = $2",
      [claims.fam, claims.sub]
    );
    if (fam.rowCount === 0 || fam.rows[0].revoked_at) {
      throw new UnauthorizedError("Session revoked or terminated.");
    }

    const activeTenantId = fam.rows[0].active_tenant_id;

    const mem = await tx.query<{
      membership_id: string;
      org_type: OrgType;
      scoped_location_ids: string[];
      membership_status: string;
      org_status: string;
      user_status: string;
    }>(
      `SELECT m.id AS membership_id, o.org_type, m.scoped_location_ids,
              m.status AS membership_status, o.status AS org_status, u.status AS user_status
       FROM core_iam.org_memberships m
       JOIN core_tenancy.organizations o ON o.id = m.tenant_id
       JOIN core_iam.users u ON u.id = m.user_id
       WHERE m.user_id = $1 AND m.tenant_id = $2`,
      [claims.sub, activeTenantId]
    );

    const row = mem.rows[0];
    if (!row || row.membership_status !== "ACTIVE" || row.org_status !== "ACTIVE" || row.user_status !== "ACTIVE") {
      throw new ForbiddenError("Organization membership is inactive or suspended.");
    }

    const { roleSlugs, permissions } = await loadEffectivePermissions(tx, row.membership_id);

    return {
      tenantId: activeTenantId,
      userId: claims.sub,
      orgType: row.org_type,
      membershipId: row.membership_id,
      roleSlugs,
      permissions,
      scopedLocationIds: row.scoped_location_ids ?? [],
      traceId: meta.traceId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    };
  });
}

/**
 * Switches active workspace tenant ONLY if verified active DB membership exists for that user.
 */
export async function switchActiveOrganization(
  accessToken: string,
  targetTenantId: string,
  ipAddress?: string
) {
  const claims = verifySignedToken<SessionTokenClaims>(accessToken);
  if (!claims || claims.typ !== "access") {
    throw new UnauthorizedError("Invalid or expired session token.");
  }

  const outcome = await withSystemTx(async (tx) => {
    const check = await tx.query<{ org_type: OrgType; display_name: string }>(
      `SELECT o.org_type, o.display_name
       FROM core_iam.org_memberships m
       JOIN core_tenancy.organizations o ON o.id = m.tenant_id
       WHERE m.user_id = $1 AND m.tenant_id = $2 AND m.status = 'ACTIVE' AND o.status = 'ACTIVE'`,
      [claims.sub, targetTenantId]
    );
    if (check.rowCount === 0) {
      await recordAuditInTx(tx, {
        tenantId: claims.tid,
        actorUserId: claims.sub,
        action: "security.unauthorized_tenant_switch_attempt",
        resourceType: "organization",
        resourceId: targetTenantId,
        ipAddress,
      });
      return { kind: "DENIED" as const };
    }

    await tx.query(
      "UPDATE core_iam.refresh_token_families SET active_tenant_id = $2, updated_at = now() WHERE id = $1 AND user_id = $3",
      [claims.fam, targetTenantId, claims.sub]
    );

    const nextAccessToken = signTokenPayload<SessionTokenClaims>(
      { sub: claims.sub, tid: targetTenantId, fam: claims.fam, typ: "access" },
      ACCESS_TOKEN_TTL_SEC
    );

    return {
      kind: "SWITCHED" as const,
      accessToken: nextAccessToken,
      activeTenant: {
        tenantId: targetTenantId,
        orgType: check.rows[0].org_type,
        displayName: check.rows[0].display_name,
      },
    };
  });

  if (outcome.kind === "DENIED") {
    throw new ForbiddenError("Requested organization context is not authorized for your account.");
  }

  return { accessToken: outcome.accessToken, activeTenant: outcome.activeTenant };
}

export async function listTenantMemberships(ctx: TenantContext) {
  authorize(ctx, "iam.membership:read", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      `SELECT m.id, m.user_id, u.full_name, u.email, m.employee_code, m.department,
              m.designation, m.scoped_location_ids, m.status, m.effective_from
       FROM core_iam.org_memberships m
       JOIN core_iam.users u ON u.id = m.user_id
       ORDER BY u.full_name`
    );
    return res.rows;
  });
}

export async function listMyOrganizations(ctx: TenantContext) {
  return withSystemTx(async (tx) => {
    const res = await tx.query(
      `SELECT o.id AS tenant_id, o.org_type, o.display_name, o.legal_name, o.slug, o.status,
              m.scoped_location_ids
       FROM core_iam.org_memberships m
       JOIN core_tenancy.organizations o ON o.id = m.tenant_id
       WHERE m.user_id = $1 AND m.status = 'ACTIVE' AND o.status = 'ACTIVE'
       ORDER BY o.display_name`,
      [ctx.userId]
    );
    return res.rows;
  });
}

export async function revokeSessionByAccessToken(accessToken: string, ipAddress?: string) {
  const claims = verifySignedToken<SessionTokenClaims>(accessToken);
  if (!claims) return;
  await withSystemTx(async (tx) => {
    await tx.query(
      `UPDATE core_iam.refresh_token_families
       SET revoked_at = now(), revoked_reason = 'USER_LOGOUT'
       WHERE id = $1 AND user_id = $2`,
      [claims.fam, claims.sub]
    );
    await recordAuditInTx(tx, {
      tenantId: claims.tid,
      actorUserId: claims.sub,
      action: "auth.logout",
      resourceType: "refresh_token_family",
      resourceId: claims.fam,
      ipAddress,
    });
  });
}
