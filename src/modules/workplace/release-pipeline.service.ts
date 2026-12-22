/**
 * Release pipeline: Development -> Testing -> Live, driven by the real GitHub repository
 * (branches, GitHub Actions) and Vercel (which deploys every push and reports back to
 * GitHub as "Preview" / "Production" deployments).
 *
 *   feature branch --(Send to testing: merge into TESTING_BRANCH)--> Testing (staging URL,
 *   test database) --(testers sign off)--> QA passed --(Go live: fast-forward
 *   PRODUCTION_BRANCH to the tested commit)--> Vercel production --> Live.
 *   Roll back: move PRODUCTION_BRANCH back to the commit that was live before.
 *
 * GitHub calls never run inside a database transaction.
 */
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { SqlClient, TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import { decryptSecret, uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { runMailEvent } from "@/src/core/notify/mail-center.service";

export const PRODUCTION_BRANCH = "main";
export const TESTING_BRANCH = "staging";

export const PIPELINE_PERMISSIONS = {
  test: "devops.release:test",
  request: "devops.deploy:request",
  approve: "devops.release:approve",
} as const;

function assertAnyPipelinePermission(ctx: TenantContext): void {
  if (!Object.values(PIPELINE_PERMISSIONS).some((p) => ctx.permissions.has(p))) {
    throw new ForbiddenError("You do not have access to the release pipeline.", "MISSING_PERMISSION");
  }
}

// ─── GitHub access ──────────────────────────────────────────────────────────

interface GitHubConfig {
  repoId: string;
  repoFullName: string;
  apiBase: string;
  token: string;
}

export type GitHubFetch = (url: string, init: RequestInit) => Promise<Response>;
let githubFetch: GitHubFetch = (url, init) => fetch(url, init);
/** Tests replace the transport; production uses global fetch. */
export function setGitHubFetchForTest(fn: GitHubFetch | null): void {
  githubFetch = fn ?? ((url, init) => fetch(url, init));
}

async function loadGitHubConfig(tx: SqlClient): Promise<GitHubConfig | null> {
  const res = await tx.query<{ repo_id: string; repo_full_name: string; base_url: string; secret_token_enc: Buffer }>(
    `SELECT r.id AS repo_id, r.repo_full_name, i.base_url, i.secret_token_enc
     FROM devops.repositories r
     JOIN devops.provider_integrations i ON i.id = r.integration_id
     WHERE r.provider = 'GITHUB' AND i.is_active = true
     ORDER BY r.created_at
     LIMIT 1`
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    repoId: row.repo_id,
    repoFullName: row.repo_full_name,
    apiBase: row.base_url.replace(/\/+$/, ""),
    token: decryptSecret(row.secret_token_enc),
  };
}

async function requireGitHubConfig(ctx: TenantContext): Promise<GitHubConfig> {
  const cfg = await withTenantTx(ctx, (tx) => loadGitHubConfig(tx));
  if (!cfg) {
    throw new ValidationError("Connect GitHub first: add a GitHub integration and register the repository.");
  }
  return cfg;
}

class GitHubApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function gh<T = any>(cfg: GitHubConfig, method: string, path: string, body?: unknown): Promise<T> {
  const res = await githubFetch(`${cfg.apiBase}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "inhousefm-release-pipeline",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const json = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    throw new GitHubApiError(res.status, json?.message ?? `GitHub returned HTTP ${res.status}`);
  }
  return json as T;
}

const repoPath = (cfg: GitHubConfig) => `/repos/${cfg.repoFullName}`;

// ─── Sync: mirror GitHub + Vercel state into the database ──────────────────

const lastSyncByTenant = new Map<string, number>();
const SYNC_MIN_INTERVAL_MS = 60_000;

function mapDeploymentState(state: string | undefined): string {
  switch (state) {
    case "success":
      return "DEPLOYED";
    case "failure":
    case "error":
      return "FAILED";
    case "inactive":
      return "INACTIVE";
    default:
      return "BUILDING"; // pending, queued, in_progress, or no status yet
  }
}

function mapRunStatus(status: string, conclusion: string | null): string {
  if (status !== "completed") return status === "queued" ? "QUEUED" : "RUNNING";
  return conclusion === "success" ? "PASSED" : "FAILED";
}

export interface SyncResult {
  skipped: boolean;
  commits: number;
  runs: number;
  deployments: number;
  releasesWentLive: number;
}

export async function syncFromGitHub(ctx: TenantContext, opts: { force?: boolean } = {}): Promise<SyncResult> {
  assertAnyPipelinePermission(ctx);
  const last = lastSyncByTenant.get(ctx.tenantId) ?? 0;
  if (!opts.force && Date.now() - last < SYNC_MIN_INTERVAL_MS) {
    return { skipped: true, commits: 0, runs: 0, deployments: 0, releasesWentLive: 0 };
  }
  const cfg = await requireGitHubConfig(ctx);
  lastSyncByTenant.set(ctx.tenantId, Date.now());

  // 1. Read from GitHub (no transaction open).
  const branches = await gh<any[]>(cfg, "GET", `${repoPath(cfg)}/branches?per_page=100`);
  const branchNames = branches.map((b) => b.name as string);
  const tracked = [PRODUCTION_BRANCH, TESTING_BRANCH].filter((b) => branchNames.includes(b));
  const commitLists = await Promise.all(
    tracked.map(async (branch) => ({
      branch,
      commits: await gh<any[]>(cfg, "GET", `${repoPath(cfg)}/commits?sha=${encodeURIComponent(branch)}&per_page=40`),
    }))
  );
  // Other branches: only their latest commit (shown under Development).
  const others = branches.filter((b) => !tracked.includes(b.name)).slice(0, 15);
  const otherHeads = await Promise.all(
    others.map(async (b) => ({
      branch: b.name as string,
      commits: [await gh<any>(cfg, "GET", `${repoPath(cfg)}/commits/${b.commit.sha}`)],
    }))
  );
  const runs = (await gh<any>(cfg, "GET", `${repoPath(cfg)}/actions/runs?per_page=30`))?.workflow_runs ?? [];
  const deployments = await gh<any[]>(cfg, "GET", `${repoPath(cfg)}/deployments?per_page=25`);
  const statuses = await Promise.all(
    deployments.map(async (d) => {
      const s = await gh<any[]>(cfg, "GET", `${repoPath(cfg)}/deployments/${d.id}/statuses?per_page=1`);
      return s?.[0] ?? null;
    })
  );

  // Vercel's GitHub deployments carry only a commit, not the branch. A preview counts as a
  // Testing deploy only if the testing branch actually pointed at that commit: its current
  // head plus every head in the branch's push history. Being somewhere in its history is not
  // enough: older commits of a branch sent to testing were previews of that branch.
  const testingShas = new Set<string>();
  const testingHead = branches.find((b) => b.name === TESTING_BRANCH)?.commit?.sha as string | undefined;
  if (testingHead) testingShas.add(testingHead);
  if (testingHead) {
    try {
      const activity = await gh<any[]>(
        cfg,
        "GET",
        `${repoPath(cfg)}/activity?ref=${encodeURIComponent(`refs/heads/${TESTING_BRANCH}`)}&per_page=100`
      );
      for (const a of activity ?? []) {
        if (typeof a?.after === "string" && !/^0+$/.test(a.after)) testingShas.add(a.after);
      }
    } catch {
      // Older GitHub Enterprise has no activity API: the current head alone is still right.
    }
  }

  // 2. Write everything in one transaction.
  return withTenantTx(ctx, async (tx) => {
    let commitCount = 0;
    for (const { branch, commits } of [...commitLists, ...otherHeads]) {
      for (const c of commits) {
        const r = await tx.query(
          `INSERT INTO devops.commit_events (id, tenant_id, repo_id, branch_name, commit_sha, message, author_name,
             author_handle, committed_at, html_url)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (tenant_id, repo_id, branch_name, commit_sha) DO NOTHING`,
          [
            uuidv7(),
            ctx.tenantId,
            cfg.repoId,
            branch,
            c.sha,
            String(c.commit?.message ?? "").slice(0, 2000),
            c.commit?.author?.name ?? null,
            c.author?.login ?? null,
            c.commit?.committer?.date ?? c.commit?.author?.date ?? new Date().toISOString(),
            c.html_url ?? null,
          ]
        );
        commitCount += r.rowCount ?? 0;
      }
    }

    for (const run of runs) {
      await tx.query(
        `INSERT INTO devops.pipeline_runs (id, tenant_id, repo_id, branch_name, commit_sha, pr_number, pr_title,
           pr_author_handle, build_status, external_id, workflow_name, run_url, event, started_at, completed_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $14)
         ON CONFLICT (tenant_id, repo_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET
           build_status = EXCLUDED.build_status, completed_at = EXCLUDED.completed_at`,
        [
          uuidv7(),
          ctx.tenantId,
          cfg.repoId,
          run.head_branch ?? "",
          run.head_sha,
          run.pull_requests?.[0]?.number ?? null,
          String(run.display_title ?? run.name ?? "").slice(0, 300),
          run.actor?.login ?? null,
          mapRunStatus(run.status, run.conclusion),
          String(run.id),
          run.name ?? null,
          run.html_url ?? null,
          run.event ?? null,
          run.run_started_at ?? run.created_at,
          run.status === "completed" ? run.updated_at : null,
        ]
      );
    }

    for (let i = 0; i < deployments.length; i++) {
      const d = deployments[i];
      const s = statuses[i];
      const isProduction = String(d.environment).toLowerCase().startsWith("production");
      const environment = isProduction ? "production" : testingShas.has(d.sha) ? "staging" : "development";
      const branch = isProduction
        ? PRODUCTION_BRANCH
        : testingShas.has(d.sha)
          ? TESTING_BRANCH
          : (otherHeads.find((o) => o.commits[0]?.sha === d.sha)?.branch ?? null);
      const status = mapDeploymentState(s?.state);
      await tx.query(
        `INSERT INTO devops.deployments (id, tenant_id, repo_id, environment, commit_sha, deploy_status, source,
           external_id, branch_name, environment_url, log_url, creator_handle, deployed_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'github', $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (tenant_id, repo_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET
           environment = EXCLUDED.environment, deploy_status = EXCLUDED.deploy_status,
           branch_name = CASE WHEN EXCLUDED.environment = devops.deployments.environment
                              THEN COALESCE(EXCLUDED.branch_name, devops.deployments.branch_name)
                              ELSE EXCLUDED.branch_name END,
           environment_url = EXCLUDED.environment_url, log_url = EXCLUDED.log_url, deployed_at = EXCLUDED.deployed_at`,
        [
          uuidv7(),
          ctx.tenantId,
          cfg.repoId,
          environment,
          d.sha,
          status,
          String(d.id),
          branch,
          s?.environment_url ?? s?.target_url ?? null,
          s?.log_url ?? null,
          d.creator?.login ?? null,
          status === "DEPLOYED" ? (s?.created_at ?? d.created_at) : null,
          d.created_at,
        ]
      );
    }

    // 3. Releases waiting to go live become Live once Vercel has deployed their commit.
    const live = await tx.query<{ id: string; release_number: string; dep_id: string; deployed_at: string }>(
      `SELECT r.id, r.release_number, d.id AS dep_id, d.deployed_at
       FROM devops.releases r
       JOIN devops.deployments d ON d.commit_sha = r.commit_sha AND d.environment = 'production'
                                AND d.deploy_status = 'DEPLOYED'
       WHERE r.status = 'GOING_LIVE'`
    );
    for (const row of live.rows) {
      await tx.query(
        `UPDATE devops.releases SET status = 'LIVE', production_deployment_id = $2, live_at = $3, updated_at = now()
         WHERE id = $1`,
        [row.id, row.dep_id, row.deployed_at]
      );
      await recordAuditInTx(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "devops.release_live",
        resourceType: "release",
        resourceId: row.id,
        diff: { releaseNumber: row.release_number },
      });
    }
    return {
      skipped: false,
      commits: commitCount,
      runs: runs.length,
      deployments: deployments.length,
      releasesWentLive: live.rowCount ?? 0,
    };
  });
}

// ─── Overview + timeline ────────────────────────────────────────────────────

export interface TimelineItem {
  at: string;
  kind: "commit" | "ci" | "deploy" | "release" | "signoff" | "approval" | "live" | "rollback";
  environment?: "development" | "staging" | "production";
  title: string;
  detail?: string;
  status?: string;
  url?: string | null;
  sha?: string;
  actor?: string | null;
}

export async function getPipelineOverview(ctx: TenantContext) {
  assertAnyPipelinePermission(ctx);
  return withTenantTx(ctx, async (tx) => {
    const repo = await tx.query<{ id: string; repo_full_name: string }>(
      `SELECT r.id, r.repo_full_name FROM devops.repositories r
       JOIN devops.provider_integrations i ON i.id = r.integration_id
       WHERE r.provider = 'GITHUB' AND i.is_active = true ORDER BY r.created_at LIMIT 1`
    );
    const can = {
      test: ctx.permissions.has(PIPELINE_PERMISSIONS.test),
      request: ctx.permissions.has(PIPELINE_PERMISSIONS.request),
      approve: ctx.permissions.has(PIPELINE_PERMISSIONS.approve),
    };
    if (!repo.rows[0]) {
      return { configured: false as const, can, branches: { production: PRODUCTION_BRANCH, testing: TESTING_BRANCH } };
    }

    const latestDeploy = async (environment: string) =>
      (
        await tx.query(
          `SELECT id, commit_sha, deploy_status, environment_url, branch_name, deployed_at, created_at
           FROM devops.deployments WHERE environment = $1 AND source = 'github'
           ORDER BY (deploy_status = 'DEPLOYED') DESC, created_at DESC LIMIT 1`,
          [environment]
        )
      ).rows[0] ?? null;

    const headOf = async (branch: string) =>
      (
        await tx.query<{ commit_sha: string; message: string; author_name: string | null; author_handle: string | null; committed_at: string; html_url: string | null }>(
          `SELECT commit_sha, message, author_name, author_handle, committed_at, html_url
           FROM devops.commit_events WHERE branch_name = $1 ORDER BY committed_at DESC LIMIT 1`,
          [branch]
        )
      ).rows[0] ?? null;

    const ciFor = async (sha: string | undefined) =>
      sha
        ? ((
            await tx.query(
              `SELECT build_status, run_url, workflow_name, completed_at FROM devops.pipeline_runs
               WHERE commit_sha = $1 ORDER BY created_at DESC LIMIT 1`,
              [sha]
            )
          ).rows[0] ?? null)
        : null;

    const devBranches = (
      await tx.query(
        `SELECT DISTINCT ON (branch_name) branch_name, commit_sha, message, author_name, committed_at, html_url
         FROM devops.commit_events WHERE branch_name NOT IN ($1, $2)
         ORDER BY branch_name, committed_at DESC`,
        [PRODUCTION_BRANCH, TESTING_BRANCH]
      )
    ).rows.sort((a: any, b: any) => String(b.committed_at).localeCompare(String(a.committed_at)));

    const productionHead = await headOf(PRODUCTION_BRANCH);
    const testingHead = await headOf(TESTING_BRANCH);
    const production = { head: productionHead, deployment: await latestDeploy("production"), ci: await ciFor(productionHead?.commit_sha) };
    const testing = { head: testingHead, deployment: await latestDeploy("staging"), ci: await ciFor(testingHead?.commit_sha) };
    const development = await Promise.all(
      devBranches.slice(0, 10).map(async (b: any) => ({ ...b, ci: await ciFor(b.commit_sha) }))
    );

    const releases = (
      await tx.query(
        `SELECT r.*, ru.full_name AS requested_by_name, au.full_name AS approved_by_name,
                w.ticket_number AS change_ticket,
                COALESCE((SELECT json_agg(json_build_object('tester', u.full_name, 'verdict', s.verdict,
                   'notes', s.notes, 'at', s.created_at, 'testerId', s.tester_id) ORDER BY s.created_at)
                 FROM devops.release_signoffs s JOIN core_iam.users u ON u.id = s.tester_id
                 WHERE s.release_id = r.id), '[]'::json) AS signoffs
         FROM devops.releases r
         JOIN core_iam.users ru ON ru.id = r.requested_by
         LEFT JOIN core_iam.users au ON au.id = r.approved_by
         LEFT JOIN core_work.work_items w ON w.id = r.change_work_item_id
         ORDER BY r.created_at DESC LIMIT 20`
      )
    ).rows;

    const timeline = await buildTimeline(tx);
    return {
      configured: true as const,
      can,
      repo: repo.rows[0].repo_full_name,
      branches: { production: PRODUCTION_BRANCH, testing: TESTING_BRANCH },
      production,
      testing,
      development,
      releases,
      timeline,
      lastSyncedAt: lastSyncByTenant.get(ctx.tenantId) ?? null,
    };
  });
}

async function buildTimeline(tx: SqlClient, limit = 120): Promise<TimelineItem[]> {
  const items: TimelineItem[] = [];
  const commits = await tx.query<any>(
    `SELECT DISTINCT ON (commit_sha) commit_sha, branch_name, message, author_name, author_handle, committed_at, html_url
     FROM devops.commit_events
     ORDER BY commit_sha, (branch_name = $1) DESC, (branch_name = $2) DESC, committed_at DESC`,
    [PRODUCTION_BRANCH, TESTING_BRANCH]
  );
  for (const c of commits.rows) {
    items.push({
      at: new Date(c.committed_at).toISOString(),
      kind: "commit",
      environment: c.branch_name === PRODUCTION_BRANCH ? "production" : c.branch_name === TESTING_BRANCH ? "staging" : "development",
      title: String(c.message).split("\n")[0],
      detail: `${c.branch_name} · ${c.author_name ?? c.author_handle ?? "unknown"}`,
      url: c.html_url,
      sha: c.commit_sha,
      actor: c.author_name ?? c.author_handle,
    });
  }
  const runs = await tx.query<any>(
    `SELECT branch_name, commit_sha, build_status, workflow_name, run_url, pr_title, pr_author_handle,
            COALESCE(completed_at, started_at, created_at) AS at
     FROM devops.pipeline_runs ORDER BY created_at DESC LIMIT 60`
  );
  for (const r of runs.rows) {
    items.push({
      at: new Date(r.at).toISOString(),
      kind: "ci",
      title: `${r.workflow_name ?? "CI"}: ${r.build_status}`,
      detail: `${r.branch_name} · ${r.pr_title ?? ""}`.trim(),
      status: r.build_status,
      url: r.run_url,
      sha: r.commit_sha,
      actor: r.pr_author_handle,
    });
  }
  const deps = await tx.query<any>(
    `SELECT environment, commit_sha, deploy_status, environment_url, branch_name, creator_handle,
            COALESCE(deployed_at, created_at) AS at
     FROM devops.deployments WHERE source = 'github' ORDER BY created_at DESC LIMIT 60`
  );
  for (const d of deps.rows) {
    const where = d.environment === "production" ? "Live" : d.environment === "staging" ? "Testing" : "Preview";
    items.push({
      at: new Date(d.at).toISOString(),
      kind: "deploy",
      environment: d.environment,
      title: `Deployed to ${where}${d.branch_name ? ` (${d.branch_name})` : ""}`,
      status: d.deploy_status,
      url: d.environment_url,
      sha: d.commit_sha,
      actor: d.creator_handle,
    });
  }
  const rel = await tx.query<any>(
    `SELECT r.release_number, r.title, r.commit_sha, r.created_at, r.approved_at, r.live_at, r.rolled_back_at,
            r.self_approved, ru.full_name AS requester, au.full_name AS approver, bu.full_name AS rolled_back_by_name
     FROM devops.releases r
     JOIN core_iam.users ru ON ru.id = r.requested_by
     LEFT JOIN core_iam.users au ON au.id = r.approved_by
     LEFT JOIN core_iam.users bu ON bu.id = r.rolled_back_by
     ORDER BY r.created_at DESC LIMIT 40`
  );
  for (const r of rel.rows) {
    items.push({ at: new Date(r.created_at).toISOString(), kind: "release", environment: "staging", title: `${r.release_number} sent to testers: ${r.title}`, sha: r.commit_sha, actor: r.requester });
    if (r.approved_at) {
      items.push({
        at: new Date(r.approved_at).toISOString(),
        kind: "approval",
        environment: "production",
        title: `${r.release_number} approved for Live${r.self_approved ? " (self-approved)" : ""}`,
        sha: r.commit_sha,
        actor: r.approver,
      });
    }
    if (r.live_at) {
      items.push({ at: new Date(r.live_at).toISOString(), kind: "live", environment: "production", title: `${r.release_number} is Live`, sha: r.commit_sha });
    }
    if (r.rolled_back_at) {
      items.push({ at: new Date(r.rolled_back_at).toISOString(), kind: "rollback", environment: "production", title: `${r.release_number} rolled back`, sha: r.commit_sha, actor: r.rolled_back_by_name });
    }
  }
  const signoffs = await tx.query<any>(
    `SELECT s.verdict, s.notes, s.created_at, u.full_name, r.release_number, r.commit_sha
     FROM devops.release_signoffs s JOIN devops.releases r ON r.id = s.release_id
     JOIN core_iam.users u ON u.id = s.tester_id ORDER BY s.created_at DESC LIMIT 60`
  );
  for (const s of signoffs.rows) {
    items.push({
      at: new Date(s.created_at).toISOString(),
      kind: "signoff",
      environment: "staging",
      title: `${s.release_number} ${s.verdict === "PASS" ? "passed" : "failed"} testing`,
      detail: s.notes ?? undefined,
      status: s.verdict,
      sha: s.commit_sha,
      actor: s.full_name,
    });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

// ─── Actions ────────────────────────────────────────────────────────────────

/** Merge a development branch into the testing branch (Vercel then redeploys Testing). */
export async function sendBranchToTesting(ctx: TenantContext, input: { branch: string }) {
  authorize(ctx, PIPELINE_PERMISSIONS.request);
  const branch = input.branch.trim();
  if (!branch || branch === TESTING_BRANCH || branch === PRODUCTION_BRANCH) {
    throw new ValidationError("Pick a development branch to send to testing.");
  }
  const cfg = await requireGitHubConfig(ctx);
  let result: any;
  try {
    result = await gh(cfg, "POST", `${repoPath(cfg)}/merges`, {
      base: TESTING_BRANCH,
      head: branch,
      commit_message: `Send ${branch} to testing`,
    });
  } catch (err) {
    if (err instanceof GitHubApiError && err.status === 409) {
      throw new ConflictError(`${branch} conflicts with ${TESTING_BRANCH}. Resolve the conflict in the branch first.`);
    }
    if (err instanceof GitHubApiError && err.status === 404) {
      throw new NotFoundError(`Branch ${branch} or ${TESTING_BRANCH} was not found on GitHub.`);
    }
    throw err;
  }
  lastSyncByTenant.delete(ctx.tenantId);
  await withTenantTx(ctx, (tx) =>
    recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "devops.sent_to_testing",
      resourceType: "repository",
      resourceId: cfg.repoId,
      diff: { branch, mergeCommit: result?.sha ?? null, alreadyIncluded: !result },
    })
  );
  return { merged: Boolean(result), mergeCommitSha: result?.sha ?? null };
}

/** Freeze what is on Testing now as a numbered release and ask testers to check it. */
export async function startTestingRound(
  ctx: TenantContext,
  input: { title: string; notes?: string; requiredSignoffs?: number }
) {
  authorize(ctx, PIPELINE_PERMISSIONS.request);
  const title = input.title.trim();
  if (title.length < 3) throw new ValidationError("Give the release a short title (what changed).");
  const required = Math.min(10, Math.max(1, Math.round(input.requiredSignoffs ?? 1)));

  // Read Vercel's latest state first, then make sure Testing already runs what the testing
  // branch points at now. Right after "Send to testing" it still runs the previous build,
  // and a round started then would freeze (and later ship) that older commit.
  await syncFromGitHub(ctx, { force: true });
  const cfgForHead = await requireGitHubConfig(ctx);
  const testingHead = (await gh<any>(cfgForHead, "GET", `${repoPath(cfgForHead)}/branches/${encodeURIComponent(TESTING_BRANCH)}`))
    ?.commit?.sha as string | undefined;

  const round = await withTenantTx(ctx, async (tx) => {
    const cfg = await loadGitHubConfig(tx);
    if (!cfg) throw new ValidationError("Connect GitHub first.");
    if (testingHead) {
      const building = (
        await tx.query<{ deploy_status: string }>(
          `SELECT deploy_status FROM devops.deployments
           WHERE environment = 'staging' AND source = 'github' AND commit_sha = $1
           ORDER BY created_at DESC LIMIT 1`,
          [testingHead]
        )
      ).rows[0];
      if (building?.deploy_status !== "DEPLOYED") {
        throw new ConflictError(
          building?.deploy_status === "FAILED"
            ? `The Testing deploy of ${testingHead.slice(0, 7)} failed on Vercel. Fix it and send the branch again.`
            : `Testing is still deploying ${testingHead.slice(0, 7)}. Wait for Vercel to finish (2-3 minutes), then start the round.`,
          "TESTING_NOT_READY"
        );
      }
    }
    const testing = (
      await tx.query<{ id: string; commit_sha: string; environment_url: string | null }>(
        `SELECT id, commit_sha, environment_url FROM devops.deployments
         WHERE environment = 'staging' AND source = 'github' AND deploy_status = 'DEPLOYED'
           AND ($1::text IS NULL OR commit_sha = $1)
         ORDER BY created_at DESC LIMIT 1`,
        [testingHead ?? null]
      )
    ).rows[0];
    if (!testing) {
      throw new ConflictError("Nothing is deployed on Testing yet. Send a branch to testing and wait for Vercel.");
    }

    // A newer round supersedes any open one.
    await tx.query(
      `UPDATE devops.releases SET status = 'CANCELLED', updated_at = now()
       WHERE status IN ('IN_TESTING', 'QA_PASSED', 'QA_FAILED')`
    );

    const n = Number((await tx.query<{ n: string }>("SELECT count(*) AS n FROM devops.releases")).rows[0].n) + 1;
    const releaseNumber = `REL-${String(n).padStart(4, "0")}`;
    const workId = uuidv7();
    await tx.query(
      `INSERT INTO core_work.work_items (id, tenant_id, work_type, ticket_number, title, description, status,
         priority, requester_user_id, extension_data)
       VALUES ($1, $2, 'CHANGE_REQUEST', $3, $4, $5, 'IN_TESTING', 2, $6, $7::jsonb)`,
      [
        workId,
        ctx.tenantId,
        releaseNumber,
        `Release ${releaseNumber}: ${title}`,
        input.notes ?? null,
        ctx.userId,
        JSON.stringify({ kind: "release", commitSha: testing.commit_sha, testingUrl: testing.environment_url }),
      ]
    );
    // Shows the release in the Tickets tab next to other IT changes.
    await tx.query(
      `INSERT INTO itsm.ticket_details (work_item_id, tenant_id, desk_domain, category, impact, urgency, change_risk)
       VALUES ($1, $2, 'IT', 'Release', 2, 2, 'MEDIUM')`,
      [workId, ctx.tenantId]
    );
    const id = uuidv7();
    await tx.query(
      `INSERT INTO devops.releases (id, tenant_id, repo_id, release_number, title, notes, commit_sha, testing_url,
         testing_deployment_id, status, required_signoffs, requested_by, change_work_item_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'IN_TESTING', $10, $11, $12)`,
      [
        id,
        ctx.tenantId,
        cfg.repoId,
        releaseNumber,
        title,
        input.notes ?? null,
        testing.commit_sha,
        testing.environment_url,
        testing.id,
        required,
        ctx.userId,
        workId,
      ]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "devops.release_testing_started",
      resourceType: "release",
      resourceId: id,
      diff: { releaseNumber, commitSha: testing.commit_sha, requiredSignoffs: required },
    });
    return { releaseId: id, releaseNumber, commitSha: testing.commit_sha, testingUrl: testing.environment_url };
  });
  // After the commit: an approved "testing round started" automation emails the testers.
  await runMailEvent({ type: "TESTING_ROUND_STARTED", releaseId: round.releaseId });
  return round;
}

/** A tester's verdict. One verdict per tester per release; a new verdict replaces theirs. */
export async function signOffRelease(
  ctx: TenantContext,
  input: { releaseId: string; verdict: "PASS" | "FAIL"; notes?: string; checklist?: Array<{ item: string; ok: boolean }> }
) {
  authorize(ctx, PIPELINE_PERMISSIONS.test);
  if (input.verdict === "FAIL" && !input.notes?.trim()) {
    throw new ValidationError("Say what failed so the developer can fix it.");
  }
  return withTenantTx(ctx, async (tx) => {
    const rel = (
      await tx.query<{ id: string; status: string; required_signoffs: number; release_number: string; change_work_item_id: string | null }>(
        "SELECT id, status, required_signoffs, release_number, change_work_item_id FROM devops.releases WHERE id = $1 FOR UPDATE",
        [input.releaseId]
      )
    ).rows[0];
    if (!rel) throw new NotFoundError("Release not found.");
    if (!["IN_TESTING", "QA_PASSED", "QA_FAILED"].includes(rel.status)) {
      throw new ConflictError(`${rel.release_number} is no longer in testing.`);
    }
    await tx.query(
      `INSERT INTO devops.release_signoffs (id, tenant_id, release_id, tester_id, verdict, notes, checklist)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (release_id, tester_id) DO UPDATE SET verdict = EXCLUDED.verdict, notes = EXCLUDED.notes,
         checklist = EXCLUDED.checklist, created_at = now()`,
      [uuidv7(), ctx.tenantId, rel.id, ctx.userId, input.verdict, input.notes?.trim() || null, JSON.stringify(input.checklist ?? [])]
    );
    const tally = (
      await tx.query<{ pass: string; fail: string }>(
        `SELECT count(*) FILTER (WHERE verdict = 'PASS') AS pass, count(*) FILTER (WHERE verdict = 'FAIL') AS fail
         FROM devops.release_signoffs WHERE release_id = $1`,
        [rel.id]
      )
    ).rows[0];
    const status =
      Number(tally.fail) > 0 ? "QA_FAILED" : Number(tally.pass) >= rel.required_signoffs ? "QA_PASSED" : "IN_TESTING";
    await tx.query("UPDATE devops.releases SET status = $2, updated_at = now() WHERE id = $1", [rel.id, status]);
    if (rel.change_work_item_id) {
      await tx.query("UPDATE core_work.work_items SET status = $2, updated_at = now() WHERE id = $1", [
        rel.change_work_item_id,
        status,
      ]);
    }
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "devops.release_signoff",
      resourceType: "release",
      resourceId: rel.id,
      diff: { verdict: input.verdict, status },
    });
    return { status, pass: Number(tally.pass), fail: Number(tally.fail), required: rel.required_signoffs };
  });
}

/** Put a tested release live: fast-forward the production branch to exactly the tested commit. */
export async function goLive(ctx: TenantContext, input: { releaseId: string }) {
  authorize(ctx, PIPELINE_PERMISSIONS.approve);
  const rel = await withTenantTx(ctx, async (tx) =>
    (
      await tx.query<{ id: string; status: string; commit_sha: string; release_number: string; requested_by: string }>(
        "SELECT id, status, commit_sha, release_number, requested_by FROM devops.releases WHERE id = $1",
        [input.releaseId]
      )
    ).rows[0]
  );
  if (!rel) throw new NotFoundError("Release not found.");
  if (rel.status !== "QA_PASSED") {
    throw new ConflictError(`${rel.release_number} must pass testing before it can go live (now: ${rel.status}).`);
  }

  const cfg = await requireGitHubConfig(ctx);
  const prodRef = await gh<any>(cfg, "GET", `${repoPath(cfg)}/git/ref/heads/${PRODUCTION_BRANCH}`);
  const previousSha: string = prodRef.object.sha;
  const cmp = await gh<any>(cfg, "GET", `${repoPath(cfg)}/compare/${previousSha}...${rel.commit_sha}`);
  if (cmp.status !== "ahead" && cmp.status !== "identical") {
    throw new ConflictError(
      `Live has ${cmp.behind_by} change(s) that are not in ${rel.release_number}. Bring ${PRODUCTION_BRANCH} into ${TESTING_BRANCH}, test again, then go live.`
    );
  }
  if (cmp.status === "ahead") {
    await gh(cfg, "PATCH", `${repoPath(cfg)}/git/refs/heads/${PRODUCTION_BRANCH}`, { sha: rel.commit_sha, force: false });
  }
  lastSyncByTenant.delete(ctx.tenantId);

  return withTenantTx(ctx, async (tx) => {
    const selfApproved = rel.requested_by === ctx.userId;
    await tx.query(
      `UPDATE devops.releases SET status = 'GOING_LIVE', approved_by = $2, approved_at = now(), self_approved = $3,
         previous_production_sha = $4, updated_at = now()
       WHERE id = $1`,
      [rel.id, ctx.userId, selfApproved, previousSha]
    );
    await tx.query(
      `UPDATE core_work.work_items SET status = 'GOING_LIVE', updated_at = now()
       WHERE id = (SELECT change_work_item_id FROM devops.releases WHERE id = $1)`,
      [rel.id]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "devops.release_approved_live",
      resourceType: "release",
      resourceId: rel.id,
      diff: { releaseNumber: rel.release_number, commitSha: rel.commit_sha, previousProductionSha: previousSha, selfApproved },
    });
    return { status: "GOING_LIVE" as const, previousProductionSha: previousSha, selfApproved, alreadyLive: cmp.status === "identical" };
  });
}

/** Undo a release: move the production branch back to what was live before it. */
export async function rollbackRelease(ctx: TenantContext, input: { releaseId: string }) {
  authorize(ctx, PIPELINE_PERMISSIONS.approve);
  const rel = await withTenantTx(ctx, async (tx) =>
    (
      await tx.query<{ id: string; status: string; release_number: string; previous_production_sha: string | null }>(
        "SELECT id, status, release_number, previous_production_sha FROM devops.releases WHERE id = $1",
        [input.releaseId]
      )
    ).rows[0]
  );
  if (!rel) throw new NotFoundError("Release not found.");
  if (!["GOING_LIVE", "LIVE"].includes(rel.status) || !rel.previous_production_sha) {
    throw new ConflictError(`${rel.release_number} is not live, so there is nothing to roll back.`);
  }
  const cfg = await requireGitHubConfig(ctx);
  await gh(cfg, "PATCH", `${repoPath(cfg)}/git/refs/heads/${PRODUCTION_BRANCH}`, {
    sha: rel.previous_production_sha,
    force: true,
  });
  lastSyncByTenant.delete(ctx.tenantId);

  return withTenantTx(ctx, async (tx) => {
    await tx.query(
      `UPDATE devops.releases SET status = 'ROLLED_BACK', rolled_back_by = $2, rolled_back_at = now(), updated_at = now()
       WHERE id = $1`,
      [rel.id, ctx.userId]
    );
    await tx.query(
      `UPDATE core_work.work_items SET status = 'ROLLED_BACK', updated_at = now()
       WHERE id = (SELECT change_work_item_id FROM devops.releases WHERE id = $1)`,
      [rel.id]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "devops.release_rolled_back",
      resourceType: "release",
      resourceId: rel.id,
      diff: { releaseNumber: rel.release_number, restoredSha: rel.previous_production_sha },
    });
    return { status: "ROLLED_BACK" as const, restoredSha: rel.previous_production_sha };
  });
}
