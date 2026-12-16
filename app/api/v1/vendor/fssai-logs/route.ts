import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { recordFssaiCcpLog, logWastage } from "@/src/modules/vendor-erp/operations-billing.service";

const FssaiSchema = z.object({
  locationId: z.string().uuid(),
  checkKind: z.enum([
    "CHILLER_TEMP",
    "FREEZER_TEMP",
    "COOK_CORE_TEMP",
    "HOLDING_TEMP",
    "OIL_TPC",
    "HYGIENE_AUDIT",
    "SAMPLE_RETENTION",
  ]),
  measuredValue: z.number().optional(),
  unit: z.string().optional(),
  passed: z.boolean(),
  notes: z.string().optional(),
  evidenceDocId: z.string().uuid().optional(),
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = FssaiSchema.parse(await req.json());
  const res = await recordFssaiCcpLog(ctx!, input);
  return NextResponse.json(res, { status: 201 });
});
