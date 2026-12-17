import { z } from "zod";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { invalidateLegacyCollections } from "@/src/core/cache/legacy-collection-cache";
import { ForbiddenError, NotFoundError } from "@/src/core/errors/problem";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { sha256Hex } from "@/src/core/security/crypto";

export const GdprEraseSchema = z.object({
  subject: z.string().min(2).max(254),
  reason: z.string().min(3).max(500).optional(),
  confirmIrreversible: z.literal(true),
});

function isCallerSelf(caller: LegacyCallerContext, target: string): boolean {
  const cleanTarget = target.trim().toLowerCase();
  if (!cleanTarget) return false;
  if (caller.legacyUserId && caller.legacyUserId.toLowerCase() === cleanTarget) return true;
  if (caller.coreUserId && caller.coreUserId.toLowerCase() === cleanTarget) return true;
  if (caller.email && caller.email.trim().toLowerCase() === cleanTarget) return true;
  return false;
}

/**
 * GDPR Art. 15 Right of Access — Exports a portable JSON package of a data subject's
 * personal profile, IAM account, employee record, attendance logs, login sessions,
 * and created tickets. Allowed for Super Admins or the data subject themselves.
 */
export async function exportUserDataPackage(
  caller: LegacyCallerContext,
  subjectInput: string
) {
  const subject = subjectInput.trim();
  if (!caller.isSuperAdmin && !isCallerSelf(caller, subject)) {
    throw new ForbiddenError("Only Super Admins or the data subject themselves may export this PII package.");
  }

  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const profileRes = await tx.query<Record<string, unknown>>(
      `SELECT legacy_fs_id, core_user_id, email, firebase_uid, name, phone, user_type,
              role_id, role_key, vendor_id, company_ids, building_ids, cafeteria_ids,
              manager_id, status, flags, extra, created_at, updated_at
       FROM core_iam.legacy_user_profiles
       WHERE legacy_fs_id = $1 OR lower(COALESCE(email, '')) = lower($1)
       ORDER BY updated_at DESC
       LIMIT 10`,
      [subject]
    );

    const matchedProfiles = profileRes.rows;
    const legacyIds = new Set<string>([subject]);
    const coreIds = new Set<string>();
    const emails = new Set<string>();

    if (subject.includes("@")) emails.add(subject.toLowerCase());
    for (const p of matchedProfiles) {
      if (typeof p.legacy_fs_id === "string" && p.legacy_fs_id) legacyIds.add(p.legacy_fs_id);
      if (typeof p.core_user_id === "string" && p.core_user_id) coreIds.add(p.core_user_id);
      if (typeof p.email === "string" && p.email) emails.add(p.email.toLowerCase());
    }

    const emailArr = Array.from(emails);
    const coreIdArr = Array.from(coreIds);

    const coreAccountRes = await tx.query<Record<string, unknown>>(
      `SELECT id, firebase_uid, email, phone_e164, full_name, mfa_enabled, status,
              last_login_at, created_at, updated_at
       FROM core_iam.users
       WHERE id::text = $1
          OR ($2::text[] IS NOT NULL AND cardinality($2::text[]) > 0 AND id::text = ANY($2::text[]))
          OR ($3::text[] IS NOT NULL AND cardinality($3::text[]) > 0 AND lower(COALESCE(email, '')) = ANY($3::text[]))
       LIMIT 5`,
      [subject, coreIdArr, emailArr]
    );

    const employeeRes = await tx.query<Record<string, unknown>>(
      `SELECT legacy_fs_id, name, email, company_id, building_id, status, payload, created_at, updated_at
       FROM hrms.legacy_employees
       WHERE legacy_fs_id = ANY($1::text[])
          OR ($2::text[] IS NOT NULL AND cardinality($2::text[]) > 0 AND lower(email) = ANY($2::text[]))
       LIMIT 10`,
      [Array.from(legacyIds), emailArr]
    );

    for (const e of employeeRes.rows) {
      if (typeof e.legacy_fs_id === "string" && e.legacy_fs_id) legacyIds.add(e.legacy_fs_id);
    }

    const legacyIdArr = Array.from(legacyIds);

    if (
      matchedProfiles.length === 0 &&
      coreAccountRes.rows.length === 0 &&
      employeeRes.rows.length === 0
    ) {
      throw new NotFoundError(`No user data subject found matching "${subject}".`);
    }

    const [attendanceRes, sessionsRes, ticketsRes] = await Promise.all([
      tx.query<Record<string, unknown>>(
        `SELECT legacy_fs_id, user_id, company_id, building_id, cafeteria_id, status, recorded_at, payload
         FROM hrms.legacy_attendance_records
         WHERE user_id = ANY($1::text[])
         ORDER BY recorded_at DESC
         LIMIT 500`,
        [legacyIdArr]
      ),
      tx.query<Record<string, unknown>>(
        `SELECT legacy_fs_id, user_id, status, login_at, logout_at, last_heartbeat, payload
         FROM core_iam.legacy_login_sessions
         WHERE user_id = ANY($1::text[])
         ORDER BY login_at DESC
         LIMIT 200`,
        [legacyIdArr]
      ),
      tx.query<Record<string, unknown>>(
        `SELECT legacy_fs_id, company_id, creator_id, assignee_id, status, priority, category, payload, created_at
         FROM itsm.legacy_tickets
         WHERE creator_id = ANY($1::text[])
         ORDER BY created_at DESC
         LIMIT 200`,
        [legacyIdArr]
      ),
    ]);

    return {
      exportedAt: new Date().toISOString(),
      requestedBy: caller.legacyUserId,
      subject,
      summary: {
        legacyProfileCount: matchedProfiles.length,
        coreAccountCount: coreAccountRes.rows.length,
        employeeRecordCount: employeeRes.rows.length,
        attendanceRecordCount: attendanceRes.rows.length,
        loginSessionCount: sessionsRes.rows.length,
        ticketsCreatedCount: ticketsRes.rows.length,
      },
      data: {
        coreAccounts: coreAccountRes.rows,
        legacyProfiles: matchedProfiles,
        employeeRecords: employeeRes.rows,
        attendanceRecords: attendanceRes.rows,
        loginSessions: sessionsRes.rows,
        ticketsCreated: ticketsRes.rows,
      },
    };
  });
}

/**
 * GDPR Art. 17 Right to Erasure (Pseudonymization):
 * Irreversibly scrubs direct PII across IAM & HRMS tables while preserving
 * non-PII financial invoices, attendance totals, and operational tickets.
 * Restricted strictly to Super Admins.
 */
export async function anonymizeUserPii(
  caller: LegacyCallerContext,
  rawInput: z.input<typeof GdprEraseSchema>
) {
  if (!caller.isSuperAdmin) {
    throw new ForbiddenError("Only Super Admins may execute irreversible GDPR PII erasure.");
  }
  const input = GdprEraseSchema.parse(rawInput);
  const subject = input.subject.trim();

  await ensureCoreDbReady();

  const erasure = await withSystemTx(async (tx) => {
    const profileRes = await tx.query<{
      legacy_fs_id: string;
      core_user_id: string | null;
      email: string | null;
      user_type: string;
    }>(
      `SELECT legacy_fs_id, core_user_id, email, user_type
       FROM core_iam.legacy_user_profiles
       WHERE legacy_fs_id = $1 OR lower(COALESCE(email, '')) = lower($1)`,
      [subject]
    );

    const legacyIds = new Set<string>([subject]);
    const coreIds = new Set<string>();
    const emails = new Set<string>();
    if (subject.includes("@")) emails.add(subject.toLowerCase());

    for (const p of profileRes.rows) {
      if (p.user_type === "super_admin") {
        throw new ForbiddenError("Super Admin accounts must be demoted before GDPR erasure.");
      }
      legacyIds.add(p.legacy_fs_id);
      if (p.core_user_id) coreIds.add(p.core_user_id);
      if (p.email) emails.add(p.email.toLowerCase());
    }

    const empLookupRes = await tx.query<{ legacy_fs_id: string; email: string }>(
      `SELECT legacy_fs_id, email
       FROM hrms.legacy_employees
       WHERE legacy_fs_id = ANY($1::text[])
          OR ($2::text[] IS NOT NULL AND cardinality($2::text[]) > 0 AND lower(email) = ANY($2::text[]))`,
      [Array.from(legacyIds), Array.from(emails)]
    );
    for (const e of empLookupRes.rows) {
      legacyIds.add(e.legacy_fs_id);
      if (e.email) emails.add(e.email.toLowerCase());
    }

    const legacyIdArr = Array.from(legacyIds);
    const coreIdArr = Array.from(coreIds);
    const emailArr = Array.from(emails);

    const tag = sha256Hex(`${subject}:${Date.now()}`).slice(0, 10);
    const redactedName = `Redacted User ${tag.slice(0, 6).toUpperCase()}`;
    const pseudoEmail = `anonymized+${tag}@redacted.local`;

    const updProfiles = await tx.query(
      `UPDATE core_iam.legacy_user_profiles
       SET name = $1,
           email = $2,
           phone = '',
           firebase_uid = NULL,
           status = 'inactive',
           extra = jsonb_build_object(
             'gdprAnonymized', true,
             'anonymizedAt', $3::text,
             'anonymizedBy', $4::text
           ),
           updated_at = now()
       WHERE legacy_fs_id = ANY($5::text[])`,
      [redactedName, pseudoEmail, new Date().toISOString(), caller.legacyUserId, legacyIdArr]
    );

    const updCoreUsers = await tx.query(
      `UPDATE core_iam.users
       SET full_name = $1,
           email = $2,
           phone_e164 = NULL,
           firebase_uid = NULL,
           password_hash = NULL,
           mfa_secret_enc = NULL,
           mfa_enabled = false,
           status = 'DISABLED',
           updated_at = now()
       WHERE id::text = $3
          OR ($4::text[] IS NOT NULL AND cardinality($4::text[]) > 0 AND id::text = ANY($4::text[]))
          OR ($5::text[] IS NOT NULL AND cardinality($5::text[]) > 0 AND lower(COALESCE(email, '')) = ANY($5::text[]))`,
      [redactedName, pseudoEmail, subject, coreIdArr, emailArr]
    );

    const updEmployees = await tx.query(
      `UPDATE hrms.legacy_employees
       SET name = $1,
           email = $2,
           status = 'inactive',
           payload = (payload - 'phone' - 'mobile' - 'email' - 'name' - 'address' - 'pan' - 'aadhaar' - 'bankAccount')
                     || jsonb_build_object('gdprAnonymized', true),
           updated_at = now()
       WHERE legacy_fs_id = ANY($3::text[])`,
      [redactedName, pseudoEmail, legacyIdArr]
    );

    const totalFound =
      (updProfiles.rowCount ?? 0) + (updCoreUsers.rowCount ?? 0) + (updEmployees.rowCount ?? 0);
    if (totalFound === 0) {
      throw new NotFoundError(`No user data subject found matching "${subject}".`);
    }

    const updSessions = await tx.query(
      `UPDATE core_iam.legacy_login_sessions
       SET status = 'ended',
           logout_at = COALESCE(logout_at, now()),
           payload = (payload - 'ipAddress' - 'userAgent' - 'userName' - 'email')
                     || jsonb_build_object('gdprAnonymized', true),
           updated_at = now()
       WHERE user_id = ANY($1::text[])`,
      [legacyIdArr]
    );

    const updTickets = await tx.query(
      `UPDATE itsm.legacy_tickets
       SET payload = (payload - 'reporterEmail' - 'reporterPhone' - 'userEmail' - 'userPhone')
                     || jsonb_build_object('reporterName', $1::text, 'gdprAnonymized', true),
           updated_at = now()
       WHERE creator_id = ANY($2::text[])`,
      [redactedName, legacyIdArr]
    );

    return {
      anonymized: true as const,
      anonymizedAt: new Date().toISOString(),
      executedBy: caller.legacyUserId,
      pseudonymEmail: pseudoEmail,
      reason: input.reason ?? "GDPR Article 17 Erasure Request",
      affectedCounts: {
        legacyProfiles: updProfiles.rowCount ?? 0,
        coreUsers: updCoreUsers.rowCount ?? 0,
        employeeRecords: updEmployees.rowCount ?? 0,
        loginSessionsScrubbed: updSessions.rowCount ?? 0,
        ticketsPseudonymized: updTickets.rowCount ?? 0,
      },
      ledgerPreservation: "Financial invoices, attendance totals, and operational records preserved in pseudonymized form.",
    };
  });
  // Erased PII must not survive in cached lists.
  await Promise.all([
    invalidateLegacyCollections("phase4", ["employees", "login_sessions"]),
    invalidateLegacyCollections("phase5", ["tickets"]),
  ]);
  return erasure;
}
