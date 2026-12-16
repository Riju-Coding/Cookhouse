import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { SqlClient, TenantContext } from "@/src/core/db/types";
import { assertSeparationOfDuties, authorize } from "@/src/core/iam/policy";
import { ConflictError, ForbiddenError, NotFoundError } from "@/src/core/errors/problem";
import { decryptSecret, encryptSecret, uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { queueNotificationInTx } from "@/src/core/notify/notification.service";

export const UpsertInternalEmployeeSchema = z.object({
  userId: z.string().uuid(),
  membershipId: z.string().uuid().optional(),
  employeeCode: z.string().min(2).max(40),
  fullName: z.string().min(2).max(120),
  corporateEmail: z.string().email(),
  department: z.string().min(2).max(80),
  designation: z.string().min(2).max(80),
  reportingManagerId: z.string().uuid().optional(),
  workMode: z.enum(["OFFICE", "REMOTE", "HYBRID"]).default("HYBRID"),
  shiftName: z.string().default("GENERAL_IST"),
});

export async function upsertInternalEmployee(
  ctx: TenantContext,
  rawInput: z.input<typeof UpsertInternalEmployeeSchema>
) {
  authorize(ctx, "hrms.employee:manage", { tenantId: ctx.tenantId });
  const input = UpsertInternalEmployeeSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    const res = await tx.query<{ id: string }>(
      `INSERT INTO hrms.employees (
         id, tenant_id, user_id, membership_id, employee_code, full_name,
         corporate_email, department, designation, reporting_manager_id, work_mode, shift_name
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         department = EXCLUDED.department,
         designation = EXCLUDED.designation,
         reporting_manager_id = EXCLUDED.reporting_manager_id,
         work_mode = EXCLUDED.work_mode,
         shift_name = EXCLUDED.shift_name
       RETURNING id`,
      [
        id,
        ctx.tenantId,
        input.userId,
        input.membershipId ?? null,
        input.employeeCode,
        input.fullName,
        input.corporateEmail.toLowerCase(),
        input.department,
        input.designation,
        input.reportingManagerId ?? null,
        input.workMode,
        input.shiftName,
      ]
    );
    return { id: res.rows[0].id, ...input };
  });
}

export async function listInternalEmployeesAndOrgTree(ctx: TenantContext) {
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{
      id: string;
      employee_code: string;
      full_name: string;
      corporate_email: string;
      department: string;
      designation: string;
      reporting_manager_id: string | null;
      work_mode: string;
      employment_status: string;
    }>(
      `SELECT id, employee_code, full_name, corporate_email, department, designation,
              reporting_manager_id, work_mode, employment_status
       FROM hrms.employees
       ORDER BY department, full_name`
    );
    return res.rows;
  });
}

export const ClockAttendanceSchema = z.object({
  workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  workMode: z.enum(["OFFICE", "REMOTE", "FIELD"]),
  geoLat: z.number().min(-90).max(90).optional(),
  geoLng: z.number().min(-180).max(180).optional(),
});

export async function clockAttendanceForSelf(
  ctx: TenantContext,
  rawInput: z.input<typeof ClockAttendanceSchema>
) {
  authorize(ctx, "hrms.attendance:self", { tenantId: ctx.tenantId });
  const input = ClockAttendanceSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const hrmsRes = await tx.query<{ id: string }>(
      "SELECT id FROM hrms.employees WHERE user_id = $1 AND employment_status = 'ACTIVE'",
      [ctx.userId]
    );
    const uniRes = await tx.query<{ id: string }>(
      "SELECT id FROM people.unified_employees WHERE user_id = $1 AND lifecycle_status = 'ACTIVE' LIMIT 1",
      [ctx.userId]
    );
    const empId = hrmsRes.rows[0]?.id ?? null;
    const unifiedEmpId = uniRes.rows[0]?.id ?? null;
    if (!empId && !unifiedEmpId) {
      throw new NotFoundError("Active employee profile not found.");
    }

    const status = input.workMode === "REMOTE" ? "WFH" : "PRESENT";
    const id = uuidv7();
    if (empId) {
      await tx.query(
        `INSERT INTO hrms.attendance_logs (
           id, tenant_id, employee_id, unified_employee_id, work_date, work_mode, geo_lat, geo_lng, status
         ) VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9)
         ON CONFLICT (employee_id, work_date) DO UPDATE SET
           clock_out_at = now(),
           work_mode = EXCLUDED.work_mode,
           unified_employee_id = COALESCE(hrms.attendance_logs.unified_employee_id, EXCLUDED.unified_employee_id),
           status = EXCLUDED.status`,
        [id, ctx.tenantId, empId, unifiedEmpId, input.workDate, input.workMode, input.geoLat ?? null, input.geoLng ?? null, status]
      );
    } else {
      await tx.query(
        `INSERT INTO hrms.attendance_logs (
           id, tenant_id, employee_id, unified_employee_id, work_date, work_mode, geo_lat, geo_lng, status
         ) VALUES ($1, $2, NULL, $3, $4::date, $5, $6, $7, $8)
         ON CONFLICT (unified_employee_id, work_date) WHERE unified_employee_id IS NOT NULL DO UPDATE SET
           clock_out_at = now(),
           work_mode = EXCLUDED.work_mode,
           status = EXCLUDED.status`,
        [id, ctx.tenantId, unifiedEmpId, input.workDate, input.workMode, input.geoLat ?? null, input.geoLng ?? null, status]
      );
    }

    return { employeeId: empId ?? unifiedEmpId!, unifiedEmployeeId: unifiedEmpId, workDate: input.workDate, status };
  });
}

export const SubmitLeaveWfhSchema = z.object({
  requestKind: z.enum(["ANNUAL_LEAVE", "SICK_LEAVE", "CASUAL_LEAVE", "WFH"]),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().min(3).max(1000),
});

export const DEFAULT_LEAVE_ALLOCATIONS: Record<"ANNUAL_LEAVE" | "SICK_LEAVE" | "CASUAL_LEAVE" | "WFH", number> = {
  ANNUAL_LEAVE: 15,
  SICK_LEAVE: 12,
  CASUAL_LEAVE: 12,
  WFH: 24,
};

function computeInclusiveDays(startDate: string, endDate: string): number {
  const s = Date.parse(`${startDate}T00:00:00Z`);
  const e = Date.parse(`${endDate}T00:00:00Z`);
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return 1;
  return Math.floor((e - s) / 86_400_000) + 1;
}

async function ensureLeaveBalancesInTx(
  tx: SqlClient,
  tenantId: string,
  unifiedEmployeeId: string,
  leaveYear: number
) {
  for (const [leaveType, allocated] of Object.entries(DEFAULT_LEAVE_ALLOCATIONS)) {
    await tx.query(
      `INSERT INTO hrms.leave_balances (id, tenant_id, unified_employee_id, leave_year, leave_type, allocated_days)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, unified_employee_id, leave_year, leave_type) DO NOTHING`,
      [uuidv7(), tenantId, unifiedEmployeeId, leaveYear, leaveType, allocated]
    );
  }
  const rowsRes = await tx.query<{
    leave_type: string;
    leave_year: number;
    allocated_days: string;
    used_days: string;
    pending_days: string;
  }>(
    `SELECT leave_type, leave_year, allocated_days::text, used_days::text, pending_days::text
     FROM hrms.leave_balances
     WHERE unified_employee_id = $1 AND leave_year = $2
     ORDER BY leave_type`,
    [unifiedEmployeeId, leaveYear]
  );
  return rowsRes.rows.map((r) => {
    const allocated = Number(r.allocated_days);
    const used = Number(r.used_days);
    const pending = Number(r.pending_days);
    return {
      leaveType: r.leave_type,
      leaveYear: r.leave_year,
      allocatedDays: allocated,
      usedDays: used,
      pendingDays: pending,
      availableDays: Number(Math.max(0, allocated - used - pending).toFixed(1)),
    };
  });
}

/**
 * HRM-02 WFH / Leave Workflow:
 * Supports both `hrms.employees` and `people.unified_employees`, tracks leave balance quotas,
 * spawns `HR_LEAVE_WFH` work_item, binds SoD approval step, and enqueues manager notification.
 */
export async function submitLeaveOrWfhRequest(
  ctx: TenantContext,
  rawInput: z.input<typeof SubmitLeaveWfhSchema>
) {
  authorize(ctx, "hrms.attendance:self", { tenantId: ctx.tenantId });
  const input = SubmitLeaveWfhSchema.parse(rawInput);
  const daysCount = computeInclusiveDays(input.startDate, input.endDate);
  const leaveYear = Number(input.startDate.slice(0, 4)) || new Date().getUTCFullYear();

  return withTenantTx(ctx, async (tx) => {
    const empRes = await tx.query<{
      id: string;
      full_name: string;
      reporting_manager_id: string | null;
    }>(
      "SELECT id, full_name, reporting_manager_id FROM hrms.employees WHERE user_id = $1 AND employment_status = 'ACTIVE'",
      [ctx.userId]
    );
    const uniRes = await tx.query<{
      id: string;
      full_name: string;
      reporting_manager_id: string | null;
    }>(
      "SELECT id, full_name, reporting_manager_id FROM people.unified_employees WHERE user_id = $1 AND lifecycle_status = 'ACTIVE' LIMIT 1",
      [ctx.userId]
    );
    const emp = empRes.rows[0] ?? null;
    const uniEmp = uniRes.rows[0] ?? null;
    if (!emp && !uniEmp) throw new NotFoundError("Active employee profile not found.");

    const displayName = emp?.full_name ?? uniEmp!.full_name;
    let managerUserId: string | null = null;
    if (emp?.reporting_manager_id) {
      const mgr = await tx.query<{ user_id: string }>(
        "SELECT user_id FROM hrms.employees WHERE id = $1 AND employment_status = 'ACTIVE'",
        [emp.reporting_manager_id]
      );
      managerUserId = mgr.rows[0]?.user_id ?? null;
    } else if (uniEmp?.reporting_manager_id) {
      const mgr = await tx.query<{ user_id: string | null }>(
        "SELECT user_id FROM people.unified_employees WHERE id = $1 AND lifecycle_status = 'ACTIVE'",
        [uniEmp.reporting_manager_id]
      );
      managerUserId = mgr.rows[0]?.user_id ?? null;
    }

    if (uniEmp) {
      const balances = await ensureLeaveBalancesInTx(tx, ctx.tenantId, uniEmp.id, leaveYear);
      const bucket = balances.find((b) => b.leaveType === input.requestKind);
      if (bucket && bucket.availableDays < daysCount) {
        throw new ConflictError(
          `Insufficient ${input.requestKind} balance: ${bucket.availableDays} days available, requested ${daysCount} days.`
        );
      }
      await tx.query(
        `UPDATE hrms.leave_balances
         SET pending_days = pending_days + $3
         WHERE unified_employee_id = $1 AND leave_year = $2 AND leave_type = $4`,
        [uniEmp.id, leaveYear, daysCount, input.requestKind]
      );
    }

    const workItemId = uuidv7();
    const ticketNo = `HRW-${Date.now().toString().slice(-6)}-${workItemId.slice(0, 4).toUpperCase()}`;

    await tx.query(
      `INSERT INTO core_work.work_items (
         id, tenant_id, work_type, ticket_number, title, description,
         status, priority, sensitivity, requester_user_id, assigned_user_id
       ) VALUES ($1, $2, 'HR_LEAVE_WFH', $3, $4, $5, 'AWAITING_APPROVAL', 3, 'STANDARD', $6, $7)`,
      [
        workItemId,
        ctx.tenantId,
        ticketNo,
        `${input.requestKind}: ${displayName} (${input.startDate} to ${input.endDate})`,
        input.reason,
        ctx.userId,
        managerUserId,
      ]
    );

    if (managerUserId) {
      await tx.query(
        `INSERT INTO core_work.approval_steps (
           id, tenant_id, work_item_id, step_order, requester_user_id, approver_user_id, decision
         ) VALUES ($1, $2, $3, 1, $4, $5, 'PENDING')`,
        [uuidv7(), ctx.tenantId, workItemId, ctx.userId, managerUserId]
      );
      await queueNotificationInTx(tx, {
        tenantId: ctx.tenantId,
        recipientUserId: managerUserId,
        channel: "IN_APP",
        title: `${input.requestKind} Approval Needed: ${displayName}`,
        body: `${input.startDate} to ${input.endDate} (${daysCount}d) — ${input.reason}`,
        referenceType: "work_item",
        referenceId: workItemId,
      });
    }

    const reqId = uuidv7();
    await tx.query(
      `INSERT INTO hrms.leave_wfh_requests (
         id, tenant_id, employee_id, unified_employee_id, request_kind, start_date, end_date,
         days_count, reason, work_item_id, approver_user_id, approval_status
       ) VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10, $11, 'PENDING')`,
      [
        reqId,
        ctx.tenantId,
        emp?.id ?? null,
        uniEmp?.id ?? null,
        input.requestKind,
        input.startDate,
        input.endDate,
        daysCount,
        input.reason,
        workItemId,
        managerUserId,
      ]
    );

    return {
      leaveWfhId: reqId,
      workItemId,
      ticketNo,
      daysCount,
      routedToManagerUserId: managerUserId,
      approvalStatus: "PENDING" as const,
    };
  });
}

export async function decideLeaveOrWfhRequest(
  ctx: TenantContext,
  leaveWfhId: string,
  decision: "APPROVED" | "REJECTED",
  notes?: string
) {
  authorize(ctx, "hrms.leave:approve", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const reqRes = await tx.query<{
      id: string;
      employee_id: string | null;
      unified_employee_id: string | null;
      request_kind: string;
      start_date: string;
      days_count: string;
      work_item_id: string;
      approval_status: string;
      requester_user_id: string;
    }>(
      `SELECT l.id, l.employee_id, l.unified_employee_id, l.request_kind, l.start_date::text,
              l.days_count::text, l.work_item_id, l.approval_status,
              COALESCE(e.user_id, u.user_id) AS requester_user_id
       FROM hrms.leave_wfh_requests l
       LEFT JOIN hrms.employees e ON e.id = l.employee_id
       LEFT JOIN people.unified_employees u ON u.id = l.unified_employee_id
       WHERE l.id = $1 FOR UPDATE OF l`,
      [leaveWfhId]
    );
    const req = reqRes.rows[0];
    if (!req) throw new NotFoundError("Leave/WFH request not found.");
    assertSeparationOfDuties(ctx, req.requester_user_id);
    if (req.approval_status !== "PENDING") throw new ConflictError("Request already decided.");

    await tx.query(
      "UPDATE hrms.leave_wfh_requests SET approval_status = $2, decided_at = now() WHERE id = $1",
      [leaveWfhId, decision]
    );
    if (req.unified_employee_id) {
      const leaveYear = Number(req.start_date.slice(0, 4)) || new Date().getUTCFullYear();
      const days = Number(req.days_count || "1");
      if (decision === "APPROVED") {
        await tx.query(
          `UPDATE hrms.leave_balances
           SET pending_days = GREATEST(0, pending_days - $3),
               used_days = used_days + $3
           WHERE unified_employee_id = $1 AND leave_year = $2 AND leave_type = $4`,
          [req.unified_employee_id, leaveYear, days, req.request_kind]
        );
      } else {
        await tx.query(
          `UPDATE hrms.leave_balances
           SET pending_days = GREATEST(0, pending_days - $3)
           WHERE unified_employee_id = $1 AND leave_year = $2 AND leave_type = $4`,
          [req.unified_employee_id, leaveYear, days, req.request_kind]
        );
      }
    }
    await tx.query(
      `UPDATE core_work.approval_steps
       SET decision = $2, decision_notes = $3, decided_by_user_id = $4, decided_at = now()
       WHERE work_item_id = $1 AND decision = 'PENDING'`,
      [req.work_item_id, decision, notes ?? null, ctx.userId]
    );
    await tx.query("UPDATE core_work.work_items SET status = $2 WHERE id = $1", [req.work_item_id, decision]);

    await queueNotificationInTx(tx, {
      tenantId: ctx.tenantId,
      recipientUserId: req.requester_user_id,
      channel: "IN_APP",
      title: `Leave/WFH ${decision}`,
      body: notes ?? `Your request was ${decision.toLowerCase()}.`,
      referenceType: "work_item",
      referenceId: req.work_item_id,
    });

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: `hrms.leave_wfh_${decision.toLowerCase()}`,
      resourceType: "leave_wfh_request",
      resourceId: leaveWfhId,
    });

    return { leaveWfhId, workItemId: req.work_item_id, approvalStatus: decision };
  });
}

export const UpsertCompSchema = z.object({
  employeeId: z.string().uuid(),
  monthlyCtcInr: z.number().positive(),
  bankAccountNo: z.string().min(6).max(34),
  pan: z.string().length(10).optional(),
  taxRegime: z.enum(["NEW", "OLD"]).default("NEW"),
});

/**
 * HRM-04 Confidential HRSD Compensation Vault:
 * Double-gated by `hrms.payroll:export` ABAC + PostgreSQL RLS (`app.current_hr_scope = 'GRANTED'`)
 * + AES-256-GCM field encryption so even DB dumps never expose plaintext CTC/Bank/PAN.
 */
export async function upsertConfidentialCompensation(
  ctx: TenantContext,
  rawInput: z.input<typeof UpsertCompSchema>
) {
  authorize(ctx, "hrms.payroll:export", { tenantId: ctx.tenantId, sensitivity: "HR_RESTRICTED" });
  const input = UpsertCompSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO hrms_restricted.compensation_records (
         id, tenant_id, employee_id, monthly_ctc_enc, bank_account_enc, pan_enc, tax_regime, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (employee_id) DO UPDATE SET
         monthly_ctc_enc = EXCLUDED.monthly_ctc_enc,
         bank_account_enc = EXCLUDED.bank_account_enc,
         pan_enc = EXCLUDED.pan_enc,
         tax_regime = EXCLUDED.tax_regime,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [
        id,
        ctx.tenantId,
        input.employeeId,
        encryptSecret(input.monthlyCtcInr.toFixed(2)),
        encryptSecret(input.bankAccountNo),
        input.pan ? encryptSecret(input.pan) : null,
        input.taxRegime,
        ctx.userId,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "hrms_restricted.compensation_updated",
      resourceType: "employee",
      resourceId: input.employeeId,
    });

    return { employeeId: input.employeeId, taxRegime: input.taxRegime, savedEncrypted: true };
  });
}

export async function exportConfidentialPayrollSummary(ctx: TenantContext) {
  authorize(ctx, "hrms.payroll:export", { tenantId: ctx.tenantId, sensitivity: "HR_RESTRICTED" });

  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{
      employee_id: string;
      employee_code: string;
      full_name: string;
      department: string;
      monthly_ctc_enc: Buffer;
      bank_account_enc: Buffer;
      tax_regime: string;
    }>(
      `SELECT c.employee_id, e.employee_code, e.full_name, e.department,
              c.monthly_ctc_enc, c.bank_account_enc, c.tax_regime
       FROM hrms_restricted.compensation_records c
       JOIN hrms.employees e ON e.id = c.employee_id
       ORDER BY e.employee_code`
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "hrms_restricted.payroll_exported",
      resourceType: "payroll_batch",
      resourceId: ctx.tenantId,
      diff: { rowCount: res.rowCount },
    });

    return res.rows.map((r) => {
      const acct = decryptSecret(r.bank_account_enc);
      const maskedAcct = acct.length > 4 ? `******${acct.slice(-4)}` : "****";
      return {
        employeeId: r.employee_id,
        employeeCode: r.employee_code,
        fullName: r.full_name,
        department: r.department,
        monthlyCtcInr: Number(decryptSecret(r.monthly_ctc_enc)),
        bankAccountMasked: maskedAcct,
        taxRegime: r.tax_regime,
      };
    });
  });
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export const UpsertSalaryStructureSchema = z.object({
  unifiedEmployeeId: z.string().uuid(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  payFrequency: z.enum(["MONTHLY", "BIWEEKLY", "WEEKLY"]).default("MONTHLY"),
  taxRegime: z.enum(["NEW", "OLD"]).default("NEW"),
  monthlyCtcInr: z.number().positive(),
  basicInr: z.number().nonnegative().optional(),
  hraInr: z.number().nonnegative().optional(),
  conveyanceInr: z.number().nonnegative().optional(),
  medicalAllowanceInr: z.number().nonnegative().optional(),
  specialAllowanceInr: z.number().nonnegative().optional(),
  employerPfInr: z.number().nonnegative().optional(),
  employeePfInr: z.number().nonnegative().optional(),
  employerEsicInr: z.number().nonnegative().optional(),
  employeeEsicInr: z.number().nonnegative().optional(),
  professionalTaxInr: z.number().nonnegative().optional(),
  tdsMonthlyInr: z.number().nonnegative().optional(),
  bankAccountNo: z.string().trim().min(6).max(34),
  ifscCode: z.string().trim().min(4).max(20).optional(),
  pan: z.string().trim().length(10).optional(),
  uan: z.string().trim().min(6).max(24).optional(),
  esicNo: z.string().trim().min(6).max(24).optional(),
});

export interface SalaryBreakupPayload {
  monthlyCtcInr: number;
  annualCtcInr: number;
  basicInr: number;
  hraInr: number;
  conveyanceInr: number;
  medicalAllowanceInr: number;
  specialAllowanceInr: number;
  grossEarningsInr: number;
  employerPfInr: number;
  employeePfInr: number;
  employerEsicInr: number;
  employeeEsicInr: number;
  professionalTaxInr: number;
  tdsMonthlyInr: number;
  totalDeductionsInr: number;
  netTakeHomeInr: number;
}

export function computeSalaryBreakup(input: z.infer<typeof UpsertSalaryStructureSchema>): SalaryBreakupPayload {
  const ctc = round2(input.monthlyCtcInr);
  const basicInr = round2(input.basicInr ?? ctc * 0.5);
  const hraInr = round2(input.hraInr ?? basicInr * 0.4);
  const conveyanceInr = round2(input.conveyanceInr ?? (ctc >= 15000 ? 1600 : 0));
  const medicalAllowanceInr = round2(input.medicalAllowanceInr ?? (ctc >= 15000 ? 1250 : 0));
  const employerPfInr = round2(
    input.employerPfInr ?? (ctc >= 10000 ? Math.min(1800, basicInr * 0.12) : 0)
  );
  const employeePfInr = round2(input.employeePfInr ?? employerPfInr);
  const employerEsicInr = round2(input.employerEsicInr ?? (ctc <= 21000 ? ctc * 0.0325 : 0));
  const employeeEsicInr = round2(input.employeeEsicInr ?? (ctc <= 21000 ? ctc * 0.0075 : 0));
  const professionalTaxInr = round2(input.professionalTaxInr ?? (ctc >= 15000 ? 200 : 0));
  const tdsMonthlyInr = round2(input.tdsMonthlyInr ?? 0);
  const specialAllowanceInr = round2(
    input.specialAllowanceInr ??
      Math.max(0, ctc - basicInr - hraInr - conveyanceInr - medicalAllowanceInr - employerPfInr - employerEsicInr)
  );
  const grossEarningsInr = round2(basicInr + hraInr + conveyanceInr + medicalAllowanceInr + specialAllowanceInr);
  const totalDeductionsInr = round2(employeePfInr + employeeEsicInr + professionalTaxInr + tdsMonthlyInr);
  const netTakeHomeInr = round2(Math.max(0, grossEarningsInr - totalDeductionsInr));

  return {
    monthlyCtcInr: ctc,
    annualCtcInr: round2(ctc * 12),
    basicInr,
    hraInr,
    conveyanceInr,
    medicalAllowanceInr,
    specialAllowanceInr,
    grossEarningsInr,
    employerPfInr,
    employeePfInr,
    employerEsicInr,
    employeeEsicInr,
    professionalTaxInr,
    tdsMonthlyInr,
    totalDeductionsInr,
    netTakeHomeInr,
  };
}

export async function upsertEmployeeSalaryStructure(
  ctx: TenantContext,
  rawInput: z.input<typeof UpsertSalaryStructureSchema>
) {
  authorize(ctx, "hrms.payroll:export", { tenantId: ctx.tenantId, sensitivity: "HR_RESTRICTED" });
  const input = UpsertSalaryStructureSchema.parse(rawInput);
  const breakup = computeSalaryBreakup(input);
  const effectiveFrom = input.effectiveFrom ?? new Date().toISOString().slice(0, 10);

  return withTenantTx(ctx, async (tx) => {
    const empRes = await tx.query<{ id: string; hrms_employee_id: string | null; full_name: string }>(
      "SELECT id, hrms_employee_id, full_name FROM people.unified_employees WHERE id = $1",
      [input.unifiedEmployeeId]
    );
    const uni = empRes.rows[0];
    if (!uni) throw new NotFoundError("Unified employee not found in active organization.");

    const id = uuidv7();
    await tx.query(
      `INSERT INTO hrms_restricted.compensation_structures (
         id, tenant_id, unified_employee_id, effective_from, pay_frequency, currency, tax_regime,
         breakup_enc, bank_account_enc, ifsc_enc, pan_enc, uan_enc, esic_enc, updated_by
       ) VALUES ($1, $2, $3, $4::date, $5, 'INR', $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (unified_employee_id) DO UPDATE SET
         effective_from = EXCLUDED.effective_from,
         pay_frequency = EXCLUDED.pay_frequency,
         tax_regime = EXCLUDED.tax_regime,
         breakup_enc = EXCLUDED.breakup_enc,
         bank_account_enc = EXCLUDED.bank_account_enc,
         ifsc_enc = EXCLUDED.ifsc_enc,
         pan_enc = EXCLUDED.pan_enc,
         uan_enc = EXCLUDED.uan_enc,
         esic_enc = EXCLUDED.esic_enc,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [
        id,
        ctx.tenantId,
        uni.id,
        effectiveFrom,
        input.payFrequency,
        input.taxRegime,
        encryptSecret(JSON.stringify(breakup)),
        encryptSecret(input.bankAccountNo),
        input.ifscCode ? encryptSecret(input.ifscCode.toUpperCase()) : null,
        input.pan ? encryptSecret(input.pan.toUpperCase()) : null,
        input.uan ? encryptSecret(input.uan) : null,
        input.esicNo ? encryptSecret(input.esicNo) : null,
        ctx.userId,
      ]
    );

    // Keep legacy internal compensation table synchronized when `hrms_employee_id` exists
    if (uni.hrms_employee_id) {
      await tx.query(
        `INSERT INTO hrms_restricted.compensation_records (
           id, tenant_id, employee_id, monthly_ctc_enc, bank_account_enc, pan_enc, tax_regime, updated_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (employee_id) DO UPDATE SET
           monthly_ctc_enc = EXCLUDED.monthly_ctc_enc,
           bank_account_enc = EXCLUDED.bank_account_enc,
           pan_enc = EXCLUDED.pan_enc,
           tax_regime = EXCLUDED.tax_regime,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()`,
        [
          uuidv7(),
          ctx.tenantId,
          uni.hrms_employee_id,
          encryptSecret(breakup.monthlyCtcInr.toFixed(2)),
          encryptSecret(input.bankAccountNo),
          input.pan ? encryptSecret(input.pan.toUpperCase()) : null,
          input.taxRegime,
          ctx.userId,
        ]
      );
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "hrms_restricted.salary_structure_saved",
      resourceType: "unified_employee",
      resourceId: uni.id,
      diff: { effectiveFrom, monthlyCtcInr: breakup.monthlyCtcInr, payFrequency: input.payFrequency },
    });

    return { unifiedEmployeeId: uni.id, effectiveFrom, payFrequency: input.payFrequency, taxRegime: input.taxRegime, breakup };
  });
}

export async function listCompensationStructuresSummary(ctx: TenantContext) {
  authorize(ctx, "hrms.payroll:export", { tenantId: ctx.tenantId, sensitivity: "HR_RESTRICTED" });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{
      unified_employee_id: string;
      employee_code: string;
      full_name: string;
      department: string;
      designation: string;
      effective_from: string;
      pay_frequency: string;
      tax_regime: string;
      breakup_enc: Buffer;
      bank_account_enc: Buffer;
    }>(
      `SELECT s.unified_employee_id, u.employee_code, u.full_name, u.department, u.designation,
              s.effective_from::text, s.pay_frequency, s.tax_regime, s.breakup_enc, s.bank_account_enc
       FROM hrms_restricted.compensation_structures s
       JOIN people.unified_employees u ON u.id = s.unified_employee_id
       ORDER BY u.employee_code`
    );
    return res.rows.map((r) => {
      const breakup = JSON.parse(decryptSecret(r.breakup_enc)) as SalaryBreakupPayload;
      const acct = decryptSecret(r.bank_account_enc);
      return {
        unifiedEmployeeId: r.unified_employee_id,
        employeeCode: r.employee_code,
        fullName: r.full_name,
        department: r.department,
        designation: r.designation,
        effectiveFrom: r.effective_from,
        payFrequency: r.pay_frequency,
        taxRegime: r.tax_regime,
        bankAccountMasked: acct.length > 4 ? `******${acct.slice(-4)}` : "****",
        breakup,
      };
    });
  });
}

export const UpdateEmployeePersonalProfileSchema = z.object({
  department: z.string().trim().min(1).max(80).optional(),
  designation: z.string().trim().min(1).max(80).optional(),
  shiftName: z.string().trim().min(1).max(48).optional(),
  workMode: z.enum(["OFFICE", "ONSITE_KITCHEN", "FIELD", "REMOTE", "HYBRID"]).optional(),
  reportingManagerId: z.string().uuid().nullable().optional(),
  gender: z.enum(["MALE", "FEMALE", "OTHER", "PREFER_NOT_TO_SAY"]).nullable().optional(),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  bloodGroup: z.string().trim().max(12).nullable().optional(),
  currentAddress: z.string().trim().max(500).nullable().optional(),
  probationEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  emergencyContactName: z.string().trim().max(120).optional(),
  emergencyContactPhone: z.string().trim().max(24).optional(),
});

export async function updateEmployeePersonalProfile(
  ctx: TenantContext,
  unifiedEmployeeId: string,
  rawInput: z.input<typeof UpdateEmployeePersonalProfileSchema>
) {
  authorize(ctx, "people.directory:manage", { tenantId: ctx.tenantId });
  const input = UpdateEmployeePersonalProfileSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const curRes = await tx.query<{
      id: string;
      hrms_employee_id: string | null;
      emergency_contact_json: Record<string, unknown>;
    }>(
      "SELECT id, hrms_employee_id, emergency_contact_json FROM people.unified_employees WHERE id = $1",
      [unifiedEmployeeId]
    );
    const cur = curRes.rows[0];
    if (!cur) throw new NotFoundError("Unified employee not found.");

    const emergencyJson = {
      ...(cur.emergency_contact_json ?? {}),
      ...(input.emergencyContactName !== undefined ? { name: input.emergencyContactName } : {}),
      ...(input.emergencyContactPhone !== undefined ? { phone: input.emergencyContactPhone } : {}),
    };

    await tx.query(
      `UPDATE people.unified_employees
       SET department = COALESCE($2, department),
           designation = COALESCE($3, designation),
           shift_name = COALESCE($4, shift_name),
           work_mode = COALESCE($5, work_mode),
           reporting_manager_id = CASE WHEN $6::boolean THEN $7 ELSE reporting_manager_id END,
           gender = CASE WHEN $8::boolean THEN $9 ELSE gender END,
           date_of_birth = CASE WHEN $10::boolean THEN $11::date ELSE date_of_birth END,
           blood_group = CASE WHEN $12::boolean THEN $13 ELSE blood_group END,
           current_address = CASE WHEN $14::boolean THEN $15 ELSE current_address END,
           probation_end_date = CASE WHEN $16::boolean THEN $17::date ELSE probation_end_date END,
           emergency_contact_json = $18::jsonb
       WHERE id = $1`,
      [
        unifiedEmployeeId,
        input.department ?? null,
        input.designation ?? null,
        input.shiftName ?? null,
        input.workMode ?? null,
        input.reportingManagerId !== undefined,
        input.reportingManagerId ?? null,
        input.gender !== undefined,
        input.gender ?? null,
        input.dateOfBirth !== undefined,
        input.dateOfBirth ?? null,
        input.bloodGroup !== undefined,
        input.bloodGroup ?? null,
        input.currentAddress !== undefined,
        input.currentAddress ?? null,
        input.probationEndDate !== undefined,
        input.probationEndDate ?? null,
        JSON.stringify(emergencyJson),
      ]
    );

    if (cur.hrms_employee_id && (input.department || input.designation || input.shiftName || input.workMode)) {
      const hrmsMode = input.workMode === "ONSITE_KITCHEN" || input.workMode === "FIELD" ? "HYBRID" : input.workMode;
      await tx.query(
        `UPDATE hrms.employees
         SET department = COALESCE($2, department),
             designation = COALESCE($3, designation),
             shift_name = COALESCE($4, shift_name),
             work_mode = COALESCE($5, work_mode)
         WHERE id = $1`,
        [cur.hrms_employee_id, input.department ?? null, input.designation ?? null, input.shiftName ?? null, hrmsMode ?? null]
      );
    }

    return { unifiedEmployeeId, updated: true };
  });
}

export const AllocateLeaveQuotaSchema = z.object({
  unifiedEmployeeId: z.string().uuid(),
  leaveYear: z.number().int().min(2020).max(2099).optional(),
  leaveType: z.enum(["ANNUAL_LEAVE", "SICK_LEAVE", "CASUAL_LEAVE", "WFH"]),
  allocatedDays: z.number().min(0).max(365),
});

export async function allocateEmployeeLeaveQuota(
  ctx: TenantContext,
  rawInput: z.input<typeof AllocateLeaveQuotaSchema>
) {
  authorize(ctx, "people.directory:manage", { tenantId: ctx.tenantId });
  const input = AllocateLeaveQuotaSchema.parse(rawInput);
  const leaveYear = input.leaveYear ?? new Date().getUTCFullYear();

  return withTenantTx(ctx, async (tx) => {
    await tx.query(
      `INSERT INTO hrms.leave_balances (id, tenant_id, unified_employee_id, leave_year, leave_type, allocated_days)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, unified_employee_id, leave_year, leave_type) DO UPDATE SET
         allocated_days = EXCLUDED.allocated_days`,
      [uuidv7(), ctx.tenantId, input.unifiedEmployeeId, leaveYear, input.leaveType, input.allocatedDays]
    );
    return ensureLeaveBalancesInTx(tx, ctx.tenantId, input.unifiedEmployeeId, leaveYear);
  });
}

export async function getEmployee360Profile(ctx: TenantContext, unifiedEmployeeId: string) {
  const canReadDirectory = ctx.permissions.has("people.directory:read") || ctx.permissions.has("people.directory:manage");
  const currentYear = new Date().getUTCFullYear();

  return withTenantTx(ctx, async (tx) => {
    const empRes = await tx.query<{
      id: string;
      tenant_id: string;
      ecosystem_type: string;
      user_id: string | null;
      membership_id: string | null;
      employee_code: string;
      full_name: string;
      official_email: string | null;
      phone_e164: string | null;
      department: string;
      designation: string;
      reporting_manager_id: string | null;
      work_location_id: string | null;
      shift_name: string;
      employment_type: string;
      work_mode: string;
      joining_date: string;
      lifecycle_status: string;
      gender: string | null;
      date_of_birth: string | null;
      blood_group: string | null;
      current_address: string | null;
      probation_end_date: string | null;
      emergency_contact_json: Record<string, unknown>;
      kyc_summary_json: Record<string, unknown>;
      hrms_employee_id: string | null;
      manager_name: string | null;
      manager_code: string | null;
      location_name: string | null;
      assigned_roles: string[];
    }>(
      `SELECT u.id, u.tenant_id, u.ecosystem_type, u.user_id, u.membership_id, u.employee_code,
              u.full_name, u.official_email, u.phone_e164, u.department, u.designation,
              u.reporting_manager_id, u.work_location_id, u.shift_name, u.employment_type,
              u.work_mode, u.joining_date::text, u.lifecycle_status,
              u.gender, u.date_of_birth::text, u.blood_group, u.current_address,
              u.probation_end_date::text, u.emergency_contact_json, u.kyc_summary_json,
              u.hrms_employee_id,
              mgr.full_name AS manager_name, mgr.employee_code AS manager_code,
              loc.name AS location_name,
              COALESCE(
                (SELECT array_agg(r.slug ORDER BY r.slug)
                 FROM core_iam.membership_roles mr
                 JOIN core_iam.roles r ON r.id = mr.role_id
                 WHERE mr.membership_id = u.membership_id),
                ARRAY[]::text[]
              ) AS assigned_roles
       FROM people.unified_employees u
       LEFT JOIN people.unified_employees mgr ON mgr.id = u.reporting_manager_id
       LEFT JOIN core_tenancy.org_locations loc ON loc.id = u.work_location_id
       WHERE u.id = $1`,
      [unifiedEmployeeId]
    );
    const emp = empRes.rows[0];
    if (!emp) throw new NotFoundError("Employee profile not found.");
    if (!canReadDirectory && emp.user_id !== ctx.userId) {
      throw new ForbiddenError("Missing permission people.directory:read to inspect other employee profiles.");
    }

    const leaveBalances = await ensureLeaveBalancesInTx(tx, ctx.tenantId, emp.id, currentYear);

    const leavesRes = await tx.query(
      `SELECT id, request_kind, start_date::text, end_date::text, days_count::text,
              reason, approval_status, work_item_id, decided_at
       FROM hrms.leave_wfh_requests
       WHERE unified_employee_id = $1
          OR ($2::uuid IS NOT NULL AND employee_id = $2)
       ORDER BY created_at DESC
       LIMIT 25`,
      [emp.id, emp.hrms_employee_id]
    );

    const attRes = await tx.query(
      `SELECT id, work_date::text, work_mode, status, clock_in_at, clock_out_at
       FROM hrms.attendance_logs
       WHERE unified_employee_id = $1
          OR ($2::uuid IS NOT NULL AND employee_id = $2)
       ORDER BY work_date DESC
       LIMIT 30`,
      [emp.id, emp.hrms_employee_id]
    );

    const canSeeSalary = ctx.permissions.has("hrms.payroll:export") || ctx.permissions.has("hrms.pii:read");
    let compensation: any = null;
    if (canSeeSalary) {
      const compRes = await tx.query<{
        effective_from: string;
        pay_frequency: string;
        tax_regime: string;
        breakup_enc: Buffer;
        bank_account_enc: Buffer;
        ifsc_enc: Buffer | null;
        pan_enc: Buffer | null;
        uan_enc: Buffer | null;
        esic_enc: Buffer | null;
        updated_at: string;
      }>(
        `SELECT effective_from::text, pay_frequency, tax_regime, breakup_enc,
                bank_account_enc, ifsc_enc, pan_enc, uan_enc, esic_enc, updated_at
         FROM hrms_restricted.compensation_structures
         WHERE unified_employee_id = $1`,
        [emp.id]
      );
      const row = compRes.rows[0];
      if (row) {
        const acct = decryptSecret(row.bank_account_enc);
        const pan = row.pan_enc ? decryptSecret(row.pan_enc) : null;
        compensation = {
          effectiveFrom: row.effective_from,
          payFrequency: row.pay_frequency,
          taxRegime: row.tax_regime,
          breakup: JSON.parse(decryptSecret(row.breakup_enc)) as SalaryBreakupPayload,
          bankAccountMasked: acct.length > 4 ? `******${acct.slice(-4)}` : "****",
          bankAccountNo: acct,
          ifscCode: row.ifsc_enc ? decryptSecret(row.ifsc_enc) : null,
          panMasked: pan ? `${pan.slice(0, 3)}****${pan.slice(-3)}` : null,
          pan: pan,
          uan: row.uan_enc ? decryptSecret(row.uan_enc) : null,
          esicNo: row.esic_enc ? decryptSecret(row.esic_enc) : null,
          updatedAt: row.updated_at,
        };
      }
    }

    return {
      employee: emp,
      leaveBalances,
      leaveRequests: leavesRes.rows,
      attendanceLogs: attRes.rows,
      salaryVisible: canSeeSalary,
      compensation,
    };
  });
}

export async function listAttendanceLogs(ctx: TenantContext, limit = 50) {
  const canReadDir = ctx.permissions.has("people.directory:read") || ctx.permissions.has("hrms.employee:manage");
  return withTenantTx(ctx, async (tx) => {
    if (canReadDir) {
      const res = await tx.query(
        `SELECT a.id, a.work_date::text, a.work_mode, a.status, a.clock_in_at, a.clock_out_at,
                COALESCE(u.full_name, e.full_name) AS full_name,
                COALESCE(u.employee_code, e.employee_code) AS employee_code
         FROM hrms.attendance_logs a
         LEFT JOIN people.unified_employees u ON u.id = a.unified_employee_id
         LEFT JOIN hrms.employees e ON e.id = a.employee_id
         ORDER BY a.work_date DESC, a.clock_in_at DESC
         LIMIT $1`,
        [limit]
      );
      return res.rows;
    }
    const res = await tx.query(
      `SELECT a.id, a.work_date::text, a.work_mode, a.status, a.clock_in_at, a.clock_out_at,
              COALESCE(u.full_name, e.full_name) AS full_name,
              COALESCE(u.employee_code, e.employee_code) AS employee_code
       FROM hrms.attendance_logs a
       LEFT JOIN people.unified_employees u ON u.id = a.unified_employee_id
       LEFT JOIN hrms.employees e ON e.id = a.employee_id
       WHERE COALESCE(u.user_id, e.user_id) = $1
       ORDER BY a.work_date DESC, a.clock_in_at DESC
       LIMIT $2`,
      [ctx.userId, limit]
    );
    return res.rows;
  });
}
