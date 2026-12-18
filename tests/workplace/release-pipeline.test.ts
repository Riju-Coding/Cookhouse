import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { ensureSystemRolesSeeded, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import { createUserAccount, grantOrgMembership } from "@/src/core/iam/auth.service";
import { encryptSecret, uuidv7 } from "@/src/core/security/crypto";
import {
  getPipelineOverview,
  goLive,
  rollbackRelease,
  sendBranchToTesting,
  setGitHubFetchForTest,
  signOffRelease,
  startTestingRound,
  syncFromGitHub,
} from "@/src/modules/workplace/release-pipeline.service";

// ─── A tiny in-memory GitHub + Vercel ───────────────────────────────────────
const SHA = { live: "a".repeat(40), testing: "b".repeat(40), feature: "c".repeat(40), merged: "d".repeat(40), older: "e".repeat(40) };
const gh = {
  refs: { main: SHA.live, staging: SHA.testing, "feature/menu": SHA.feature } as Record<string, string>,
  // Heads the staging branch has pointed at (GitHub activity API).
  stagingHeads: [SHA.testing] as string[],
  deployments: [] as Array<{ id: number; sha: string; environment: string; state: string; url: string }>,
  compareStatus: "ahead",
  calls: [] as Array<{ method: string; path: string; body?: any }>,
};
function commit(sha: string, msg: string) {
  return { sha, html_url: `https://github.com/acme/app/commit/${sha}`, commit: { message: msg, author: { name: "Dev", date: "2026-12-18T08:00:00Z" }, committer: { date: "2026-12-18T08:00:00Z" } }, author: { login: "dev" } };
}
const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

setGitHubFetchForTest(async (url, init) => {
  const u = new URL(url);
  const path = u.pathname.replace("/repos/acme/app", "");
  const method = (init.method ?? "GET").toUpperCase();
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  gh.calls.push({ method, path, body });
  if (method === "GET" && path === "/branches") return json(200, Object.entries(gh.refs).map(([name, sha]) => ({ name, commit: { sha } })));
  const br = path.match(/^\/branches\/(.+)$/);
  if (method === "GET" && br) {
    const name = decodeURIComponent(br[1]);
    return gh.refs[name] ? json(200, { name, commit: { sha: gh.refs[name] } }) : json(404, { message: "Branch not found" });
  }
  if (method === "GET" && path === "/commits") {
    const branch = u.searchParams.get("sha")!;
    const list = [commit(gh.refs[branch], `head of ${branch}`)];
    // An older commit that reached staging as history of a sent branch, never as its head.
    if (branch === "staging") list.push(commit(SHA.older, "older branch work"));
    return json(200, list);
  }
  if (method === "GET" && path === "/activity") {
    expect(u.searchParams.get("ref")).toBe("refs/heads/staging");
    return json(200, gh.stagingHeads.map((after) => ({ activity_type: "push", ref: "refs/heads/staging", before: "0".repeat(40), after })));
  }
  if (method === "GET" && path.startsWith("/commits/")) return json(200, commit(path.split("/")[2], "feature work"));
  if (method === "GET" && path === "/actions/runs") return json(200, { workflow_runs: [{ id: 77, name: "CI", head_branch: "staging", head_sha: SHA.testing, status: "completed", conclusion: "success", html_url: "https://ci/77", event: "push", run_started_at: "2026-12-18T08:01:00Z", updated_at: "2026-12-18T08:05:00Z", actor: { login: "dev" }, pull_requests: [] }] });
  if (method === "GET" && path === "/deployments") return json(200, gh.deployments.map((d) => ({ id: d.id, sha: d.sha, ref: d.sha, environment: d.environment, created_at: "2026-12-18T08:06:00Z", creator: { login: "vercel[bot]" } })));
  const st = path.match(/^\/deployments\/(\d+)\/statuses$/);
  if (method === "GET" && st) {
    const d = gh.deployments.find((x) => String(x.id) === st[1])!;
    return json(200, [{ state: d.state, environment_url: d.url, log_url: d.url, created_at: "2026-12-18T08:07:00Z" }]);
  }
  if (method === "POST" && path === "/merges") {
    gh.refs.staging = SHA.merged;
    gh.stagingHeads.push(SHA.merged);
    return json(201, { sha: SHA.merged });
  }
  if (method === "GET" && path === "/git/ref/heads/main") return json(200, { object: { sha: gh.refs.main } });
  if (method === "GET" && path.startsWith("/compare/")) return json(200, { status: gh.compareStatus, behind_by: gh.compareStatus === "diverged" ? 2 : 0 });
  if (method === "PATCH" && path === "/git/refs/heads/main") {
    gh.refs.main = body.sha;
    return json(200, { object: { sha: body.sha } });
  }
  return json(404, { message: `unmocked ${method} ${path}` });
});

function ctxFor(tenantId: string, userId: string, permissions: string[]): TenantContext {
  return { tenantId, userId, orgType: "PLATFORM_OPERATOR", membershipId: uuidv7(), roleSlugs: [], permissions: new Set(permissions), scopedLocationIds: [], traceId: "t-rel" };
}

describe("Release pipeline: Development -> Testing -> Live", () => {
  let dev: TenantContext;
  let tester: TenantContext;
  let outsider: TenantContext;
  let releaseId: string;

  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();
    const op = await provisionOrganization(null, { orgType: "PLATFORM_OPERATOR", legalName: "INhouseFM", displayName: "INhouseFM", slug: "rel-op" });
    const devUser = await createUserAccount({ email: "headdev@rel.test", fullName: "Head Developer", password: "Saffron-Kitchen-48-Store" });
    const qaUser = await createUserAccount({ email: "qa@rel.test", fullName: "QA Person", password: "Saffron-Kitchen-48-Store" });
    await grantOrgMembership(null, { userId: devUser.id, tenantId: op.id, roleSlugs: ["internal_lead_developer"] });
    await grantOrgMembership(null, { userId: qaUser.id, tenantId: op.id, roleSlugs: ["internal_qa_tester"] });
    dev = ctxFor(op.id, devUser.id, ["devops.release:test", "devops.deploy:request", "devops.release:approve"]);
    tester = ctxFor(op.id, qaUser.id, ["devops.release:test"]);
    outsider = ctxFor(op.id, qaUser.id, ["work.item:read"]);

    await withSystemTx(async (tx) => {
      const integ = uuidv7();
      await tx.query(
        `INSERT INTO devops.provider_integrations (id, tenant_id, provider, base_url, token_fingerprint, secret_token_enc, webhook_secret_enc, created_by)
         VALUES ($1, $2, 'GITHUB', 'https://api.github.com', 'ghp_...test', $3, $4, $5)`,
        [integ, op.id, encryptSecret("ghp_test_token"), encryptSecret("webhook-secret-123"), devUser.id]
      );
      await tx.query(
        `INSERT INTO devops.repositories (id, tenant_id, integration_id, provider, repo_full_name) VALUES ($1, $2, $3, 'GITHUB', 'acme/app')`,
        [uuidv7(), op.id, integ]
      );
    });
    gh.deployments.push(
      { id: 1, sha: SHA.live, environment: "Production", state: "success", url: "https://app.example" },
      { id: 2, sha: SHA.testing, environment: "Preview", state: "success", url: "https://app-git-staging.example" },
      { id: 3, sha: SHA.feature, environment: "Preview", state: "success", url: "https://app-git-feature.example" },
      { id: 40, sha: SHA.older, environment: "Preview", state: "success", url: "https://app-old-preview.example" }
    );
  });

  afterAll(async () => {
    setGitHubFetchForTest(null);
    await closeDbPools();
  });

  it("only people with a pipeline permission can see it", async () => {
    await expect(getPipelineOverview(outsider)).rejects.toThrow(/release pipeline/);
  });

  it("sync maps Vercel deployments to Live / Testing / Development", async () => {
    const res = await syncFromGitHub(dev, { force: true });
    expect(res).toMatchObject({ skipped: false, runs: 1, deployments: 4 });
    // In staging's history but never its head: a development preview, not a Testing deploy.
    const older = await withSystemTx((tx) =>
      tx.query<{ environment: string }>("SELECT environment FROM devops.deployments WHERE commit_sha = $1", [SHA.older])
    );
    expect(older.rows.map((r) => r.environment)).toEqual(["development"]);

    // A row an older sync labelled Testing is corrected, branch included.
    await withSystemTx((tx) =>
      tx.query("UPDATE devops.deployments SET environment = 'staging', branch_name = 'staging' WHERE commit_sha = $1", [SHA.older])
    );
    await syncFromGitHub(dev, { force: true });
    const fixed = await withSystemTx((tx) =>
      tx.query<{ environment: string; branch_name: string | null }>(
        "SELECT environment, branch_name FROM devops.deployments WHERE commit_sha = $1", [SHA.older])
    );
    expect(fixed.rows).toEqual([{ environment: "development", branch_name: null }]);

    const o: any = await getPipelineOverview(dev);
    expect(o.configured).toBe(true);
    expect(o.production.deployment).toMatchObject({ commit_sha: SHA.live, environment_url: "https://app.example" });
    expect(o.testing.deployment).toMatchObject({ commit_sha: SHA.testing, environment_url: "https://app-git-staging.example" });
    expect(o.testing.ci).toMatchObject({ build_status: "PASSED" });
    expect(o.development.map((b: any) => b.branch_name)).toContain("feature/menu");
    expect(o.timeline.some((t: any) => t.kind === "deploy" && t.environment === "production")).toBe(true);

    // Throttled: a second sync within a minute does nothing.
    expect((await syncFromGitHub(dev)).skipped).toBe(true);
  });

  it("send to testing merges the branch into staging; testers cannot do it", async () => {
    await expect(sendBranchToTesting(tester, { branch: "feature/menu" })).rejects.toThrow(/devops.deploy:request/);
    await expect(sendBranchToTesting(dev, { branch: "main" })).rejects.toThrow(/development branch/);
    const res = await sendBranchToTesting(dev, { branch: "feature/menu" });
    expect(res).toEqual({ merged: true, mergeCommitSha: SHA.merged });
    expect(gh.calls.at(-1)).toMatchObject({ method: "POST", path: "/merges", body: { base: "staging", head: "feature/menu" } });

    // Vercel has not deployed the merge yet: a round now would freeze the previous build.
    await expect(startTestingRound(dev, { title: "Too early" })).rejects.toThrow(/still deploying ddddddd/);
    gh.deployments.unshift({ id: 50, sha: SHA.merged, environment: "Preview", state: "in_progress", url: "https://app-merge.example" });
    await expect(startTestingRound(dev, { title: "Too early" })).rejects.toThrow(/still deploying/);
    gh.deployments.shift();

    gh.refs.staging = SHA.testing; // keep the rest of the scenario on the deployed testing commit
  });

  it("a testing round freezes the commit on Testing and opens a change ticket", async () => {
    const r = await startTestingRound(dev, { title: "Stock permissions + Cloud SQL login", notes: "Check stock page as Store Keeper" });
    releaseId = r.releaseId;
    expect(r).toMatchObject({ releaseNumber: "REL-0001", commitSha: SHA.testing, testingUrl: "https://app-git-staging.example" });
    const ticket = await withSystemTx((tx) => tx.query("SELECT work_type, status FROM core_work.work_items WHERE ticket_number = 'REL-0001'"));
    expect(ticket.rows[0]).toEqual({ work_type: "CHANGE_REQUEST", status: "IN_TESTING" });
  });

  it("cannot go live before testers pass it; a failure needs a reason", async () => {
    await expect(goLive(dev, { releaseId })).rejects.toThrow(/must pass testing/);
    await expect(signOffRelease(tester, { releaseId, verdict: "FAIL" })).rejects.toThrow(/what failed/);
    expect((await signOffRelease(tester, { releaseId, verdict: "FAIL", notes: "Stock page blank" })).status).toBe("QA_FAILED");
    expect((await signOffRelease(tester, { releaseId, verdict: "PASS", notes: "Fixed after reload" })).status).toBe("QA_PASSED");
  });

  it("testers cannot approve; a diverged Live is refused", async () => {
    await expect(goLive(tester, { releaseId })).rejects.toThrow(/devops.release:approve/);
    gh.compareStatus = "diverged";
    await expect(goLive(dev, { releaseId })).rejects.toThrow(/not in REL-0001/);
    gh.compareStatus = "ahead";
  });

  it("go live fast-forwards main to exactly the tested commit and records self-approval", async () => {
    const r = await goLive(dev, { releaseId });
    expect(r).toMatchObject({ status: "GOING_LIVE", previousProductionSha: SHA.live, selfApproved: true });
    expect(gh.calls.at(-1)).toMatchObject({ method: "PATCH", path: "/git/refs/heads/main", body: { sha: SHA.testing, force: false } });

    // Vercel deploys main -> next sync marks the release Live.
    gh.deployments.unshift({ id: 4, sha: SHA.testing, environment: "Production", state: "success", url: "https://app.example" });
    expect((await syncFromGitHub(dev, { force: true })).releasesWentLive).toBe(1);
    const o: any = await getPipelineOverview(dev);
    expect(o.releases[0]).toMatchObject({ release_number: "REL-0001", status: "LIVE", self_approved: true });
    expect(o.timeline.map((t: any) => t.kind)).toEqual(expect.arrayContaining(["release", "signoff", "approval", "live"]));
  });

  it("rollback moves main back to what was live before", async () => {
    await expect(rollbackRelease(tester, { releaseId })).rejects.toThrow(/devops.release:approve/);
    const r = await rollbackRelease(dev, { releaseId });
    expect(r).toEqual({ status: "ROLLED_BACK", restoredSha: SHA.live });
    expect(gh.calls.at(-1)).toMatchObject({ method: "PATCH", path: "/git/refs/heads/main", body: { sha: SHA.live, force: true } });
    await expect(rollbackRelease(dev, { releaseId })).rejects.toThrow(/not live/);
  });

  it("migrations are safe to run from two servers at once", async () => {
    const [a, b] = await Promise.all([runMigrations(), runMigrations()]);
    expect(a.applied).toEqual([]);
    expect(b.applied).toEqual([]);
  });
});
