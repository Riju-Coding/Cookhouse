import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { issueStockFefo } from "@/src/modules/vendor-erp/supply.service";

const IssueSchema = z.object({
  locationId: z.string().uuid(),
  ingredientId: z.string().uuid(),
  requiredQtyBase: z.number().positive(),
  referenceId: z.string().uuid(),
  referenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = IssueSchema.parse(await req.json());
  const issued = await issueStockFefo(ctx!, input);
  return NextResponse.json(issued);
});
