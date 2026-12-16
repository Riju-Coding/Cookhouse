import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import { authorize } from "@/src/core/iam/policy";
import {
  UpsertClientEmployeeSchema,
  upsertClientEmployee,
} from "@/src/modules/client-meal/dining-qr.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  authorize(ctx!, "client.employee:manage", { tenantId: ctx!.tenantId });
  const employees = await withTenantTx(ctx!, async (tx) => {
    const res = await tx.query(
      `SELECT id, employee_code, corporate_email, full_name, department, cost_center,
              home_building_id, dietary_preference, lifecycle_status, created_at
       FROM client_meal.client_employees
       ORDER BY full_name`
    );
    return res.rows;
  });
  return NextResponse.json({ employees });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = UpsertClientEmployeeSchema.parse(await req.json());
  const employee = await upsertClientEmployee(ctx!, input);
  return NextResponse.json({ employee }, { status: 201 });
});
