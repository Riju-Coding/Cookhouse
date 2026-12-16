import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  CreateProductionPlanSchema,
  createProductionPlanWithPpq,
} from "@/src/modules/vendor-erp/operations-billing.service";

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateProductionPlanSchema.parse(await req.json());
  const plan = await createProductionPlanWithPpq(ctx!, input);
  return NextResponse.json({ productionPlan: plan }, { status: 201 });
});
