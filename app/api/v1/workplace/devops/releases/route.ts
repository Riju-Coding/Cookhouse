import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import {
  approveAndDeployProdRelease,
  recordRollbackAndLinkIncident,
  registerRepository,
  requestEnvironmentDeployment,
  triggerSandboxPipelineRun,
} from "@/src/modules/workplace/devops.service";

const ReleasePostSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("REGISTER_REPO"),
    payload: z.object({
      integrationId: z.string().uuid(),
      provider: z.enum(["GITHUB", "GITLAB", "JENKINS"]),
      repoFullName: z.string().min(3),
    }),
  }),
  z.object({
    action: z.literal("TRIGGER_SANDBOX_CI_RUN"),
    payload: z.object({
      repoId: z.string().uuid(),
      branchName: z.string().min(1).default("feat/staging-test"),
      commitSha: z.string().min(7),
      prNumber: z.number().int().positive().optional(),
      prTitle: z.string().max(200).optional(),
      testsPassed: z.number().int().nonnegative().default(45),
      testsFailed: z.number().int().nonnegative().default(0),
      sastFindings: z.number().int().nonnegative().default(0),
    }),
  }),
  z.object({
    action: z.literal("REQUEST_DEPLOY"),
    payload: z.object({
      repoId: z.string().uuid(),
      pipelineRunId: z.string().uuid().optional(),
      environment: z.enum(["development", "staging", "production"]),
      commitSha: z.string().min(7),
    }),
  }),
  z.object({
    action: z.literal("APPROVE_PROD_CAB"),
    payload: z.object({ deploymentId: z.string().uuid() }),
  }),
  z.object({
    action: z.literal("ROLLBACK"),
    payload: z.object({
      failedDeploymentId: z.string().uuid(),
      rollbackCommitSha: z.string().min(7),
      incidentWorkId: z.string().uuid().optional(),
    }),
  }),
]);

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const data = await withTenantTx(ctx!, async (tx) => {
    const repos = await tx.query("SELECT id, provider, repo_full_name, default_branch FROM devops.repositories ORDER BY repo_full_name");
    const runs = await tx.query("SELECT id, repo_id, branch_name, commit_sha, pr_number, build_status, tests_passed, tests_failed, sast_findings FROM devops.pipeline_runs ORDER BY created_at DESC LIMIT 25");
    const deployments = await tx.query("SELECT id, repo_id, environment, commit_sha, deploy_status, change_work_item_id, requested_by, approved_by, deployed_at FROM devops.deployments ORDER BY created_at DESC LIMIT 25");
    return { repositories: repos.rows, pipelineRuns: runs.rows, deployments: deployments.rows };
  });
  return NextResponse.json(data);
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const parsed = ReleasePostSchema.parse(await req.json());
  if (parsed.action === "REGISTER_REPO") {
    return NextResponse.json({ repository: await registerRepository(ctx!, parsed.payload) }, { status: 201 });
  }
  if (parsed.action === "TRIGGER_SANDBOX_CI_RUN") {
    return NextResponse.json({ pipelineRun: await triggerSandboxPipelineRun(ctx!, parsed.payload) }, { status: 201 });
  }
  if (parsed.action === "REQUEST_DEPLOY") {
    return NextResponse.json(await requestEnvironmentDeployment(ctx!, parsed.payload), { status: 201 });
  }
  if (parsed.action === "APPROVE_PROD_CAB") {
    return NextResponse.json(await approveAndDeployProdRelease(ctx!, parsed.payload.deploymentId));
  }
  return NextResponse.json(await recordRollbackAndLinkIncident(ctx!, parsed.payload), { status: 201 });
});
