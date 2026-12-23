/**
 * People 360: one view of a person's access across the platform — profile,
 * organisations, roles, effective permissions, access scope, mail settings,
 * pay (HR only) and recent activity.
 *
 * Who sees whom:
 *   - platform super admin: everyone, in every organisation;
 *   - everyone else with people.directory:read: people in their own active
 *     organisation only, and only that organisation's memberships of them.
 * Pay: super admin, or an HR role (internal_hr_exec, vendor_hr_manager,
 * client_hr_admin) holding hrms.payroll:export in the person's organisation.
 */
import { z } from "zod";
import type { OrgType, SqlClient, TenantContext } from "@/src/core/db/types";
import { withSystemTx, withTenantTx } from "@/src/core/db/tenant-tx";
import { ForbiddenError, NotFoundError } from "@/src/core/errors/problem";
import { decryptSecret, uuidv7 } from "@/src/core/security/crypto";
import { mailReport } from "@/src/core/notify/mail-pages";

export const PAY_ROLE_SLUGS = ["internal_hr_exec", "vendor_hr_manager", "client_hr_admin"] as const;
const SUPER_ADMIN = "platform_super_admin";

export const ListPeopleSchema = z.object({
  q: z.string().trim().max(100).optional().default(""),
  orgId: z.string().uuid().optional(),
});

export interface PersonMembershipSummary {
  orgId: string;
  orgName: string;
  orgType: OrgType;
  designation: string | null;
  status: string;
  roles: string[];
}

export interface PersonRow {
  id: string;
  name: string;
  email: string | null;
  status: string;
  lastLoginAt: string | null;
  canSignIn: boolean;
  mfaEnabled: boolean;
  memberships: PersonMembershipSummary[];
}

function isSuperAdmin(ctx: TenantContext): boolean {
  return ctx.roleSlugs.includes(SUPER_ADMIN);
}

function assertCanReadDirectory(ctx: TenantContext): void {
  if (isSuperAdmin(ctx)) return;
  if (ctx.permissions.has("people.directory:read") || ctx.permissions.has("people.directory:manage")) return;
  throw new ForbiddenError("You need People: view directory to open this page.", "PEOPLE_DIRECTORY_DENIED");
}

/** The organisation a viewer is limited to, or null when they see every organisation. */
export function viewerScopeTenant(ctx: TenantContext): string | null {
  return isSuperAdmin(ctx) ? null : ctx.tenantId;
}

export function canSeePay(ctx: TenantContext, personTenantId: string): boolean {
  if (isSuperAdmin(ctx)) return true;
  return (
    ctx.tenantId === personTenantId &&
    ctx.permissions.has("hrms.payroll:export") &&
    ctx.roleSlugs.some((r) => (PAY_ROLE_SLUGS as readonly string[]).includes(r))
  );
}

export async function listPeople(ctx: TenantContext, raw: z.input<typeof ListPeopleSchema> = {}) {
  assertCanReadDirectory(ctx);
  const input = ListPeopleSchema.parse(raw);
  const scope = viewerScopeTenant(ctx);
  const tenantFilter = scope ?? input.orgId ?? null;

  return withSystemTx(async (tx) => {
    const people = (
      await tx.query<{
        id: string;
        name: string;
        email: string | null;
        status: string;
        last_login_at: string | null;
        can_sign_in: boolean;
        mfa_enabled: boolean;
        memberships: PersonMembershipSummary[];
      }>(
        `SELECT u.id, u.full_name AS name, u.email, u.status, u.last_login_at,
                (u.password_hash IS NOT NULL) AS can_sign_in, u.mfa_enabled,
                json_agg(json_build_object(
                  'orgId', o.id, 'orgName', o.display_name, 'orgType', o.org_type,
                  'designation', m.designation, 'status', m.status,
                  'roles', COALESCE((
                    SELECT array_agg(r.slug ORDER BY r.slug) FROM core_iam.membership_roles mr
                    JOIN core_iam.roles r ON r.id = mr.role_id
                    WHERE mr.membership_id = m.id AND (mr.expires_at IS NULL OR mr.expires_at > now())
                  ), '{}')
                ) ORDER BY o.display_name) AS memberships
         FROM core_iam.users u
         JOIN core_iam.org_memberships m ON m.user_id = u.id
         JOIN core_tenancy.organizations o ON o.id = m.tenant_id
         WHERE ($1::uuid IS NULL OR m.tenant_id = $1)
           AND ($2 = '' OR u.full_name ILIKE '%' || $2 || '%' OR u.email ILIKE '%' || $2 || '%')
         GROUP BY u.id
         ORDER BY lower(u.full_name)
         LIMIT 500`,
        [tenantFilter, input.q]
      )
    ).rows;

    const orgs = scope
      ? []
      : (
          await tx.query<{ id: string; name: string; org_type: OrgType; members: number }>(
            `SELECT o.id, o.display_name AS name, o.org_type, count(m.id)::int AS members
             FROM core_tenancy.organizations o
             LEFT JOIN core_iam.org_memberships m ON m.tenant_id = o.id
             GROUP BY o.id HAVING count(m.id) > 0
             ORDER BY o.org_type, o.display_name`
          )
        ).rows;

    const rows: PersonRow[] = people.map((p) => ({
      id: p.id,
      name: p.name,
      email: p.email,
      status: p.status,
      lastLoginAt: p.last_login_at,
      canSignIn: p.can_sign_in,
      mfaEnabled: p.mfa_enabled,
      memberships: p.memberships,
    }));
    return { scope: scope ? "organisation" : "platform", people: rows, orgs };
  });
}

type MembershipRow = {
  id: string;
  tenant_id: string;
  org_name: string;
  org_type: OrgType;
  designation: string | null;
  department: string | null;
  employee_code: string | null;
  status: string;
  effective_from: string;
  effective_to: string | null;
  location_names: string[];
};

export interface EffectivePermission {
  key: string;
  domain: string;
  description: string;
  sensitivity: string;
  sources: string[];
}

async function effectivePermissions(tx: SqlClient, membershipId: string): Promise<EffectivePermission[]> {
  const rows = (
    await tx.query<{ key: string; source: string; domain: string; description: string; sensitivity: string }>(
      `WITH ar AS (
         SELECT mr.role_id, r.name FROM core_iam.membership_roles mr JOIN core_iam.roles r ON r.id = mr.role_id
         WHERE mr.membership_id = $1 AND (mr.expires_at IS NULL OR mr.expires_at > now())
       ), g AS (
         SELECT permission_key, set_id FROM core_iam.membership_permission_grants
         WHERE membership_id = $1 AND (expires_at IS NULL OR expires_at > now())
       ), src AS (
         SELECT rp.permission_key AS key, 'Role: ' || ar.name AS source
           FROM ar JOIN core_iam.role_permissions rp ON rp.role_id = ar.role_id
         UNION
         SELECT psi.permission_key, 'Role: ' || ar.name || ' (' || ps.name || ')'
           FROM ar JOIN core_iam.role_permission_sets rps ON rps.role_id = ar.role_id
           JOIN core_iam.permission_sets ps ON ps.id = rps.set_id
           JOIN core_iam.permission_set_items psi ON psi.set_id = ps.id
         UNION
         SELECT permission_key, 'Direct grant' FROM g WHERE permission_key IS NOT NULL
         UNION
         SELECT psi.permission_key, 'Direct grant (' || ps.name || ')'
           FROM g JOIN core_iam.permission_sets ps ON ps.id = g.set_id
           JOIN core_iam.permission_set_items psi ON psi.set_id = ps.id
       )
       SELECT src.key, src.source, p.domain, p.description, p.sensitivity
       FROM src JOIN core_iam.permissions p ON p.key = src.key
       ORDER BY p.domain, src.key, src.source`,
      [membershipId]
    )
  ).rows;
  const byKey = new Map<string, EffectivePermission>();
  for (const r of rows) {
    const item = byKey.get(r.key) ?? { key: r.key, domain: r.domain, description: r.description, sensitivity: r.sensitivity, sources: [] };
    item.sources.push(r.source);
    byKey.set(r.key, item);
  }
  return [...byKey.values()];
}

export async function getPerson360(ctx: TenantContext, userId: string) {
  assertCanReadDirectory(ctx);
  if (!z.string().uuid().safeParse(userId).success) throw new NotFoundError("Person not found.");
  const scope = viewerScopeTenant(ctx);

  const data = await withSystemTx(async (tx) => {
    const memberships = (
      await tx.query<MembershipRow>(
        `SELECT m.id, m.tenant_id, o.display_name AS org_name, o.org_type, m.designation,
                COALESCE(d.name, m.department) AS department, m.employee_code, m.status,
                m.effective_from::text, m.effective_to::text,
                COALESCE((SELECT array_agg(l.name ORDER BY l.name) FROM core_tenancy.org_locations l
                          WHERE l.id = ANY(m.scoped_location_ids)), '{}') AS location_names
         FROM core_iam.org_memberships m
         JOIN core_tenancy.organizations o ON o.id = m.tenant_id
         LEFT JOIN core_iam.departments d ON d.id = m.department_id
         WHERE m.user_id = $1 AND ($2::uuid IS NULL OR m.tenant_id = $2)
         ORDER BY o.org_type, o.display_name`,
        [userId, scope]
      )
    ).rows;
    // Someone outside the viewer's scope is reported as not found, not as forbidden.
    if (!memberships.length) throw new NotFoundError("Person not found.");

    const user = (
      await tx.query<{
        id: string; full_name: string; email: string | null; phone_e164: string | null; status: string;
        mfa_enabled: boolean; can_sign_in: boolean; must_change_password: boolean;
        last_login_at: string | null; password_changed_at: string | null; created_at: string;
      }>(
        `SELECT id, full_name, email, phone_e164, status, mfa_enabled, (password_hash IS NOT NULL) AS can_sign_in,
                must_change_password, last_login_at, password_changed_at, created_at
         FROM core_iam.users WHERE id = $1`,
        [userId]
      )
    ).rows[0];
    if (!user) throw new NotFoundError("Person not found.");

    const access = [];
    for (const m of memberships) {
      const roles = (
        await tx.query<{ slug: string; name: string; expires_at: string | null }>(
          `SELECT r.slug, r.name, mr.expires_at FROM core_iam.membership_roles mr JOIN core_iam.roles r ON r.id = mr.role_id
           WHERE mr.membership_id = $1 AND (mr.expires_at IS NULL OR mr.expires_at > now()) ORDER BY r.name`,
          [m.id]
        )
      ).rows;
      const grants = (
        await tx.query<{ label: string; reason: string; expires_at: string | null; granted_at: string }>(
          `SELECT COALESCE(g.permission_key, ps.name) AS label, g.reason, g.expires_at, g.granted_at
           FROM core_iam.membership_permission_grants g LEFT JOIN core_iam.permission_sets ps ON ps.id = g.set_id
           WHERE g.membership_id = $1 AND (g.expires_at IS NULL OR g.expires_at > now()) ORDER BY g.granted_at DESC`,
          [m.id]
        )
      ).rows;
      access.push({
        membershipId: m.id,
        orgId: m.tenant_id,
        orgName: m.org_name,
        orgType: m.org_type,
        designation: m.designation,
        department: m.department,
        employeeCode: m.employee_code,
        status: m.status,
        effectiveFrom: m.effective_from,
        effectiveTo: m.effective_to,
        locations: m.location_names,
        roles: roles.map((r) => ({ slug: r.slug, name: r.name, expiresAt: r.expires_at })),
        grants: grants.map((g) => ({ label: g.label, reason: g.reason, expiresAt: g.expires_at, grantedAt: g.granted_at })),
        permissions: await effectivePermissions(tx, m.id),
      });
    }
    const allKeys = new Set(access.flatMap((a) => a.permissions.map((p) => p.key)));
    const tenantIds = memberships.map((m) => m.tenant_id);

    const legacy = (
      await tx.query<{ user_type: string; role_key: string; status: string; vendor_name: string | null; company_names: string[] }>(
        `SELECT p.user_type, p.role_key, p.status,
                (SELECT display_name FROM core_tenancy.organizations WHERE org_type = 'VENDOR' AND legacy_fs_id = p.vendor_id LIMIT 1) AS vendor_name,
                COALESCE((SELECT array_agg(o.display_name ORDER BY o.display_name) FROM core_tenancy.organizations o
                          WHERE o.legacy_fs_id IN (SELECT jsonb_array_elements_text(
                            CASE WHEN jsonb_typeof(p.company_ids) = 'array' THEN p.company_ids ELSE '[]'::jsonb END))), '{}') AS company_names
         FROM core_iam.legacy_user_profiles p WHERE p.core_user_id = $1
         ORDER BY p.updated_at DESC LIMIT 1`,
        [userId]
      )
    ).rows[0] ?? null;

    const employee = (
      await tx.query<{ id: string; tenant_id: string; employee_code: string; department: string; designation: string; joining_date: string; lifecycle_status: string; employment_type: string }>(
        `SELECT id, tenant_id, employee_code, department, designation, joining_date::text, lifecycle_status, employment_type
         FROM people.unified_employees WHERE user_id = $1 AND tenant_id = ANY($2::uuid[])
         ORDER BY joining_date DESC LIMIT 1`,
        [userId, tenantIds]
      )
    ).rows[0] ?? null;

    // Mail: what this person receives and can do.
    const email = (user.email ?? "").toLowerCase();
    const isTester = allKeys.has("devops.release:test");
    const automations = (
      await tx.query<{ id: string; name: string; status: string; trigger_type: string; why: string }>(
        `SELECT a.id, a.name, a.status, a.trigger_type,
                CASE a.audience->>'kind'
                  WHEN 'USERS' THEN 'Named in the audience'
                  WHEN 'TESTERS' THEN 'Tester'
                  WHEN 'LIST' THEN 'On list ' || COALESCE(l.name, '')
                  WHEN 'ADDRESSES' THEN 'In To / CC / BCC'
                END AS why
         FROM core_platform.mail_automations a
         LEFT JOIN core_platform.mail_lists l ON a.audience->>'kind' = 'LIST' AND l.id::text = a.audience->>'listId'
         WHERE a.status <> 'REJECTED' AND (
               (a.audience->>'kind' = 'USERS' AND a.audience->'userIds' ? $1)
            OR (a.audience->>'kind' = 'TESTERS' AND $2)
            OR (a.audience->>'kind' = 'LIST' AND $1::uuid = ANY(l.user_ids))
            OR (a.audience->>'kind' = 'ADDRESSES' AND (
                  a.audience->'to'->'userIds' ? $1 OR a.audience->'cc'->'userIds' ? $1 OR a.audience->'bcc'->'userIds' ? $1
               OR ($3 <> '' AND (a.audience->'to'->'emails' ? $3 OR a.audience->'cc'->'emails' ? $3 OR a.audience->'bcc'->'emails' ? $3))))
         )
         ORDER BY a.name`,
        [userId, isTester, email]
      )
    ).rows;
    const reportDefaults = (
      await tx.query<{ report_key: string; field: string }>(
        `SELECT report_key, CASE WHEN $1::uuid = ANY(to_user_ids) OR $2 = ANY(to_emails) THEN 'To'
                                 WHEN $1::uuid = ANY(cc_user_ids) OR $2 = ANY(cc_emails) THEN 'CC' ELSE 'BCC' END AS field
         FROM core_platform.mail_report_settings
         WHERE $1::uuid = ANY(to_user_ids || cc_user_ids || bcc_user_ids) OR ($2 <> '' AND $2 = ANY(to_emails || cc_emails || bcc_emails))`,
        [userId, email]
      )
    ).rows;
    const recentEmails = email
      ? (
          await tx.query<{ subject: string; purpose: string; status: string; created_at: string }>(
            `SELECT subject, purpose, status, created_at FROM core_platform.mail_deliveries
             WHERE $1 = ANY(SELECT lower(x) FROM unnest(recipients) x) AND ($2::uuid IS NULL OR tenant_id = $2)
             ORDER BY created_at DESC LIMIT 10`,
            [email, scope]
          )
        ).rows
      : [];

    const activity = (
      await tx.query<{ action: string; created_at: string; actor: string | null; by_self: boolean }>(
        `SELECT a.action, a.created_at, u.full_name AS actor, (a.actor_user_id = $1::uuid) AS by_self
         FROM core_platform.audit_logs a LEFT JOIN core_iam.users u ON u.id = a.actor_user_id
         WHERE (a.resource_id = $1::text OR a.actor_user_id = $1::uuid) AND ($2::uuid IS NULL OR a.tenant_id = $2)
         ORDER BY a.created_at DESC LIMIT 15`,
        [userId, scope]
      )
    ).rows;

    return { user, access, allKeys, legacy, employee, isTester, automations, reportDefaults, recentEmails, activity };
  });

  // Pay: read through the HR row-level-security gate of the person's organisation.
  const payTenant = data.employee?.tenant_id ?? null;
  const payAllowed = payTenant ? canSeePay(ctx, payTenant) : false;
  let pay: null | {
    effectiveFrom: string; payFrequency: string; taxRegime: string;
    monthlyCtcInr: number; annualCtcInr: number; grossEarningsInr: number; netPayInr: number | null; bankAccountMasked: string;
  } = null;
  if (payAllowed && payTenant && data.employee) {
    const orgType = data.access.find((a) => a.orgId === payTenant)?.orgType ?? ctx.orgType;
    pay = await withTenantTx(
      { tenantId: payTenant, userId: ctx.userId, orgType, permissions: new Set(["hrms.payroll:export"]) },
      async (tx) => {
        const row = (
          await tx.query<{ effective_from: string; pay_frequency: string; tax_regime: string; breakup_enc: Buffer; bank_account_enc: Buffer }>(
            `SELECT effective_from::text, pay_frequency, tax_regime, breakup_enc, bank_account_enc
             FROM hrms_restricted.compensation_structures WHERE unified_employee_id = $1`,
            [data.employee!.id]
          )
        ).rows[0];
        if (!row) return null;
        const b = JSON.parse(decryptSecret(row.breakup_enc)) as Record<string, number>;
        const acct = decryptSecret(row.bank_account_enc);
        return {
          effectiveFrom: row.effective_from,
          payFrequency: row.pay_frequency,
          taxRegime: row.tax_regime,
          monthlyCtcInr: Number(b.monthlyCtcInr ?? 0),
          annualCtcInr: Number(b.annualCtcInr ?? 0),
          grossEarningsInr: Number(b.grossEarningsInr ?? 0),
          netPayInr: typeof b.netPayInr === "number" ? b.netPayInr : null,
          bankAccountMasked: acct.length > 4 ? `••••${acct.slice(-4)}` : "••••",
        };
      }
    );
    await withSystemTx((tx) =>
      tx.query(
        `INSERT INTO core_platform.audit_logs (id, tenant_id, actor_user_id, action, resource_type, resource_id, diff_json)
         VALUES ($1, $2, $3, 'people.pay_viewed', 'user', $4, $5::jsonb)`,
        [uuidv7(), payTenant, ctx.userId, userId, JSON.stringify({ found: Boolean(pay) })]
      )
    );
  }

  const u = data.user;
  return {
    person: {
      id: u.id,
      name: u.full_name,
      email: u.email,
      phone: u.phone_e164,
      status: u.status,
      canSignIn: u.can_sign_in,
      mfaEnabled: u.mfa_enabled,
      mustChangePassword: u.must_change_password,
      lastLoginAt: u.last_login_at,
      passwordChangedAt: u.password_changed_at,
      createdAt: u.created_at,
    },
    access: data.access,
    legacy: data.legacy && {
      userType: data.legacy.user_type,
      roleKey: data.legacy.role_key,
      status: data.legacy.status,
      vendorName: data.legacy.vendor_name,
      companyNames: data.legacy.company_names,
    },
    employee: data.employee && {
      id: data.employee.id,
      code: data.employee.employee_code,
      department: data.employee.department,
      designation: data.employee.designation,
      joiningDate: data.employee.joining_date,
      status: data.employee.lifecycle_status,
      employmentType: data.employee.employment_type,
    },
    mail: {
      isTester: data.isTester,
      canSend: ["platform.mail:send", "platform.mail:manage"].some((k) => data.allKeys.has(k)),
      canApprove: data.allKeys.has("platform.mail:approve"),
      canManage: data.allKeys.has("platform.mail:manage"),
      automations: data.automations.map((a) => ({ id: a.id, name: a.name, status: a.status, trigger: a.trigger_type, why: a.why })),
      reportDefaults: data.reportDefaults.map((r) => ({ reportKey: r.report_key, label: mailReport(r.report_key)?.label ?? r.report_key, field: r.field })),
      recentEmails: data.recentEmails.map((e) => ({ subject: e.subject, purpose: e.purpose, status: e.status, at: e.created_at })),
    },
    pay: {
      visible: payAllowed,
      hasEmployeeRecord: Boolean(data.employee),
      structure: pay,
    },
    activity: data.activity.map((a) => ({ action: a.action, at: a.created_at, actor: a.by_self ? "Self" : a.actor })),
  };
}

export type Person360 = Awaited<ReturnType<typeof getPerson360>>;
export type PeopleList = Awaited<ReturnType<typeof listPeople>>;
