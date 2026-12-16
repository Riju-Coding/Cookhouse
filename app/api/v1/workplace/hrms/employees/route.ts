import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  UpsertInternalEmployeeSchema,
  listInternalEmployeesAndOrgTree,
  upsertInternalEmployee,
} from "@/src/modules/workplace/hrms.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const employees = await listInternalEmployeesAndOrgTree(ctx!);
  return NextResponse.json({ employees });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = UpsertInternalEmployeeSchema.parse(await req.json());
  const employee = await upsertInternalEmployee(ctx!, input);
  return NextResponse.json({ employee }, { status: 201 });
});
