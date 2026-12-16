import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { ingestVerifiedCiWebhook } from "@/src/modules/workplace/devops.service";

const WebhookSchema = z.object({
  tenantId: z.string().uuid(),
  provider: z.enum(["GITHUB", "GITLAB", "JENKINS"]),
  repoFullName: z.string().min(3),
  branchName: z.string().min(1),
  commitSha: z.string().min(7),
  prNumber: z.number().int().optional(),
  prTitle: z.string().optional(),
  prAuthorHandle: z.string().optional(),
  buildStatus: z.enum(["QUEUED", "RUNNING", "PASSED", "FAILED"]),
  testsPassed: z.number().int().nonnegative().optional(),
  testsFailed: z.number().int().nonnegative().optional(),
  sastFindings: z.number().int().nonnegative().optional(),
});

export const POST = withApiHandler({ requireAuth: false, rateLimitPerMin: 180 }, async ({ req }) => {
  const rawBody = await req.text();
  const parsed = WebhookSchema.parse(JSON.parse(rawBody));
  const signatureHeader = req.headers.get("x-hub-signature-256") ?? req.headers.get("x-inhouse-signature-256");

  const run = await ingestVerifiedCiWebhook({
    tenantId: parsed.tenantId,
    provider: parsed.provider,
    signatureHeader,
    rawBody,
    payload: parsed,
  });

  return NextResponse.json(run, { status: 201 });
});
