import { z } from "zod";
import { withSystemTx, withTenantTx } from "@/src/core/db/tenant-tx";
import { runMailEvent } from "@/src/core/notify/mail-center.service";
import type { OrgType, TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import { hashPassword, uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { SYSTEM_ROLE_TEMPLATES } from "@/src/core/tenancy/organizations.service";

export const STANDARD_HRMS_CSV_HEADERS = [
  "employee_code",
  "full_name",
  "official_email",
  "phone_e164",
  "department",
  "designation",
  "shift_name",
  "employment_type",
  "work_mode",
  "joining_date",
  "role_slug",
  "badge_rfid",
  "dietary_preference",
  "medical_cert_expiry",
  "police_verified",
] as const;

export const OrgHrmsSettingsSchema = z.object({
  hrmsEnabled: z.boolean().default(true),
  attendanceMode: z.enum(["GEOFENCED", "BIOMETRIC", "SHIFT_ONLY", "DISABLED"]).default("GEOFENCED"),
  leaveWfhEnabled: z.boolean().default(true),
  payrollVaultEnabled: z.boolean().default(false),
  employeeCodePrefix: z.string().min(2).max(12).default("EMP"),
});

export const UpsertStandardEmployeeSchema = z.object({
  employeeCode: z.string().trim().min(1).max(40),
  fullName: z.string().trim().min(2).max(120),
  officialEmail: z.string().trim().email().optional(),
  phoneE164: z.string().trim().min(6).max(24).optional(),
  department: z.string().trim().min(1).max(80).default("General"),
  designation: z.string().trim().min(1).max(80).default("Staff"),
  reportingManagerId: z.string().uuid().optional(),
  workLocationId: z.string().uuid().optional(),
  shiftName: z.string().trim().min(1).max(48).default("GENERAL_IST"),
  employmentType: z.enum(["FULL_TIME", "CONTRACT", "PART_TIME", "THIRD_PARTY"]).default("FULL_TIME"),
  workMode: z.enum(["OFFICE", "ONSITE_KITCHEN", "FIELD", "REMOTE", "HYBRID"]).default("OFFICE"),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  roleSlug: z.string().trim().min(2).max(80).optional(),
  initialPassword: z.string().min(8).max(128).optional(),
  badgeRfid: z.string().max(64).optional(),
  dietaryPreference: z.enum(["VEG", "NON_VEG", "EGG", "VEGAN", "JAIN"]).optional(),
  medicalCertExpiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  policeVerified: z.boolean().optional(),
});

function assertRoleMatchesOrgType(roleSlug: string, expectedOrgType: OrgType): void {
  const tmpl = SYSTEM_ROLE_TEMPLATES[roleSlug];
  if (tmpl && tmpl.orgType && tmpl.orgType !== expectedOrgType) {
    throw new ForbiddenError(
      `Role separation firewall: '${roleSlug}' (${tmpl.orgType}) cannot be assigned inside a ${expectedOrgType} organization.`,
      "ROLE_SCOPE_MISMATCH"
    );
  }
}

export async function configureOrgHrmsSettings(
  ctx: TenantContext,
  rawInput: z.input<typeof OrgHrmsSettingsSchema>
) {
  authorize(ctx, "people.hrms_config:manage", { tenantId: ctx.tenantId });
  const input = OrgHrmsSettingsSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    await tx.query(
      `INSERT INTO people.org_hrms_settings (
         tenant_id, hrms_enabled, attendance_mode, leave_wfh_enabled, payroll_vault_enabled, employee_code_prefix
       ) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id) DO UPDATE SET
         hrms_enabled = EXCLUDED.hrms_enabled,
         attendance_mode = EXCLUDED.attendance_mode,
         leave_wfh_enabled = EXCLUDED.leave_wfh_enabled,
         payroll_vault_enabled = EXCLUDED.payroll_vault_enabled,
         employee_code_prefix = EXCLUDED.employee_code_prefix`,
      [
        ctx.tenantId,
        input.hrmsEnabled,
        input.attendanceMode,
        input.leaveWfhEnabled,
        input.payrollVaultEnabled,
        input.employeeCodePrefix.toUpperCase(),
      ]
    );
    return { tenantId: ctx.tenantId, ...input, employeeCodePrefix: input.employeeCodePrefix.toUpperCase() };
  });
}

export async function upsertStandardEmployee(
  ctx: TenantContext,
  rawInput: z.input<typeof UpsertStandardEmployeeSchema>
) {
  authorize(ctx, "people.directory:manage", { tenantId: ctx.tenantId });
  const input = UpsertStandardEmployeeSchema.parse(rawInput);

  if (input.initialPassword && !input.officialEmail) {
    throw new ValidationError("Official email is required when provisioning an initial login password.", [
      { field: "officialEmail", message: "Provide an official email to enable password login." },
    ]);
  }

  if (input.roleSlug) {
    assertRoleMatchesOrgType(input.roleSlug, ctx.orgType);
  }

  let newMemberUserId: string | null = null;
  const saved = await withTenantTx(ctx, async (tx) => {
    // 1. Validate & resolve DB role inside active org_type firewall
    let resolvedRoleId: string | null = null;
    if (input.roleSlug) {
      const rRes = await tx.query<{ id: string; org_type_scope: string | null }>(
        `SELECT id, org_type_scope::text
         FROM core_iam.roles
         WHERE slug = $1 AND (tenant_id IS NULL OR tenant_id = $2)
         ORDER BY tenant_id NULLS LAST LIMIT 1`,
        [input.roleSlug, ctx.tenantId]
      );
      const roleRow = rRes.rows[0];
      if (!roleRow) {
        throw new NotFoundError(`Role '${input.roleSlug}' not found.`);
      }
      if (roleRow.org_type_scope && roleRow.org_type_scope !== ctx.orgType) {
        throw new ForbiddenError(
          `Role firewall blocked '${input.roleSlug}' (${roleRow.org_type_scope}) in ${ctx.orgType} org.`,
          "ROLE_SCOPE_MISMATCH"
        );
      }
      resolvedRoleId = roleRow.id;
    }

    // 2. Link or create global IAM user + tenant membership when email/phone exists
    let userId: string | null = null;
    let membershipId: string | null = null;
    const emailLower = input.officialEmail?.toLowerCase() ?? null;

    if (emailLower || input.phoneE164) {
      const passwordHash = input.initialPassword ? await hashPassword(input.initialPassword) : null;
      const uRes = await tx.query<{ id: string }>(
        `SELECT id FROM core_iam.users
         WHERE ($1::text IS NOT NULL AND lower(email) = $1)
            OR ($2::text IS NOT NULL AND phone_e164 = $2)
         LIMIT 1`,
        [emailLower, input.phoneE164 ?? null]
      );
      if (uRes.rowCount > 0) {
        userId = uRes.rows[0].id;
        if (passwordHash) {
          await tx.query(
            "UPDATE core_iam.users SET password_hash = $2, full_name = $3, status = 'ACTIVE' WHERE id = $1",
            [userId, passwordHash, input.fullName]
          );
        }
      } else {
        userId = uuidv7();
        await tx.query(
          `INSERT INTO core_iam.users (id, email, phone_e164, full_name, password_hash, status)
           VALUES ($1, $2, $3, $4, $5, 'ACTIVE')`,
          [userId, emailLower, input.phoneE164 ?? null, input.fullName, passwordHash]
        );
      }

      const mRes = await tx.query<{ id: string }>(
        "SELECT id FROM core_iam.org_memberships WHERE user_id = $1 AND tenant_id = $2 LIMIT 1",
        [userId, ctx.tenantId]
      );
      membershipId = mRes.rows[0]?.id ?? uuidv7();
      if (mRes.rowCount === 0) {
        newMemberUserId = userId;
        await tx.query(
          `INSERT INTO core_iam.org_memberships (
             id, user_id, tenant_id, employee_code, department, designation, status
           ) VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE')`,
          [membershipId, userId, ctx.tenantId, input.employeeCode, input.department, input.designation]
        );
      } else {
        await tx.query(
          `UPDATE core_iam.org_memberships
           SET employee_code = $2, department = $3, designation = $4, status = 'ACTIVE'
           WHERE id = $1`,
          [membershipId, input.employeeCode, input.department, input.designation]
        );
      }

      if (resolvedRoleId) {
        await tx.query("DELETE FROM core_iam.membership_roles WHERE membership_id = $1", [membershipId]);
        await tx.query(
          `INSERT INTO core_iam.membership_roles (membership_id, role_id, granted_by)
           VALUES ($1, $2, $3)`,
          [membershipId, resolvedRoleId, ctx.userId]
        );
      }
    }

    // 3. Synchronize ecosystem-specific extension table seamlessly
    let hrmsEmpId: string | null = null;
    let vendorCrewId: string | null = null;
    let clientEmpId: string | null = null;

    const existingUnified = await tx.query<{
      id: string;
      hrms_employee_id: string | null;
      vendor_crew_id: string | null;
      client_employee_id: string | null;
    }>(
      `SELECT id, hrms_employee_id, vendor_crew_id, client_employee_id
       FROM people.unified_employees
       WHERE tenant_id = $1 AND employee_code = $2`,
      [ctx.tenantId, input.employeeCode]
    );
    const prev = existingUnified.rows[0];

    if (ctx.orgType === "PLATFORM_OPERATOR" && userId) {
      const hrmsMode = input.workMode === "ONSITE_KITCHEN" || input.workMode === "FIELD" ? "HYBRID" : input.workMode;
      hrmsEmpId = prev?.hrms_employee_id ?? uuidv7();
      await tx.query(
        `INSERT INTO hrms.employees (
           id, tenant_id, user_id, membership_id, employee_code, full_name,
           corporate_email, department, designation, work_mode, shift_name, employment_status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'ACTIVE')
         ON CONFLICT (tenant_id, employee_code) DO UPDATE SET
           full_name = EXCLUDED.full_name,
           department = EXCLUDED.department,
           designation = EXCLUDED.designation,
           work_mode = EXCLUDED.work_mode,
           shift_name = EXCLUDED.shift_name,
           employment_status = 'ACTIVE'
         RETURNING id`,
        [
          hrmsEmpId,
          ctx.tenantId,
          userId,
          membershipId,
          input.employeeCode,
          input.fullName,
          emailLower ?? `${input.employeeCode.toLowerCase()}@internal.inhousefm.local`,
          input.department,
          input.designation,
          hrmsMode,
          input.shiftName,
        ]
      );
    } else if (ctx.orgType === "VENDOR") {
      vendorCrewId = prev?.vendor_crew_id ?? uuidv7();
      if (prev?.vendor_crew_id) {
        await tx.query(
          `UPDATE erp_vendor.vendor_crew
           SET full_name = $2, role_title = $3, phone_e164 = COALESCE($4, phone_e164),
               medical_cert_expiry = COALESCE($5::date, medical_cert_expiry),
               police_verified = COALESCE($6, police_verified),
               kitchen_location_id = COALESCE($7, kitchen_location_id),
               status = 'ACTIVE'
           WHERE id = $1`,
          [
            vendorCrewId,
            input.fullName,
            input.designation,
            input.phoneE164 ?? null,
            input.medicalCertExpiry ?? null,
            input.policeVerified ?? null,
            input.workLocationId ?? null,
          ]
        );
      } else {
        await tx.query(
          `INSERT INTO erp_vendor.vendor_crew (
             id, tenant_id, kitchen_location_id, full_name, role_title, phone_e164,
             medical_cert_expiry, police_verified, status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, 'ACTIVE')`,
          [
            vendorCrewId,
            ctx.tenantId,
            input.workLocationId ?? null,
            input.fullName,
            input.designation,
            input.phoneE164 ?? null,
            input.medicalCertExpiry ?? null,
            input.policeVerified ?? false,
          ]
        );
      }
    } else if (ctx.orgType === "CLIENT") {
      clientEmpId = prev?.client_employee_id ?? uuidv7();
      const cliEmail = emailLower ?? `${input.employeeCode.toLowerCase()}@client.inhousefm.local`;
      const resCli = await tx.query<{ id: string }>(
        `INSERT INTO client_meal.client_employees (
           id, tenant_id, user_id, membership_id, employee_code, corporate_email,
           full_name, badge_rfid, department, home_building_id, dietary_preference, lifecycle_status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'ACTIVE')
         ON CONFLICT (tenant_id, employee_code) DO UPDATE SET
           full_name = EXCLUDED.full_name,
           badge_rfid = COALESCE(EXCLUDED.badge_rfid, client_meal.client_employees.badge_rfid),
           department = EXCLUDED.department,
           home_building_id = COALESCE(EXCLUDED.home_building_id, client_meal.client_employees.home_building_id),
           dietary_preference = COALESCE(EXCLUDED.dietary_preference, client_meal.client_employees.dietary_preference),
           lifecycle_status = 'ACTIVE'
         RETURNING id`,
        [
          clientEmpId,
          ctx.tenantId,
          userId,
          membershipId,
          input.employeeCode,
          cliEmail,
          input.fullName,
          input.badgeRfid ?? null,
          input.department,
          input.workLocationId ?? null,
          input.dietaryPreference ?? null,
        ]
      );
      clientEmpId = resCli.rows[0].id;
    }

    // 4. Upsert Canonical Unified Employee record
    const unifiedId = prev?.id ?? uuidv7();
    const kycSummary = {
      medicalCertExpiry: input.medicalCertExpiry ?? null,
      policeVerified: input.policeVerified ?? false,
    };

    await tx.query(
      `INSERT INTO people.unified_employees (
         id, tenant_id, ecosystem_type, user_id, membership_id, employee_code, full_name,
         official_email, phone_e164, department, designation, reporting_manager_id,
         work_location_id, shift_name, employment_type, work_mode, joining_date,
         lifecycle_status, kyc_summary_json, hrms_employee_id, vendor_crew_id, client_employee_id
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10, $11, $12,
         $13, $14, $15, $16, COALESCE($17::date, CURRENT_DATE),
         'ACTIVE', $18::jsonb, $19, $20, $21
       )
       ON CONFLICT (tenant_id, employee_code) DO UPDATE SET
         user_id = COALESCE(EXCLUDED.user_id, people.unified_employees.user_id),
         membership_id = COALESCE(EXCLUDED.membership_id, people.unified_employees.membership_id),
         full_name = EXCLUDED.full_name,
         official_email = COALESCE(EXCLUDED.official_email, people.unified_employees.official_email),
         phone_e164 = COALESCE(EXCLUDED.phone_e164, people.unified_employees.phone_e164),
         department = EXCLUDED.department,
         designation = EXCLUDED.designation,
         reporting_manager_id = COALESCE(EXCLUDED.reporting_manager_id, people.unified_employees.reporting_manager_id),
         work_location_id = COALESCE(EXCLUDED.work_location_id, people.unified_employees.work_location_id),
         shift_name = EXCLUDED.shift_name,
         employment_type = EXCLUDED.employment_type,
         work_mode = EXCLUDED.work_mode,
         lifecycle_status = 'ACTIVE',
         kyc_summary_json = EXCLUDED.kyc_summary_json,
         hrms_employee_id = COALESCE(EXCLUDED.hrms_employee_id, people.unified_employees.hrms_employee_id),
         vendor_crew_id = COALESCE(EXCLUDED.vendor_crew_id, people.unified_employees.vendor_crew_id),
         client_employee_id = COALESCE(EXCLUDED.client_employee_id, people.unified_employees.client_employee_id)`,
      [
        unifiedId,
        ctx.tenantId,
        ctx.orgType,
        userId,
        membershipId,
        input.employeeCode,
        input.fullName,
        emailLower,
        input.phoneE164 ?? null,
        input.department,
        input.designation,
        input.reportingManagerId ?? null,
        input.workLocationId ?? null,
        input.shiftName,
        input.employmentType,
        input.workMode,
        input.joiningDate ?? null,
        JSON.stringify(kycSummary),
        hrmsEmpId,
        vendorCrewId,
        clientEmpId,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "people.standard_employee_upserted",
      resourceType: "unified_employee",
      resourceId: unifiedId,
      diff: { employeeCode: input.employeeCode, ecosystemType: ctx.orgType, roleSlug: input.roleSlug ?? null },
    });

    return {
      unifiedId,
      ecosystemType: ctx.orgType,
      employeeCode: input.employeeCode,
      fullName: input.fullName,
      roleSlug: input.roleSlug ?? null,
      hrmsEmployeeId: hrmsEmpId,
      vendorCrewId,
      clientEmployeeId: clientEmpId,
    };
  });
  // After the commit: a person's first access anywhere fires approved "new user" automations.
  if (newMemberUserId) {
    const memberships = await withSystemTx((tx) =>
      tx.query("SELECT 1 FROM core_iam.org_memberships WHERE user_id = $1 LIMIT 2", [newMemberUserId])
    );
    if (memberships.rowCount === 1) await runMailEvent({ type: "USER_CREATED", userId: newMemberUserId });
  }
  return saved;
}

export async function bulkImportStandardEmployeesCsv(ctx: TenantContext, csvText: string) {
  authorize(ctx, "people.directory:manage", { tenantId: ctx.tenantId });
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new ValidationError("CSV must contain header row and at least 1 employee row.");
  }

  const headers = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
  if (!headers.includes("employee_code") || !headers.includes("full_name")) {
    throw new ValidationError("CSV header must include standard 'employee_code' and 'full_name' columns.");
  }

  let importedCount = 0;
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (cols[idx]) rec[h] = cols[idx];
    });

    await upsertStandardEmployee(ctx, {
      employeeCode: rec.employee_code,
      fullName: rec.full_name,
      officialEmail: rec.official_email || undefined,
      phoneE164: rec.phone_e164 || undefined,
      department: rec.department || "General",
      designation: rec.designation || "Staff",
      shiftName: rec.shift_name || "GENERAL_IST",
      employmentType: (rec.employment_type as any) || "FULL_TIME",
      workMode: (rec.work_mode as any) || "OFFICE",
      joiningDate: rec.joining_date || undefined,
      roleSlug: rec.role_slug || undefined,
      badgeRfid: rec.badge_rfid || undefined,
      dietaryPreference: (rec.dietary_preference as any) || undefined,
      medicalCertExpiry: rec.medical_cert_expiry || undefined,
      policeVerified: rec.police_verified === "true",
    });
    importedCount++;
  }

  return { importedCount };
}

export async function offboardStandardEmployee(ctx: TenantContext, unifiedEmployeeId: string) {
  authorize(ctx, "people.directory:manage", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{
      id: string;
      membership_id: string | null;
      hrms_employee_id: string | null;
      vendor_crew_id: string | null;
      client_employee_id: string | null;
    }>(
      `UPDATE people.unified_employees
       SET lifecycle_status = 'OFFBOARDED'
       WHERE id = $1 AND tenant_id = $2
       RETURNING id, membership_id, hrms_employee_id, vendor_crew_id, client_employee_id`,
      [unifiedEmployeeId, ctx.tenantId]
    );
    const row = res.rows[0];
    if (!row) throw new NotFoundError("Unified employee not found.");

    if (row.membership_id) {
      await tx.query("UPDATE core_iam.org_memberships SET status = 'OFFBOARDED' WHERE id = $1", [row.membership_id]);
    }
    if (row.hrms_employee_id) {
      await tx.query("UPDATE hrms.employees SET employment_status = 'EXITED' WHERE id = $1", [row.hrms_employee_id]);
    }
    if (row.vendor_crew_id) {
      await tx.query("UPDATE erp_vendor.vendor_crew SET status = 'INACTIVE' WHERE id = $1", [row.vendor_crew_id]);
    }
    if (row.client_employee_id) {
      await tx.query(
        "UPDATE client_meal.client_employees SET lifecycle_status = 'OFFBOARDED', offboarded_at = now() WHERE id = $1",
        [row.client_employee_id]
      );
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "people.standard_employee_offboarded",
      resourceType: "unified_employee",
      resourceId: unifiedEmployeeId,
    });

    return { unifiedId: unifiedEmployeeId, lifecycleStatus: "OFFBOARDED" as const };
  });
}

export async function listUnifiedDirectoryAndRoles(ctx: TenantContext) {
  authorize(ctx, "people.directory:read", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const settingsRes = await tx.query(
      "SELECT hrms_enabled, attendance_mode, leave_wfh_enabled, payroll_vault_enabled, employee_code_prefix FROM people.org_hrms_settings WHERE tenant_id = $1",
      [ctx.tenantId]
    );
    const empRes = await tx.query<{
      id: string;
      employee_code: string;
      full_name: string;
      official_email: string | null;
      phone_e164: string | null;
      ecosystem_type: string;
      department: string;
      designation: string;
      shift_name: string;
      employment_type: string;
      work_mode: string;
      joining_date: string;
      lifecycle_status: string;
      kyc_summary_json: Record<string, unknown>;
      assigned_roles: string[];
    }>(
      `SELECT
         ue.id, ue.employee_code, ue.full_name, ue.official_email, ue.phone_e164,
         ue.ecosystem_type, ue.department, ue.designation, ue.shift_name,
         ue.employment_type, ue.work_mode, ue.joining_date::text, ue.lifecycle_status,
         ue.kyc_summary_json,
         COALESCE(
           ARRAY_AGG(r.slug) FILTER (WHERE r.slug IS NOT NULL),
           '{}'::text[]
         ) AS assigned_roles
       FROM people.unified_employees ue
       LEFT JOIN core_iam.membership_roles mr ON mr.membership_id = ue.membership_id
       LEFT JOIN core_iam.roles r ON r.id = mr.role_id
       GROUP BY ue.id
       ORDER BY ue.employee_code ASC
       LIMIT 300`
    );

    const availableRoles = Object.entries(SYSTEM_ROLE_TEMPLATES)
      .filter(([, tmpl]) => tmpl.orgType === ctx.orgType)
      .map(([slug, tmpl]) => ({
        slug,
        name: tmpl.name,
        orgType: tmpl.orgType,
        permissionCount: tmpl.permissions.length,
      }));

    const roleArchitectureMatrix = {
      PLATFORM_OPERATOR: Object.entries(SYSTEM_ROLE_TEMPLATES)
        .filter(([, t]) => t.orgType === "PLATFORM_OPERATOR")
        .map(([slug, t]) => ({ slug, name: t.name, permissionCount: t.permissions.length })),
      VENDOR: Object.entries(SYSTEM_ROLE_TEMPLATES)
        .filter(([, t]) => t.orgType === "VENDOR")
        .map(([slug, t]) => ({ slug, name: t.name, permissionCount: t.permissions.length })),
      CLIENT: Object.entries(SYSTEM_ROLE_TEMPLATES)
        .filter(([, t]) => t.orgType === "CLIENT")
        .map(([slug, t]) => ({ slug, name: t.name, permissionCount: t.permissions.length })),
    };

    return {
      orgType: ctx.orgType,
      csvTemplateHeaders: [...STANDARD_HRMS_CSV_HEADERS],
      hrmsSettings: settingsRes.rows[0] ?? {
        hrms_enabled: true,
        attendance_mode: "GEOFENCED",
        leave_wfh_enabled: true,
        payroll_vault_enabled: false,
        employee_code_prefix: ctx.orgType === "VENDOR" ? "VND" : ctx.orgType === "CLIENT" ? "CLI" : "INFM",
      },
      employees: empRes.rows,
      availableRoles,
      roleArchitectureMatrix,
    };
  });
}
