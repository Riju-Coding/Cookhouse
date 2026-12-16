import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  GenerateReportSchema,
  computeAndStoreKpiSnapshot,
  generateAsyncReportJob,
  queryExecutiveBiDashboard,
} from "@/src/modules/analytics/bi-analytics.service";

const AnalyticsPostSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("COMPUTE_SNAPSHOT"),
    payload: z.object({ snapshotDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).default({}),
  }),
  z.object({ action: z.literal("GENERATE_REPORT"), payload: GenerateReportSchema }),
]);

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  return NextResponse.json(await queryExecutiveBiDashboard(ctx!));
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const parsed = AnalyticsPostSchema.parse(await req.json());
  if (parsed.action === "COMPUTE_SNAPSHOT") {
    return NextResponse.json(
      { snapshot: await computeAndStoreKpiSnapshot(ctx!, parsed.payload.snapshotDate) },
      { status: 201 }
    );
  }
  return NextResponse.json({ report: await generateAsyncReportJob(ctx!, parsed.payload) }, { status: 201 });
});
