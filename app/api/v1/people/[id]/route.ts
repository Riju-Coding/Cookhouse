import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  AllocateLeaveQuotaSchema,
  UpdateEmployeePersonalProfileSchema,
  UpsertSalaryStructureSchema,
  allocateEmployeeLeaveQuota,
  getEmployee360Profile,
  updateEmployeePersonalProfile,
  upsertEmployeeSalaryStructure,
} from "@/src/modules/workplace/hrms.service";

const ProfileActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("UPSERT_SALARY_STRUCTURE"),
    payload: UpsertSalaryStructureSchema.omit({ unifiedEmployeeId: true }),
  }),
  z.object({
    action: z.literal("ALLOCATE_LEAVE_QUOTA"),
    payload: AllocateLeaveQuotaSchema.omit({ unifiedEmployeeId: true }),
  }),
]);

export const GET = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ ctx, params }) => {
  const profile = await getEmployee360Profile(ctx!, params.id);
  return NextResponse.json(profile);
});

export const PATCH = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ req, ctx, params }) => {
  const input = UpdateEmployeePersonalProfileSchema.parse(await req.json());
  const updated = await updateEmployeePersonalProfile(ctx!, params.id, input);
  return NextResponse.json(updated);
});

export const POST = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ req, ctx, params }) => {
  const parsed = ProfileActionSchema.parse(await req.json());
  if (parsed.action === "UPSERT_SALARY_STRUCTURE") {
    const saved = await upsertEmployeeSalaryStructure(ctx!, {
      ...parsed.payload,
      unifiedEmployeeId: params.id,
    });
    return NextResponse.json(saved, { status: 201 });
  }
  const balances = await allocateEmployeeLeaveQuota(ctx!, {
    ...parsed.payload,
    unifiedEmployeeId: params.id,
  });
  return NextResponse.json({ leaveBalances: balances });
});
