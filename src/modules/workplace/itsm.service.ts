import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ConflictError, NotFoundError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";

export function computeItilPriority(impact: 1 | 2 | 3, urgency: 1 | 2 | 3 | 4): 1 | 2 | 3 | 4 {
  if (impact === 1 && urgency === 1) return 1;
  if ((impact === 1 && urgency === 2) || (impact === 2 && urgency === 1)) return 2;
  if (impact === 3 && urgency >= 3) return 4;
  return 3;
}

export async function createAssignmentGroup(
  ctx: TenantContext,
  input: { name: string; deskDomain: "IT" | "HR" | "OPS" | "FACILITIES" | "FINANCE"; leadUserId?: string }
) {
  authorize(ctx, "itsm.ticket:triage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO itsm.assignment_groups (id, tenant_id, name, desk_domain, lead_user_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, ctx.tenantId, input.name, input.deskDomain, input.leadUserId ?? null]
    );
    return { id, ...input };
  });
}

export const CreateItsmTicketSchema = z.object({
  workType: z.enum(["INCIDENT", "SERVICE_REQUEST", "PROBLEM", "CHANGE_REQUEST"]).default("INCIDENT"),
  deskDomain: z.enum(["IT", "HR", "OPS", "FACILITIES", "FINANCE"]),
  category: z.string().min(2).max(80),
  title: z.string().min(3).max(200),
  description: z.string().max(5000).optional(),
  impact: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  urgency: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).default(2),
  changeRisk: z.enum(["LOW", "MEDIUM", "HIGH"]).optional(),
});

/**
 * ITS-01 / ITS-03: Creates an INhouseFM Enterprise Ticket extending `core_work.work_items`,
 * auto-computes Priority (Impact x Urgency), auto-routes to matching `desk_domain` group,
 * and starts the SLA clock.
 */
export async function createItsmTicket(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateItsmTicketSchema>
) {
  authorize(ctx, "work.item:create", { tenantId: ctx.tenantId });
  const input = CreateItsmTicketSchema.parse(rawInput);
  const priority = computeItilPriority(input.impact, input.urgency);
  const slaHours = priority === 1 ? 4 : priority === 2 ? 8 : priority === 3 ? 24 : 48;

  return withTenantTx(ctx, async (tx) => {
    const groupRes = await tx.query<{ id: string }>(
      "SELECT id FROM itsm.assignment_groups WHERE desk_domain = $1 LIMIT 1",
      [input.deskDomain]
    );
    const groupId = groupRes.rows[0]?.id ?? null;

    const workItemId = uuidv7();
    const prefix = input.workType === "PROBLEM" ? "PRB" : input.workType === "CHANGE_REQUEST" ? "CHG" : input.workType === "SERVICE_REQUEST" ? "REQ" : "INC";
    const ticketNumber = `${prefix}-${Date.now().toString().slice(-6)}-${workItemId.slice(0, 4).toUpperCase()}`;

    await tx.query(
      `INSERT INTO core_work.work_items (
         id, tenant_id, work_type, ticket_number, title, description,
         status, priority, assigned_group_id, requester_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, 'NEW', $7, $8, $9)`,
      [
        workItemId,
        ctx.tenantId,
        input.workType,
        ticketNumber,
        input.title,
        input.description ?? null,
        priority,
        groupId,
        ctx.userId,
      ]
    );

    await tx.query(
      `INSERT INTO itsm.ticket_details (
         work_item_id, tenant_id, desk_domain, category, impact, urgency, assignment_group_id, change_risk
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        workItemId,
        ctx.tenantId,
        input.deskDomain,
        input.category,
        input.impact,
        input.urgency,
        groupId,
        input.changeRisk ?? null,
      ]
    );

    const dueAt = new Date(Date.now() + slaHours * 3600 * 1000).toISOString();
    await tx.query(
      `INSERT INTO core_work.work_item_slas (
         id, tenant_id, work_item_id, sla_name, target_metric, stage, due_at
       ) VALUES ($1, $2, $3, $4, 'RESOLUTION', 'IN_PROGRESS', $5::timestamptz)`,
      [uuidv7(), ctx.tenantId, workItemId, `${input.deskDomain}_P${priority}_RES`, dueAt]
    );

    return { workItemId, ticketNumber, priority, assignmentGroupId: groupId, slaHours, slaDueAt: dueAt };
  });
}

/**
 * ITS-03 SLA State Machine (`Start / Pause / Resume / Complete`):
 * Pauses SLA while awaiting requester/vendor and extends `due_at` cleanly upon resume.
 */
export async function transitionTicketSla(
  ctx: TenantContext,
  workItemId: string,
  action: "PAUSE" | "RESUME" | "COMPLETE",
  resolutionNotes?: string
) {
  authorize(ctx, "itsm.ticket:triage", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const slaRes = await tx.query<{
      id: string;
      stage: string;
      paused_at: string | null;
      accumulated_pause_s: number;
      due_at: string;
    }>(
      "SELECT id, stage, paused_at, accumulated_pause_s, due_at FROM core_work.work_item_slas WHERE work_item_id = $1 FOR UPDATE",
      [workItemId]
    );
    const sla = slaRes.rows[0];
    if (!sla) throw new NotFoundError("Ticket SLA record not found.");

    if (action === "PAUSE") {
      if (sla.stage !== "IN_PROGRESS") throw new ConflictError("SLA is not IN_PROGRESS.");
      await tx.query(
        "UPDATE core_work.work_item_slas SET stage = 'PAUSED', paused_at = now() WHERE id = $1",
        [sla.id]
      );
      await tx.query("UPDATE core_work.work_items SET status = 'ON_HOLD' WHERE id = $1", [workItemId]);
      return { workItemId, slaStage: "PAUSED" as const };
    }

    if (action === "RESUME") {
      if (sla.stage !== "PAUSED" || !sla.paused_at) throw new ConflictError("SLA is not PAUSED.");
      const pauseDeltaSec = Math.max(1, Math.round((Date.now() - new Date(sla.paused_at).getTime()) / 1000));
      const newDue = new Date(new Date(sla.due_at).getTime() + pauseDeltaSec * 1000).toISOString();
      await tx.query(
        `UPDATE core_work.work_item_slas
         SET stage = 'IN_PROGRESS',
             paused_at = NULL,
             accumulated_pause_s = accumulated_pause_s + $2,
             due_at = $3::timestamptz
         WHERE id = $1`,
        [sla.id, pauseDeltaSec, newDue]
      );
      await tx.query("UPDATE core_work.work_items SET status = 'IN_PROGRESS' WHERE id = $1", [workItemId]);
      return { workItemId, slaStage: "IN_PROGRESS" as const, extendedDueAt: newDue };
    }

    await tx.query(
      "UPDATE core_work.work_item_slas SET stage = 'COMPLETED', completed_at = now() WHERE id = $1",
      [sla.id]
    );
    await tx.query(
      "UPDATE core_work.work_items SET status = 'RESOLVED', resolved_at = now() WHERE id = $1",
      [workItemId]
    );
    if (resolutionNotes) {
      await tx.query(
        "UPDATE itsm.ticket_details SET resolution_notes = $2 WHERE work_item_id = $1",
        [workItemId, resolutionNotes]
      );
    }
    return { workItemId, slaStage: "COMPLETED" as const };
  });
}

export async function linkIncidentToProblemRca(
  ctx: TenantContext,
  incidentWorkId: string,
  problemWorkId: string,
  rcaSummary: string
) {
  authorize(ctx, "itsm.ticket:triage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    await tx.query(
      "UPDATE itsm.ticket_details SET problem_rca_summary = $2 WHERE work_item_id = $1",
      [problemWorkId, rcaSummary]
    );
    await tx.query(
      "UPDATE itsm.ticket_details SET linked_problem_id = $2 WHERE work_item_id = $1",
      [incidentWorkId, problemWorkId]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "itsm.problem_rca_linked",
      resourceType: "work_item",
      resourceId: incidentWorkId,
      diff: { problemWorkId, rcaSummary },
    });
    return { incidentWorkId, problemWorkId, rcaSummary };
  });
}

export async function publishKbArticle(
  ctx: TenantContext,
  input: {
    title: string;
    slug: string;
    deskDomain: "IT" | "HR" | "OPS" | "FACILITIES" | "FINANCE";
    audience?: "INTERNAL" | "EXTERNAL_AND_INTERNAL";
    bodyMarkdown: string;
  }
) {
  authorize(ctx, "itsm.kb:publish", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO itsm.kb_articles (
         id, tenant_id, title, slug, desk_domain, audience, body_markdown, status, author_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'PUBLISHED', $8)`,
      [
        id,
        ctx.tenantId,
        input.title,
        input.slug,
        input.deskDomain,
        input.audience ?? "INTERNAL",
        input.bodyMarkdown,
        ctx.userId,
      ]
    );
    return { id, status: "PUBLISHED" as const, ...input };
  });
}

export async function searchKbArticles(ctx: TenantContext, queryText = "") {
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      `SELECT id, title, slug, desk_domain, audience, body_markdown, created_at
       FROM itsm.kb_articles
       WHERE status = 'PUBLISHED'
         AND ($1 = '' OR title ILIKE '%' || $1 || '%' OR body_markdown ILIKE '%' || $1 || '%')
       ORDER BY created_at DESC LIMIT 25`,
      [queryText.trim()]
    );
    return res.rows;
  });
}

export async function listTicketComments(ctx: TenantContext, workItemId: string) {
  authorize(ctx, "work.item:read", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{
      id: string;
      work_item_id: string;
      author_user_id: string;
      author_name: string | null;
      visibility: string;
      body: string;
      created_at: string;
    }>(
      `SELECT c.id, c.work_item_id, c.author_user_id, u.full_name AS author_name,
              c.visibility, c.body, c.created_at
       FROM core_work.work_comments c
       LEFT JOIN core_iam.users u ON u.id = c.author_user_id
       WHERE c.work_item_id = $1
       ORDER BY c.created_at ASC`,
      [workItemId]
    );
    return res.rows;
  });
}

export async function addTicketReviewComment(
  ctx: TenantContext,
  workItemId: string,
  input: {
    body: string;
    visibility?: "PUBLIC" | "INTERNAL_ONLY";
    nextStatus?: "IN_PROGRESS" | "AWAITING_APPROVAL" | "APPROVED" | "RESOLVED";
  }
) {
  authorize(ctx, "work.item:read", { tenantId: ctx.tenantId });
  const vis = input.visibility ?? "PUBLIC";
  if (vis === "INTERNAL_ONLY") {
    authorize(ctx, "work.item:internal_note", { tenantId: ctx.tenantId });
  }
  if (input.nextStatus === "APPROVED") {
    authorize(ctx, "work.item:approve", { tenantId: ctx.tenantId });
  } else if (input.nextStatus === "RESOLVED" || input.nextStatus === "IN_PROGRESS") {
    authorize(ctx, "itsm.ticket:triage", { tenantId: ctx.tenantId });
  }

  return withTenantTx(ctx, async (tx) => {
    const itemRes = await tx.query<{ id: string; requester_user_id: string; ticket_number: string }>(
      "SELECT id, requester_user_id, ticket_number FROM core_work.work_items WHERE id = $1",
      [workItemId]
    );
    const item = itemRes.rows[0];
    if (!item) throw new NotFoundError("Ticket / work item not found.");

    const commentId = uuidv7();
    await tx.query(
      `INSERT INTO core_work.work_comments (id, tenant_id, work_item_id, author_user_id, visibility, body)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [commentId, ctx.tenantId, workItemId, ctx.userId, vis, input.body.trim()]
    );

    if (input.nextStatus) {
      await tx.query(
        `UPDATE core_work.work_items
         SET status = $2,
             resolved_at = CASE WHEN $2 = 'RESOLVED' THEN now() ELSE resolved_at END
         WHERE id = $1`,
        [workItemId, input.nextStatus]
      );
      if (input.nextStatus === "RESOLVED") {
        await tx.query(
          "UPDATE core_work.work_item_slas SET stage = 'COMPLETED', completed_at = now() WHERE work_item_id = $1 AND stage <> 'COMPLETED'",
          [workItemId]
        );
      }
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "itsm.ticket_reviewed_commented",
      resourceType: "work_item",
      resourceId: workItemId,
      diff: { visibility: vis, nextStatus: input.nextStatus ?? null },
    });

    return { commentId, workItemId, nextStatus: input.nextStatus ?? null };
  });
}
