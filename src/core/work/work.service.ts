import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { assertSeparationOfDuties, authorize } from "@/src/core/iam/policy";
import { ConflictError, NotFoundError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { queueNotificationInTx } from "@/src/core/notify/notification.service";

export const CreateWorkItemSchema = z.object({
  workType: z.enum([
    "INCIDENT",
    "SERVICE_REQUEST",
    "PROBLEM",
    "CHANGE_REQUEST",
    "MENU_REVISION",
    "VENDOR_ONBOARDING",
    "CAPA",
    "HR_LEAVE_WFH",
    "PROJECT_TASK",
    "PURCHASE_APPROVAL",
  ]),
  title: z.string().min(3).max(200),
  description: z.string().max(5000).optional(),
  priority: z.number().int().min(1).max(4).default(3),
  sensitivity: z.enum(["STANDARD", "CONFIDENTIAL", "HR_RESTRICTED"]).default("STANDARD"),
  locationId: z.string().uuid().optional(),
  counterpartyOrgId: z.string().uuid().optional(),
  assignedUserId: z.string().uuid().optional(),
  approverUserId: z.string().uuid().optional(),
  slaHours: z.number().int().positive().max(720).default(24),
  extensionData: z.record(z.unknown()).default({}),
});

export async function createWorkItem(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateWorkItemSchema>
) {
  authorize(ctx, "work.item:create", {
    tenantId: ctx.tenantId,
    locationId: rawInput.locationId,
    sensitivity: rawInput.sensitivity,
  });
  const input = CreateWorkItemSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    const prefix = input.workType.slice(0, 3);
    const ticketNumber = `${prefix}-${Date.now().toString().slice(-6)}-${id.slice(0, 4).toUpperCase()}`;
    const initialStatus = input.approverUserId ? "AWAITING_APPROVAL" : "NEW";

    await tx.query(
      `INSERT INTO core_work.work_items (
         id, tenant_id, counterparty_org_id, work_type, ticket_number, title, description,
         status, priority, sensitivity, location_id, requester_user_id, assigned_user_id, extension_data
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
      [
        id,
        ctx.tenantId,
        input.counterpartyOrgId ?? null,
        input.workType,
        ticketNumber,
        input.title,
        input.description ?? null,
        initialStatus,
        input.priority,
        input.sensitivity,
        input.locationId ?? null,
        ctx.userId,
        input.assignedUserId ?? null,
        JSON.stringify(input.extensionData),
      ]
    );

    // Attach default SLA Clock
    const slaDue = new Date(Date.now() + input.slaHours * 3600 * 1000).toISOString();
    await tx.query(
      `INSERT INTO core_work.work_item_slas (
         id, tenant_id, work_item_id, sla_name, target_metric, stage, due_at
       ) VALUES ($1, $2, $3, $4, 'RESOLUTION', 'IN_PROGRESS', $5::timestamptz)`,
      [uuidv7(), ctx.tenantId, id, `${input.workType}_P${input.priority}_SLA`, slaDue]
    );

    if (input.approverUserId) {
      await tx.query(
        `INSERT INTO core_work.approval_steps (
           id, tenant_id, work_item_id, step_order, requester_user_id, approver_user_id, decision
         ) VALUES ($1, $2, $3, 1, $4, $5, 'PENDING')`,
        [uuidv7(), ctx.tenantId, id, ctx.userId, input.approverUserId]
      );

      await queueNotificationInTx(tx, {
        tenantId: ctx.tenantId,
        recipientUserId: input.approverUserId,
        channel: "IN_APP",
        title: `Approval Required: ${ticketNumber}`,
        body: input.title,
        referenceType: "work_item",
        referenceId: id,
      });
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "work_item.created",
      resourceType: "work_item",
      resourceId: id,
      diff: { ticketNumber, workType: input.workType, priority: input.priority },
    });

    return { id, ticketNumber, status: initialStatus, slaDueAt: slaDue };
  });
}

export async function addWorkComment(
  ctx: TenantContext,
  workItemId: string,
  input: { body: string; visibility: "PUBLIC" | "INTERNAL_ONLY" }
) {
  if (input.visibility === "INTERNAL_ONLY") {
    authorize(ctx, "work.item:internal_note", { tenantId: ctx.tenantId });
  } else {
    authorize(ctx, "work.item:read", { tenantId: ctx.tenantId });
  }

  return withTenantTx(ctx, async (tx) => {
    const item = await tx.query("SELECT id FROM core_work.work_items WHERE id = $1", [workItemId]);
    if (item.rowCount === 0) throw new NotFoundError("Work item not found.");

    const id = uuidv7();
    await tx.query(
      `INSERT INTO core_work.work_comments (id, tenant_id, work_item_id, author_user_id, visibility, body)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, ctx.tenantId, workItemId, ctx.userId, input.visibility, input.body]
    );
    return { id, workItemId, visibility: input.visibility };
  });
}

export async function decideApprovalStep(
  ctx: TenantContext,
  workItemId: string,
  decision: "APPROVED" | "REJECTED",
  notes?: string
) {
  authorize(ctx, "work.item:approve", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const stepRes = await tx.query<{
      id: string;
      requester_user_id: string;
      decision: string;
    }>(
      `SELECT id, requester_user_id, decision
       FROM core_work.approval_steps
       WHERE work_item_id = $1 AND decision = 'PENDING'
       ORDER BY step_order ASC LIMIT 1`,
      [workItemId]
    );
    const step = stepRes.rows[0];
    if (!step) throw new NotFoundError("No pending approval step found.");

    // Separation of Duties guard (also reinforced by DB CHECK constraint `chk_sod_no_self_approve`)
    assertSeparationOfDuties(ctx, step.requester_user_id);

    if (step.decision !== "PENDING") {
      throw new ConflictError("Approval step already finalized.");
    }

    await tx.query(
      `UPDATE core_work.approval_steps
       SET decision = $2, decision_notes = $3, decided_by_user_id = $4, decided_at = now()
       WHERE id = $1`,
      [step.id, decision, notes ?? null, ctx.userId]
    );

    const nextWorkStatus = decision === "APPROVED" ? "APPROVED" : "REJECTED";
    await tx.query(
      "UPDATE core_work.work_items SET status = $2, updated_at = now() WHERE id = $1",
      [workItemId, nextWorkStatus]
    );

    await queueNotificationInTx(tx, {
      tenantId: ctx.tenantId,
      recipientUserId: step.requester_user_id,
      channel: "IN_APP",
      title: `Work Item ${decision}`,
      body: `Your request was ${decision.toLowerCase()}.`,
      referenceType: "work_item",
      referenceId: workItemId,
    });

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: `approval.${decision.toLowerCase()}`,
      resourceType: "work_item",
      resourceId: workItemId,
      diff: { decision, notes },
    });

    return { workItemId, stepId: step.id, status: nextWorkStatus };
  });
}

export async function listWorkItems(ctx: TenantContext, limit = 50) {
  authorize(ctx, "work.item:read", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const allowRestricted = ctx.permissions.has("hrms.pii:read");
    const res = await tx.query(
      `SELECT id, tenant_id, counterparty_org_id, work_type, ticket_number, title, status,
              priority, sensitivity, location_id, requester_user_id, assigned_user_id, created_at
       FROM core_work.work_items
       WHERE ($1::boolean = true OR sensitivity <> 'HR_RESTRICTED')
       ORDER BY created_at DESC
       LIMIT $2`,
      [allowRestricted, Math.min(limit, 100)]
    );
    return res.rows;
  });
}
