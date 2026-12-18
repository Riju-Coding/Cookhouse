import crypto from "crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { resetTestDatabase, closeDbPools } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { provisionOrganization, ensureSystemRolesSeeded } from "@/src/core/tenancy/organizations.service";
import {
  createUserAccount,
  grantOrgMembership,
  loginWithPassword,
  resolveTenantContextFromToken,
} from "@/src/core/iam/auth.service";
import {
  createProject,
  createProjectTask,
  moveTaskKanbanColumn,
  logTimesheetAndComputeBurn,
  scheduleMeetingWithActionItems,
} from "@/src/modules/workplace/projects-comms.service";
import {
  registerAsset,
  allocateAssetToUser,
  returnAssetToStock,
  registerComplianceRiskWithCapa,
} from "@/src/modules/workplace/itam-grc.service";
import {
  registerDevopsIntegration,
  listMaskedDevopsIntegrations,
  registerRepository,
  ingestVerifiedCiWebhook,
  requestEnvironmentDeployment,
  approveAndDeployProdRelease,
  recordRollbackAndLinkIncident,
} from "@/src/modules/workplace/devops.service";
import { createItsmTicket } from "@/src/modules/workplace/itsm.service";
import { ConflictError, ForbiddenError, UnauthorizedError, ValidationError } from "@/src/core/errors/problem";

describe("Stage 5B — Projects, Meetings, ITAM/GRC & KMS-Encrypted DevOps CAB Control Plane", () => {
  let opTenantId: string;
  let adminToken: string;
  let dev1Token: string;
  let dev2Token: string;
  let dev1Id: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();

    const mig = await runMigrations();
    expect(mig.applied.length).toBeGreaterThanOrEqual(9);
    await ensureSystemRolesSeeded();

    const op = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM Eng Ops",
      displayName: "INhouseFM",
      slug: "inhouse-s5b",
    });
    opTenantId = op.id;

    const uAdmin = await createUserAccount({ email: "eng-admin@5b.test", fullName: "CTO Admin", password: "Password!2026" });
    const uDev1 = await createUserAccount({ email: "dev1@5b.test", fullName: "Dev One", password: "Password!2026" });
    const uDev2 = await createUserAccount({ email: "dev2@5b.test", fullName: "Release Mgr", password: "Password!2026" });
    dev1Id = uDev1.id;

    await grantOrgMembership(null, { userId: uAdmin.id, tenantId: opTenantId, roleSlugs: ["platform_super_admin"] });
    await grantOrgMembership(null, { userId: uDev1.id, tenantId: opTenantId, roleSlugs: ["internal_developer"] });
    await grantOrgMembership(null, { userId: uDev2.id, tenantId: opTenantId, roleSlugs: ["internal_developer"] });

    const [sAdmin, sDev1, sDev2] = await Promise.all([
      loginWithPassword({ email: "eng-admin@5b.test", password: "Password!2026" }),
      loginWithPassword({ email: "dev1@5b.test", password: "Password!2026" }),
      loginWithPassword({ email: "dev2@5b.test", password: "Password!2026" }),
    ]);

    if (sAdmin.status !== "AUTHENTICATED" || sDev1.status !== "AUTHENTICATED" || sDev2.status !== "AUTHENTICATED") {
      throw new Error("Expected direct auth");
    }

    adminToken = sAdmin.accessToken;
    dev1Token = sDev1.accessToken;
    dev2Token = sDev2.accessToken;
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. Enforces Project Task Dependencies, Budget Burn & Meeting Action Item Generation", async () => {
    const devCtx = await resolveTenantContextFromToken(dev1Token, { traceId: "5b_t1" });

    const proj = await createProject(devCtx, {
      code: "INFM-ROLLOUT",
      name: "Catering Client Onboarding Q1",
      budgetInr: 100000,
      hourlyCostInr: 2000,
    });

    const t1 = await createProjectTask(devCtx, { projectId: proj.id, title: "Deploy Kitchen QR Kiosks" });
    const t2 = await createProjectTask(devCtx, {
      projectId: proj.id,
      title: "Sign-off Live Lunch Launch",
      dependsOnTaskId: t1.id,
    });

    // Blocking dependency must prevent moving t2 to IN_PROGRESS until t1 is DONE
    await expect(moveTaskKanbanColumn(devCtx, t2.id, "IN_PROGRESS")).rejects.toThrow(ConflictError);

    await moveTaskKanbanColumn(devCtx, t1.id, "DONE");
    const moved = await moveTaskKanbanColumn(devCtx, t2.id, "IN_PROGRESS");
    expect(moved.kanbanColumn).toBe("IN_PROGRESS");

    const ts = await logTimesheetAndComputeBurn(devCtx, {
      projectId: proj.id,
      taskId: t1.id,
      workDate: "2026-12-03",
      hoursLogged: 5,
      billable: true,
    });
    expect(ts.budgetBurnInr).toBe(10000);

    const mtg = await scheduleMeetingWithActionItems(devCtx, {
      title: "Architecture Weekly Sync",
      startsAt: "2026-12-04T10:00:00Z",
      endsAt: "2026-12-04T11:00:00Z",
      projectId: proj.id,
      actionItems: [{ title: "Verify PgBouncer staging limits", assigneeUserId: dev1Id }],
    });
    expect(mtg.createdActionTaskIds.length).toBe(1);
  });

  it("2. Tracks Hardware Asset Lifecycle (Allocate / Reclaim) and Links GRC Risks to CAPA Work Items", async () => {
    const adminCtx = await resolveTenantContextFromToken(adminToken, { traceId: "5b_t2" });

    const laptop = await registerAsset(adminCtx, {
      assetTag: "INFM-MBP-042",
      assetKind: "LAPTOP",
      modelName: "MacBook Pro 14 M4",
    });

    const allocated = await allocateAssetToUser(adminCtx, laptop.id, dev1Id);
    expect(allocated.lifecycleStatus).toBe("ALLOCATED");

    // Double allocation blocked while ALLOCATED
    await expect(allocateAssetToUser(adminCtx, laptop.id, dev1Id)).rejects.toThrow(ConflictError);

    const reclaimed = await returnAssetToStock(adminCtx, laptop.id);
    expect(reclaimed.lifecycleStatus).toBe("IN_STOCK");

    const risk = await registerComplianceRiskWithCapa(adminCtx, {
      framework: "DPDP_2023",
      controlCode: "DPDP-A8",
      title: "Enforce 90-day rotation on third-party email bridge OAuth secrets",
      severity: "HIGH",
    });
    expect(risk.capaWorkId).toBeTruthy();
  });

  it("3. Secures DevOps Credentials via KMS, Blocks SSRF URLs & Unsigned Webhooks, Enforces Prod CAB SoD & Rollback", async () => {
    const adminCtx = await resolveTenantContextFromToken(adminToken, { traceId: "5b_t3_adm" });
    const dev1Ctx = await resolveTenantContextFromToken(dev1Token, { traceId: "5b_t3_d1" });
    const dev2Ctx = await resolveTenantContextFromToken(dev2Token, { traceId: "5b_t3_d2" });

    // SSRF Guard rejects internal metadata or non-HTTPS URLs
    await expect(
      registerDevopsIntegration(adminCtx, {
        provider: "GITHUB",
        baseUrl: "http://169.254.169.254/latest/meta-data",
        apiToken: "ghp_secret_1234567890",
        webhookSecret: "whsec_super_secret_123456",
      })
    ).rejects.toThrow(ValidationError);

    const integ = await registerDevopsIntegration(adminCtx, {
      provider: "GITHUB",
      baseUrl: "https://api.github.com",
      apiToken: "ghp_secret_9876543210abcd",
      webhookSecret: "whsec_github_verify_secret_999",
    });
    expect(integ.tokenFingerprint).toBe("ghp_...abcd");

    // Verify masked DTO never leaks plaintext token or secret_token_enc
    const listed = await listMaskedDevopsIntegrations(dev1Ctx);
    expect(JSON.stringify(listed)).not.toContain("ghp_secret_9876543210abcd");

    const repo = await registerRepository(dev1Ctx, {
      integrationId: integ.integrationId,
      provider: "GITHUB",
      repoFullName: "inhousefm/core-platform",
    });
    // Registering the same repo again is not an error and keeps the same row.
    const again = await registerRepository(dev1Ctx, {
      integrationId: integ.integrationId,
      provider: "GITHUB",
      repoFullName: "inhousefm/core-platform",
    });
    expect(again.id).toBe(repo.id);

    const webhookBody = JSON.stringify({
      tenantId: opTenantId,
      provider: "GITHUB",
      repoFullName: "inhousefm/core-platform",
      branchName: "main",
      commitSha: "a1b2c3d4e5f67890",
      prNumber: 42,
      buildStatus: "PASSED",
      testsPassed: 29,
      testsFailed: 0,
      sastFindings: 0,
    });

    // Reject forged/tampered webhook signature cleanly (401)
    await expect(
      ingestVerifiedCiWebhook({
        tenantId: opTenantId,
        provider: "GITHUB",
        signatureHeader: "sha256=deadbeefdeadbeef",
        rawBody: webhookBody,
        payload: JSON.parse(webhookBody),
      })
    ).rejects.toThrow(UnauthorizedError);

    const validSig = `sha256=${crypto
      .createHmac("sha256", "whsec_github_verify_secret_999")
      .update(webhookBody, "utf8")
      .digest("hex")}`;

    const run = await ingestVerifiedCiWebhook({
      tenantId: opTenantId,
      provider: "GITHUB",
      signatureHeader: validSig,
      rawBody: webhookBody,
      payload: JSON.parse(webhookBody),
    });
    expect(run.buildStatus).toBe("PASSED");

    // Staging deploys directly
    const stgDeploy = await requestEnvironmentDeployment(dev1Ctx, {
      repoId: repo.id,
      pipelineRunId: run.pipelineRunId,
      environment: "staging",
      commitSha: "a1b2c3d4e5f67890",
    });
    expect(stgDeploy.deployStatus).toBe("DEPLOYED");

    // Production deployment spawns CHANGE_REQUEST + PENDING_CAB
    const prodDeploy = await requestEnvironmentDeployment(dev1Ctx, {
      repoId: repo.id,
      pipelineRunId: run.pipelineRunId,
      environment: "production",
      commitSha: "a1b2c3d4e5f67890",
    });
    expect(prodDeploy.deployStatus).toBe("PENDING_CAB");
    expect(prodDeploy.changeWorkItemId).toBeTruthy();

    // Requester CANNOT approve their own Prod deploy (Separation of Duties)
    await expect(approveAndDeployProdRelease(dev1Ctx, prodDeploy.deploymentId)).rejects.toThrow(ForbiddenError);

    // Distinct peer Release Manager approves Prod deploy -> DEPLOYED
    const deployed = await approveAndDeployProdRelease(dev2Ctx, prodDeploy.deploymentId);
    expect(deployed.deployStatus).toBe("DEPLOYED");

    // Production Incident triggers tracked Rollback linked to commit
    const inc = await createItsmTicket(dev1Ctx, {
      workType: "INCIDENT",
      deskDomain: "IT",
      category: "Production Regression",
      title: "Memory spike after release a1b2c3d4",
      impact: 1,
      urgency: 1,
    });
    const rb = await recordRollbackAndLinkIncident(dev2Ctx, {
      failedDeploymentId: prodDeploy.deploymentId,
      rollbackCommitSha: "0000previousgoodsha",
      incidentWorkId: inc.workItemId,
    });
    expect(rb.rollbackDeploymentId).toBeTruthy();
  });
});
