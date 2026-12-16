import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  UpsertCompSchema,
  UpsertSalaryStructureSchema,
  exportConfidentialPayrollSummary,
  listCompensationStructuresSummary,
  upsertConfidentialCompensation,
  upsertEmployeeSalaryStructure,
} from "@/src/modules/workplace/hrms.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const [payroll, structures] = await Promise.all([
    exportConfidentialPayrollSummary(ctx!),
    listCompensationStructuresSummary(ctx!),
  ]);
  return NextResponse.json({ payroll, structures });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const raw = await req.json();
  if (raw && typeof raw === "object" && "unifiedEmployeeId" in raw) {
    const input = UpsertSalaryStructureSchema.parse(raw);
    const saved = await upsertEmployeeSalaryStructure(ctx!, input);
    return NextResponse.json(saved, { status: 201 });
  }
  const input = UpsertCompSchema.parse(raw);
  const saved = await upsertConfidentialCompensation(ctx!, input);
  return NextResponse.json(saved, { status: 201 });
});
