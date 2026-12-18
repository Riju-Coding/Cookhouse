import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  getPipelineOverview,
  goLive,
  rollbackRelease,
  sendBranchToTesting,
  signOffRelease,
  startTestingRound,
  syncFromGitHub,
} from "@/src/modules/workplace/release-pipeline.service";

const ActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SYNC") }),
  z.object({ action: z.literal("SEND_TO_TESTING"), branch: z.string().min(1).max(200) }),
  z.object({
    action: z.literal("START_TESTING"),
    title: z.string().min(3).max(160),
    notes: z.string().max(4000).optional(),
    requiredSignoffs: z.number().int().min(1).max(10).optional(),
  }),
  z.object({
    action: z.literal("SIGN_OFF"),
    releaseId: z.string().uuid(),
    verdict: z.enum(["PASS", "FAIL"]),
    notes: z.string().max(4000).optional(),
    checklist: z.array(z.object({ item: z.string().max(200), ok: z.boolean() })).max(50).optional(),
  }),
  z.object({ action: z.literal("GO_LIVE"), releaseId: z.string().uuid() }),
  z.object({ action: z.literal("ROLLBACK"), releaseId: z.string().uuid() }),
]);

/** Overview + timeline. `?sync=1` refreshes from GitHub first (throttled to once a minute). */
export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  let syncError: string | null = null;
  if (req.nextUrl.searchParams.get("sync") === "1") {
    try {
      await syncFromGitHub(ctx!);
    } catch (err) {
      syncError = err instanceof Error ? err.message : "GitHub sync failed";
    }
  }
  return NextResponse.json({ ...(await getPipelineOverview(ctx!)), syncError });
});

export const POST = withApiHandler({ requireAuth: true, rateLimitPerMin: 30 }, async ({ req, ctx }) => {
  const body = ActionSchema.parse(await req.json());
  switch (body.action) {
    case "SYNC":
      return NextResponse.json(await syncFromGitHub(ctx!, { force: true }));
    case "SEND_TO_TESTING":
      return NextResponse.json(await sendBranchToTesting(ctx!, { branch: body.branch }));
    case "START_TESTING":
      return NextResponse.json(await startTestingRound(ctx!, body), { status: 201 });
    case "SIGN_OFF":
      return NextResponse.json(await signOffRelease(ctx!, body));
    case "GO_LIVE":
      return NextResponse.json(await goLive(ctx!, { releaseId: body.releaseId }));
    case "ROLLBACK":
      return NextResponse.json(await rollbackRelease(ctx!, { releaseId: body.releaseId }));
  }
});
