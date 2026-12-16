import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import { CreateItsmTicketSchema, createItsmTicket } from "@/src/modules/workplace/itsm.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const tickets = await withTenantTx(ctx!, async (tx) => {
    const res = await tx.query(
      `SELECT w.id, w.ticket_number, w.work_type, w.title, w.status, w.priority,
              d.desk_domain, d.category, d.problem_rca_summary,
              s.stage AS sla_stage, s.due_at
       FROM core_work.work_items w
       JOIN itsm.ticket_details d ON d.work_item_id = w.id
       LEFT JOIN core_work.work_item_slas s ON s.work_item_id = w.id
       ORDER BY w.priority ASC, w.created_at DESC LIMIT 50`
    );
    return res.rows;
  });
  return NextResponse.json({ tickets });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateItsmTicketSchema.parse(await req.json());
  const ticket = await createItsmTicket(ctx!, input);
  return NextResponse.json({ ticket }, { status: 201 });
});
