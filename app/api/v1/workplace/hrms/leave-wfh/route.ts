import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import { SubmitLeaveWfhSchema, submitLeaveOrWfhRequest } from "@/src/modules/workplace/hrms.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const requests = await withTenantTx(ctx!, async (tx) => {
    const res = await tx.query(
      `SELECT l.id,
              COALESCE(e.full_name, u.full_name) AS full_name,
              COALESCE(e.department, u.department) AS department,
              COALESCE(e.employee_code, u.employee_code) AS employee_code,
              l.request_kind, l.start_date::text, l.end_date::text, l.days_count::text,
              l.reason, l.approval_status, l.work_item_id
       FROM hrms.leave_wfh_requests l
       LEFT JOIN hrms.employees e ON e.id = l.employee_id
       LEFT JOIN people.unified_employees u ON u.id = l.unified_employee_id
       ORDER BY l.created_at DESC LIMIT 50`
    );
    return res.rows;
  });
  return NextResponse.json({ requests });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = SubmitLeaveWfhSchema.parse(await req.json());
  const created = await submitLeaveOrWfhRequest(ctx!, input);
  return NextResponse.json({ leaveWfh: created }, { status: 201 });
});
