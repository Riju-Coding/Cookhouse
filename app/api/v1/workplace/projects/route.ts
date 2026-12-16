import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import {
  CreateProjectSchema,
  createProject,
  createProjectTask,
  logTimesheetAndComputeBurn,
  moveTaskKanbanColumn,
} from "@/src/modules/workplace/projects-comms.service";

const ProjectPostSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("CREATE_PROJECT"), payload: CreateProjectSchema }),
  z.object({
    action: z.literal("CREATE_TASK"),
    payload: z.object({
      projectId: z.string().uuid(),
      title: z.string().min(2),
      kanbanColumn: z.enum(["BACKLOG", "TODO", "IN_PROGRESS", "REVIEW", "DONE"]).default("TODO"),
      dependsOnTaskId: z.string().uuid().optional(),
      estimatedHours: z.number().nonnegative().default(0),
    }),
  }),
  z.object({
    action: z.literal("MOVE_TASK_COLUMN"),
    payload: z.object({
      taskId: z.string().uuid(),
      targetColumn: z.enum(["BACKLOG", "TODO", "IN_PROGRESS", "REVIEW", "DONE"]),
    }),
  }),
  z.object({
    action: z.literal("LOG_TIMESHEET"),
    payload: z.object({
      projectId: z.string().uuid(),
      taskId: z.string().uuid().optional(),
      workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      hoursLogged: z.number().positive().max(24),
      billable: z.boolean().default(false),
      notes: z.string().optional(),
    }),
  }),
]);

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const data = await withTenantTx(ctx!, async (tx) => {
    const projs = await tx.query(
      "SELECT id, code, name, budget_inr::text, status, start_date, target_end_date FROM projects.projects ORDER BY created_at DESC"
    );
    const tasks = await tx.query(
      "SELECT id, project_id, title, kanban_column, depends_on_task_id, estimated_hours::text FROM projects.tasks ORDER BY created_at DESC LIMIT 100"
    );
    return { projects: projs.rows, tasks: tasks.rows };
  });
  return NextResponse.json(data);
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const parsed = ProjectPostSchema.parse(await req.json());
  if (parsed.action === "CREATE_PROJECT") {
    return NextResponse.json({ project: await createProject(ctx!, parsed.payload) }, { status: 201 });
  }
  if (parsed.action === "CREATE_TASK") {
    return NextResponse.json({ task: await createProjectTask(ctx!, parsed.payload) }, { status: 201 });
  }
  if (parsed.action === "MOVE_TASK_COLUMN") {
    return NextResponse.json({ moved: await moveTaskKanbanColumn(ctx!, parsed.payload.taskId, parsed.payload.targetColumn) });
  }
  return NextResponse.json({ timesheet: await logTimesheetAndComputeBurn(ctx!, parsed.payload) }, { status: 201 });
});
