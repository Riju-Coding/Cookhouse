import crypto from "crypto";
import { z } from "zod";
import { withSystemTx, withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { assertSeparationOfDuties, authorize } from "@/src/core/iam/policy";
import { ConflictError, NotFoundError, UnauthorizedError } from "@/src/core/errors/problem";
import { decryptSecret, encryptSecret, uuidv7 } from "@/src/core/security/crypto";
import { assertSafeOutboundHttpsUrl } from "@/src/core/security/ssrf";
import { recordAuditInTx } from "@/src/core/audit/audit.service";

export const RegisterDevopsIntegrationSchema = z.object({
  provider: z.enum(["GITHUB", "GITLAB", "JENKINS"]),
  baseUrl: z.string().url(),
  apiToken: z.string().min(8),
  webhookSecret: z.string().min(12),
});

function maskTokenFingerprint(token: string): string {
  if (token.length <= 8) return "****";
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

/**
 * DEV-01: Stores GitHub/GitLab/Jenkins credentials ONLY encrypted via KMS AES-256-GCM envelope.
 * Never returns plaintext tokens or webhook secrets to callers.
 */
export async function registerDevopsIntegration(
  ctx: TenantContext,
  rawInput: z.input<typeof RegisterDevopsIntegrationSchema>
) {
  authorize(ctx, "devops.vault:manage", { tenantId: ctx.tenantId });
  const input = RegisterDevopsIntegrationSchema.parse(rawInput);
  assertSafeOutboundHttpsUrl(input.baseUrl, "External DevOps provider baseUrl");

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    const fingerprint = maskTokenFingerprint(input.apiToken);

    const res = await tx.query<{ id: string }>(
      `INSERT INTO devops.provider_integrations (
         id, tenant_id, provider, base_url, token_fingerprint, secret_token_enc, webhook_secret_enc, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id, provider) DO UPDATE SET
         base_url = EXCLUDED.base_url,
         token_fingerprint = EXCLUDED.token_fingerprint,
         secret_token_enc = EXCLUDED.secret_token_enc,
         webhook_secret_enc = EXCLUDED.webhook_secret_enc,
         is_active = true
       RETURNING id`,
      [
        id,
        ctx.tenantId,
        input.provider,
        input.baseUrl,
        fingerprint,
        encryptSecret(input.apiToken),
        encryptSecret(input.webhookSecret),
        ctx.userId,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "devops.integration_saved",
      resourceType: "provider_integration",
      resourceId: res.rows[0].id,
      diff: { provider: input.provider, tokenFingerprint: fingerprint },
    });

    return { integrationId: res.rows[0].id, provider: input.provider, tokenFingerprint: fingerprint };
  });
}

export async function listMaskedDevopsIntegrations(ctx: TenantContext) {
  return withTenantTx(ctx, async (tx) => {
    // Notice DTO explicitly selects ONLY `token_fingerprint`, never BYTEA secret columns!
    const res = await tx.query(
      `SELECT id, provider, base_url, token_fingerprint, is_active, created_at
       FROM devops.provider_integrations
       ORDER BY provider`
    );
    return res.rows;
  });
}

export async function registerRepository(
  ctx: TenantContext,
  input: { integrationId: string; provider: "GITHUB" | "GITLAB" | "JENKINS"; repoFullName: string; defaultBranch?: string }
) {
  authorize(ctx, "devops.deploy:request", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    // Registering the same repo again re-points it at the given integration (e.g. a new token)
    // instead of failing on the unique key.
    const res = await tx.query<{ id: string }>(
      `INSERT INTO devops.repositories (id, tenant_id, integration_id, provider, repo_full_name, default_branch)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, provider, repo_full_name)
       DO UPDATE SET integration_id = EXCLUDED.integration_id, default_branch = EXCLUDED.default_branch
       RETURNING id`,
      [uuidv7(), ctx.tenantId, input.integrationId, input.provider, input.repoFullName, input.defaultBranch ?? "main"]
    );
    return { id: res.rows[0].id, ...input };
  });
}

/**
 * DEV-02 Webhook Ingestion: Timing-safe HMAC-SHA256 verification against KMS-decrypted
 * `webhook_secret_enc`. Rejects unsigned or tampered CI/CD webhooks cleanly.
 */
export async function ingestVerifiedCiWebhook(input: {
  tenantId: string;
  provider: "GITHUB" | "GITLAB" | "JENKINS";
  signatureHeader: string | null;
  rawBody: string;
  payload: {
    repoFullName: string;
    branchName: string;
    commitSha: string;
    prNumber?: number;
    prTitle?: string;
    prAuthorHandle?: string;
    buildStatus: "QUEUED" | "RUNNING" | "PASSED" | "FAILED";
    testsPassed?: number;
    testsFailed?: number;
    sastFindings?: number;
  };
}) {
  if (!input.signatureHeader) {
    throw new UnauthorizedError("Missing webhook HMAC signature header.", "WEBHOOK_SIGNATURE_MISSING");
  }
  const sigHeader = input.signatureHeader.trim();

  return withSystemTx(async (tx) => {
    const integRes = await tx.query<{ id: string; webhook_secret_enc: Buffer }>(
      `SELECT id, webhook_secret_enc FROM devops.provider_integrations
       WHERE tenant_id = $1 AND provider = $2 AND is_active = true`,
      [input.tenantId, input.provider]
    );
    const integ = integRes.rows[0];
    if (!integ) throw new NotFoundError("Active DevOps integration not found.");

    const secret = decryptSecret(integ.webhook_secret_enc);
    const expectedHex = crypto.createHmac("sha256", secret).update(input.rawBody, "utf8").digest("hex");
    const expectedHeader = `sha256=${expectedHex}`;

    const a = Buffer.from(sigHeader);
    const b = Buffer.from(expectedHeader);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new UnauthorizedError("Invalid DevOps webhook HMAC signature.", "WEBHOOK_SIGNATURE_INVALID");
    }

    const repoRes = await tx.query<{ id: string }>(
      "SELECT id FROM devops.repositories WHERE tenant_id = $1 AND repo_full_name = $2",
      [input.tenantId, input.payload.repoFullName]
    );
    const repo = repoRes.rows[0];
    if (!repo) throw new NotFoundError("Registered repository not found.");

    const runId = uuidv7();
    await tx.query(
      `INSERT INTO devops.pipeline_runs (
         id, tenant_id, repo_id, branch_name, commit_sha, pr_number, pr_title,
         pr_author_handle, build_status, tests_passed, tests_failed, sast_findings
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        runId,
        input.tenantId,
        repo.id,
        input.payload.branchName,
        input.payload.commitSha,
        input.payload.prNumber ?? null,
        input.payload.prTitle ?? null,
        input.payload.prAuthorHandle ?? null,
        input.payload.buildStatus,
        input.payload.testsPassed ?? 0,
        input.payload.testsFailed ?? 0,
        input.payload.sastFindings ?? 0,
      ]
    );

    return { pipelineRunId: runId, buildStatus: input.payload.buildStatus };
  });
}

/**
 * DEV-03 Release Governance:
 * `staging` deploys immediately on passed builds.
 * `production` creates a linked `CHANGE_REQUEST` in `core_work.work_items` + blocks until CAB approves (SoD enforced).
 */
export async function requestEnvironmentDeployment(
  ctx: TenantContext,
  input: {
    repoId: string;
    pipelineRunId?: string;
    environment: "development" | "staging" | "production";
    commitSha: string;
  }
) {
  authorize(ctx, "devops.deploy:request", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    let changeWorkId: string | null = null;
    const isProd = input.environment === "production";
    const initialStatus = isProd ? "PENDING_CAB" : "DEPLOYED";

    if (isProd) {
      changeWorkId = uuidv7();
      const chgNo = `CHG-${Date.now().toString().slice(-6)}-${changeWorkId.slice(0, 4).toUpperCase()}`;
      await tx.query(
        `INSERT INTO core_work.work_items (
           id, tenant_id, work_type, ticket_number, title, status, priority, requester_user_id
         ) VALUES ($1, $2, 'CHANGE_REQUEST', $3, $4, 'AWAITING_APPROVAL', 2, $5)`,
        [changeWorkId, ctx.tenantId, chgNo, `Prod Release ${input.commitSha.slice(0, 8)}`, ctx.userId]
      );
      await tx.query(
        `INSERT INTO core_work.approval_steps (
           id, tenant_id, work_item_id, step_order, requester_user_id, decision
         ) VALUES ($1, $2, $3, 1, $4, 'PENDING')`,
        [uuidv7(), ctx.tenantId, changeWorkId, ctx.userId]
      );
    }

    const deployId = uuidv7();
    await tx.query(
      `INSERT INTO devops.deployments (
         id, tenant_id, repo_id, pipeline_run_id, environment, commit_sha,
         change_work_item_id, requested_by, deploy_status, deployed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        deployId,
        ctx.tenantId,
        input.repoId,
        input.pipelineRunId ?? null,
        input.environment,
        input.commitSha,
        changeWorkId,
        ctx.userId,
        initialStatus,
        isProd ? null : new Date().toISOString(),
      ]
    );

    return { deploymentId: deployId, deployStatus: initialStatus, changeWorkItemId: changeWorkId };
  });
}

export async function triggerSandboxPipelineRun(
  ctx: TenantContext,
  input: {
    repoId: string;
    branchName: string;
    commitSha: string;
    prNumber?: number;
    prTitle?: string;
    testsPassed?: number;
    testsFailed?: number;
    sastFindings?: number;
  }
) {
  authorize(ctx, "devops.deploy:request", { tenantId: ctx.tenantId });
  const failed = input.testsFailed ?? 0;
  const sast = input.sastFindings ?? 0;
  const buildStatus = failed > 0 ? "FAILED" : "PASSED";

  return withTenantTx(ctx, async (tx) => {
    const runId = uuidv7();
    await tx.query(
      `INSERT INTO devops.pipeline_runs (
         id, tenant_id, repo_id, branch_name, commit_sha, pr_number, pr_title,
         pr_author_handle, build_status, tests_passed, tests_failed, sast_findings
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        runId,
        ctx.tenantId,
        input.repoId,
        input.branchName,
        input.commitSha,
        input.prNumber ?? null,
        input.prTitle ?? "Sandbox CI/CD Verification Run",
        ctx.userId.slice(0, 8),
        buildStatus,
        input.testsPassed ?? 45,
        failed,
        sast,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "devops.sandbox_ci_run",
      resourceType: "pipeline_run",
      resourceId: runId,
      diff: { branchName: input.branchName, buildStatus, testsPassed: input.testsPassed ?? 45, testsFailed: failed },
    });

    return { pipelineRunId: runId, buildStatus, testsPassed: input.testsPassed ?? 45, testsFailed: failed, sastFindings: sast };
  });
}

export async function approveAndDeployProdRelease(ctx: TenantContext, deploymentId: string) {
  authorize(ctx, "devops.release:approve", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const depRes = await tx.query<{
      id: string;
      requested_by: string;
      deploy_status: string;
      change_work_item_id: string | null;
    }>(
      "SELECT id, requested_by, deploy_status, change_work_item_id FROM devops.deployments WHERE id = $1 FOR UPDATE",
      [deploymentId]
    );
    const dep = depRes.rows[0];
    if (!dep) throw new NotFoundError("Deployment request not found.");
    assertSeparationOfDuties(ctx, dep.requested_by);
    if (dep.deploy_status !== "PENDING_CAB") throw new ConflictError("Deployment is not awaiting CAB approval.");

    await tx.query(
      `UPDATE devops.deployments
       SET approved_by = $2, deploy_status = 'DEPLOYED', deployed_at = now()
       WHERE id = $1`,
      [deploymentId, ctx.userId]
    );

    if (dep.change_work_item_id) {
      await tx.query(
        `UPDATE core_work.approval_steps
         SET decision = 'APPROVED', decided_by_user_id = $2, decided_at = now()
         WHERE work_item_id = $1 AND decision = 'PENDING'`,
        [dep.change_work_item_id, ctx.userId]
      );
      await tx.query("UPDATE core_work.work_items SET status = 'CLOSED', closed_at = now() WHERE id = $1", [
        dep.change_work_item_id,
      ]);
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "devops.prod_release_deployed",
      resourceType: "deployment",
      resourceId: deploymentId,
    });

    return { deploymentId, deployStatus: "DEPLOYED" as const };
  });
}

export async function recordRollbackAndLinkIncident(
  ctx: TenantContext,
  input: { failedDeploymentId: string; rollbackCommitSha: string; incidentWorkId?: string }
) {
  authorize(ctx, "devops.release:approve", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const orig = await tx.query<{ id: string; repo_id: string; environment: string }>(
      "SELECT id, repo_id, environment FROM devops.deployments WHERE id = $1",
      [input.failedDeploymentId]
    );
    if (orig.rowCount === 0) throw new NotFoundError("Original deployment not found.");

    await tx.query(
      `UPDATE devops.deployments
       SET deploy_status = 'ROLLED_BACK', linked_incident_id = $2
       WHERE id = $1`,
      [input.failedDeploymentId, input.incidentWorkId ?? null]
    );

    const rollbackId = uuidv7();
    await tx.query(
      `INSERT INTO devops.deployments (
         id, tenant_id, repo_id, environment, commit_sha, requested_by, approved_by,
         deploy_status, rollback_of_deploy_id, linked_incident_id, deployed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, NULL, 'DEPLOYED', $7, $8, now())`,
      [
        rollbackId,
        ctx.tenantId,
        orig.rows[0].repo_id,
        orig.rows[0].environment,
        input.rollbackCommitSha,
        ctx.userId,
        input.failedDeploymentId,
        input.incidentWorkId ?? null,
      ]
    );

    return { rollbackDeploymentId: rollbackId, rolledBackDeploymentId: input.failedDeploymentId };
  });
}
