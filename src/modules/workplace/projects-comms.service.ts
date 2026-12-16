import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ConflictError, NotFoundError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { queueNotificationInTx } from "@/src/core/notify/notification.service";

export const CreateProjectSchema = z.object({
  code: z.string().min(2).max(32),
  name: z.string().min(2).max(160),
  budgetInr: z.number().nonnegative().default(0),
  hourlyCostInr: z.number().nonnegative().default(1500),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  targetEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export async function createProject(ctx: TenantContext, rawInput: z.input<typeof CreateProjectSchema>) {
  authorize(ctx, "projects.work:manage", { tenantId: ctx.tenantId });
  const input = CreateProjectSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO projects.projects (
         id, tenant_id, code, name, owner_user_id, budget_inr, hourly_cost_inr, start_date, target_end_date
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9::date)`,
      [
        id,
        ctx.tenantId,
        input.code,
        input.name,
        ctx.userId,
        input.budgetInr,
        input.hourlyCostInr,
        input.startDate ?? null,
        input.targetEndDate ?? null,
      ]
    );
    return { id, ...input, status: "ACTIVE" as const };
  });
}

export async function createProjectTask(
  ctx: TenantContext,
  input: {
    projectId: string;
    title: string;
    kanbanColumn?: "BACKLOG" | "TODO" | "IN_PROGRESS" | "REVIEW" | "DONE";
    dependsOnTaskId?: string;
    assigneeUserId?: string;
    estimatedHours?: number;
    dueDate?: string;
  }
) {
  authorize(ctx, "projects.work:manage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO projects.tasks (
         id, tenant_id, project_id, title, kanban_column, depends_on_task_id, assignee_user_id, estimated_hours, due_date
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date)`,
      [
        id,
        ctx.tenantId,
        input.projectId,
        input.title,
        input.kanbanColumn ?? "TODO",
        input.dependsOnTaskId ?? null,
        input.assigneeUserId ?? null,
        input.estimatedHours ?? 0,
        input.dueDate ?? null,
      ]
    );
    return { id, ...input };
  });
}

export async function moveTaskKanbanColumn(
  ctx: TenantContext,
  taskId: string,
  targetColumn: "BACKLOG" | "TODO" | "IN_PROGRESS" | "REVIEW" | "DONE"
) {
  authorize(ctx, "projects.work:manage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const taskRes = await tx.query<{ id: string; depends_on_task_id: string | null }>(
      "SELECT id, depends_on_task_id FROM projects.tasks WHERE id = $1",
      [taskId]
    );
    const t = taskRes.rows[0];
    if (!t) throw new NotFoundError("Project task not found.");

    if ((targetColumn === "IN_PROGRESS" || targetColumn === "DONE") && t.depends_on_task_id) {
      const dep = await tx.query<{ kanban_column: string }>(
        "SELECT kanban_column FROM projects.tasks WHERE id = $1",
        [t.depends_on_task_id]
      );
      if (dep.rows[0] && dep.rows[0].kanban_column !== "DONE") {
        throw new ConflictError("Cannot start/complete task before blocking dependency finishes.");
      }
    }

    await tx.query("UPDATE projects.tasks SET kanban_column = $2 WHERE id = $1", [taskId, targetColumn]);
    return { taskId, kanbanColumn: targetColumn };
  });
}

export async function logTimesheetAndComputeBurn(
  ctx: TenantContext,
  input: { projectId: string; taskId?: string; workDate: string; hoursLogged: number; billable?: boolean; notes?: string }
) {
  authorize(ctx, "projects.work:manage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO projects.timesheets (
         id, tenant_id, project_id, task_id, employee_user_id, work_date, hours_logged, billable, notes
       ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9)`,
      [id, ctx.tenantId, input.projectId, input.taskId ?? null, ctx.userId, input.workDate, input.hoursLogged, input.billable ?? false, input.notes ?? null]
    );

    const summary = await tx.query<{
      budget_inr: string;
      hourly_cost_inr: string;
      total_hours: string;
    }>(
      `SELECT
         p.budget_inr::text,
         p.hourly_cost_inr::text,
         COALESCE(SUM(t.hours_logged), 0)::text AS total_hours
       FROM projects.projects p
       LEFT JOIN projects.timesheets t ON t.project_id = p.id
       WHERE p.id = $1
       GROUP BY p.id`,
      [input.projectId]
    );
    const s = summary.rows[0];
    const totalHours = Number(s.total_hours);
    const burnInr = Number((totalHours * Number(s.hourly_cost_inr)).toFixed(2));
    return { timesheetId: id, totalProjectHours: totalHours, budgetBurnInr: burnInr, budgetInr: Number(s.budget_inr) };
  });
}

export async function createChannelAndPost(
  ctx: TenantContext,
  input: {
    channelKind: "DM" | "DEPARTMENT" | "PROJECT" | "WORK_ITEM";
    name: string;
    referenceId?: string;
    initialBody: string;
    mentions?: string[];
  }
) {
  authorize(ctx, "comms.channel:post", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const channelId = uuidv7();
    await tx.query(
      `INSERT INTO comms.channels (id, tenant_id, channel_kind, name, reference_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [channelId, ctx.tenantId, input.channelKind, input.name, input.referenceId ?? null, ctx.userId]
    );
    const msgId = uuidv7();
    const mentions = input.mentions ?? [];
    await tx.query(
      `INSERT INTO comms.channel_messages (id, tenant_id, channel_id, sender_user_id, body, mentions)
       VALUES ($1, $2, $3, $4, $5, $6::uuid[])`,
      [msgId, ctx.tenantId, channelId, ctx.userId, input.initialBody, mentions]
    );

    for (const userId of mentions) {
      await queueNotificationInTx(tx, {
        tenantId: ctx.tenantId,
        recipientUserId: userId,
        channel: "IN_APP",
        title: `Mentioned in #${input.name}`,
        body: input.initialBody,
        referenceType: "channel_message",
        referenceId: msgId,
      });
    }
    return { channelId, messageId: msgId };
  });
}

function toIcsUtc(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function escapeIcsText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

export function buildMeetingIcsInvite(params: {
  meetingId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  description?: string | null;
  attendeesEmails?: string[];
}): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//INhouseFM Enterprise OS//INhouseFM Meeting Scheduler//EN",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    `UID:${params.meetingId}@inhousefm.local`,
    `DTSTAMP:${toIcsUtc(new Date().toISOString())}`,
    `DTSTART:${toIcsUtc(params.startsAt)}`,
    `DTEND:${toIcsUtc(params.endsAt)}`,
    `SUMMARY:${escapeIcsText(params.title)}`,
  ];
  if (params.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(params.description)}`);
  }
  for (const email of params.attendeesEmails ?? []) {
    const clean = email.trim();
    if (clean) lines.push(`ATTENDEE;RSVP=TRUE:mailto:${clean}`);
  }
  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.join("\r\n");
}

export function buildOutlookCalendarLink(params: {
  title: string;
  startsAt: string;
  endsAt: string;
  body?: string | null;
}): string {
  const q = new URLSearchParams({
    path: "/calendar/action/compose",
    rru: "addevent",
    subject: params.title,
    startdt: new Date(params.startsAt).toISOString(),
    enddt: new Date(params.endsAt).toISOString(),
    body: params.body ?? "",
  });
  return `https://outlook.office.com/calendar/0/deeplink/compose?${q.toString()}`;
}

export function buildGoogleCalendarLink(params: {
  title: string;
  startsAt: string;
  endsAt: string;
  details?: string | null;
}): string {
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: params.title,
    dates: `${toIcsUtc(params.startsAt)}/${toIcsUtc(params.endsAt)}`,
    details: params.details ?? "",
  });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

export async function listCalendarMeetings(ctx: TenantContext) {
  authorize(ctx, "work.item:read", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{
      id: string;
      title: string;
      provider: "INHOUSE" | "GOOGLE_WORKSPACE" | "MICROSOFT_365";
      starts_at: string;
      ends_at: string;
      meeting_notes: string | null;
      linked_work_item_id: string | null;
      attendees_emails: string[];
      ticket_number: string | null;
      ticket_title: string | null;
    }>(
      `SELECT m.id, m.title, m.provider::text, m.starts_at, m.ends_at, m.meeting_notes,
              m.linked_work_item_id, m.attendees_emails,
              w.ticket_number, w.title AS ticket_title
       FROM comms.calendar_meetings m
       LEFT JOIN core_work.work_items w ON w.id = m.linked_work_item_id
       ORDER BY m.starts_at DESC
       LIMIT 50`
    );
    return res.rows.map((m) => {
      const details = [
        m.ticket_number ? `INhouseFM Ticket: ${m.ticket_number} — ${m.ticket_title ?? ""}` : null,
        m.meeting_notes,
      ]
        .filter(Boolean)
        .join("\n\n");
      return {
        ...m,
        icsContent: buildMeetingIcsInvite({
          meetingId: m.id,
          title: m.title,
          startsAt: m.starts_at,
          endsAt: m.ends_at,
          description: details || null,
          attendeesEmails: m.attendees_emails,
        }),
        outlookComposeUrl: buildOutlookCalendarLink({
          title: m.title,
          startsAt: m.starts_at,
          endsAt: m.ends_at,
          body: details || null,
        }),
        googleCalendarUrl: buildGoogleCalendarLink({
          title: m.title,
          startsAt: m.starts_at,
          endsAt: m.ends_at,
          details: details || null,
        }),
      };
    });
  });
}

export async function scheduleMeetingWithActionItems(
  ctx: TenantContext,
  input: {
    title: string;
    provider?: "INHOUSE" | "GOOGLE_WORKSPACE" | "MICROSOFT_365";
    startsAt: string;
    endsAt: string;
    meetingNotes?: string;
    projectId?: string;
    linkedWorkItemId?: string;
    attendeesEmails?: string[];
    actionItems?: Array<{ title: string; assigneeUserId?: string }>;
  }
) {
  authorize(ctx, "comms.channel:post", { tenantId: ctx.tenantId });
  const cleanEmails = (input.attendeesEmails ?? []).map((e) => e.trim()).filter(Boolean);
  return withTenantTx(ctx, async (tx) => {
    const meetingId = uuidv7();
    await tx.query(
      `INSERT INTO comms.calendar_meetings (
         id, tenant_id, title, organizer_user_id, provider, starts_at, ends_at,
         meeting_notes, linked_work_item_id, attendees_emails
       ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9, $10::text[])`,
      [
        meetingId,
        ctx.tenantId,
        input.title,
        ctx.userId,
        input.provider ?? "INHOUSE",
        input.startsAt,
        input.endsAt,
        input.meetingNotes ?? null,
        input.linkedWorkItemId ?? null,
        cleanEmails,
      ]
    );

    if (input.linkedWorkItemId) {
      await tx.query(
        `INSERT INTO core_work.work_comments (id, tenant_id, work_item_id, author_user_id, visibility, body)
         VALUES ($1, $2, $3, $4, 'INTERNAL_ONLY', $5)`,
        [
          uuidv7(),
          ctx.tenantId,
          input.linkedWorkItemId,
          ctx.userId,
          `Scheduled ${input.provider ?? "INHOUSE"} meeting "${input.title}" (${input.startsAt}) for ${cleanEmails.join(", ") || "internal engineering team"}.`,
        ]
      );
    }

    const createdTasks: string[] = [];
    if (input.projectId && input.actionItems?.length) {
      for (const ai of input.actionItems) {
        const taskId = uuidv7();
        await tx.query(
          `INSERT INTO projects.tasks (id, tenant_id, project_id, title, kanban_column, assignee_user_id)
           VALUES ($1, $2, $3, $4, 'TODO', $5)`,
          [taskId, ctx.tenantId, input.projectId, ai.title, ai.assigneeUserId ?? null]
        );
        createdTasks.push(taskId);
      }
    }

    return {
      meetingId,
      createdActionTaskIds: createdTasks,
      icsContent: buildMeetingIcsInvite({
        meetingId,
        title: input.title,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        description: input.meetingNotes ?? null,
        attendeesEmails: cleanEmails,
      }),
      outlookComposeUrl: buildOutlookCalendarLink({
        title: input.title,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        body: input.meetingNotes ?? null,
      }),
      googleCalendarUrl: buildGoogleCalendarLink({
        title: input.title,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        details: input.meetingNotes ?? null,
      }),
    };
  });
}
