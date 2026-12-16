import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  RunHardeningAuditSchema,
  listHardeningDrills,
  runEnterpriseHardeningAudit,
} from "@/src/core/security/hardening.service";

export const GET = withApiHandler({ requireAuth: true, rateLimitPerMin: 60 }, async ({ ctx }) => {
  return NextResponse.json(await listHardeningDrills(ctx!));
});

export const POST = withApiHandler({ requireAuth: true, rateLimitPerMin: 30 }, async ({ req, ctx }) => {
  const raw = await req.json().catch(() => ({}));
  const input = RunHardeningAuditSchema.parse(raw);
  const report = await runEnterpriseHardeningAudit(ctx!, input);
  return NextResponse.json({ audit: report }, { status: 201 });
});
