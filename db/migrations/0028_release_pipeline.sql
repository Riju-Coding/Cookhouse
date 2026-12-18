-- 0028: Release pipeline (Development -> Testing -> Live) backed by real GitHub + Vercel.
--
-- * pipeline_runs / deployments gain the external ids and links needed to mirror GitHub
--   Actions runs and Vercel deployments idempotently.
-- * commit_events: pushes per branch, for the timeline.
-- * releases: one tested version moving from Testing to Live, with its approval and the
--   production commit it replaced (for one-click rollback).
-- * release_signoffs: tester verdicts on a release.
-- * New permission devops.release:test and a QA Tester system role (seeded by the app).

BEGIN;

ALTER TABLE devops.pipeline_runs
    ADD COLUMN external_id   TEXT,
    ADD COLUMN workflow_name TEXT,
    ADD COLUMN run_url       TEXT,
    ADD COLUMN event         TEXT,
    ADD COLUMN started_at    TIMESTAMPTZ,
    ADD COLUMN completed_at  TIMESTAMPTZ;
CREATE UNIQUE INDEX pipeline_runs_external_key ON devops.pipeline_runs (tenant_id, repo_id, external_id)
    WHERE external_id IS NOT NULL;

ALTER TABLE devops.deployments
    ADD COLUMN external_id     TEXT,
    ADD COLUMN source          TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'github')),
    ADD COLUMN branch_name     TEXT,
    ADD COLUMN environment_url TEXT,
    ADD COLUMN log_url         TEXT,
    ADD COLUMN creator_handle  TEXT;
CREATE UNIQUE INDEX deployments_external_key ON devops.deployments (tenant_id, repo_id, external_id)
    WHERE external_id IS NOT NULL;
-- Mirrored Vercel deployments are requested by a person we may not know: allow NULL for them only.
ALTER TABLE devops.deployments ALTER COLUMN requested_by DROP NOT NULL;
ALTER TABLE devops.deployments ADD CONSTRAINT chk_deploy_requester
    CHECK (source = 'github' OR requested_by IS NOT NULL);
ALTER TABLE devops.deployments DROP CONSTRAINT deployments_deploy_status_check;
ALTER TABLE devops.deployments ADD CONSTRAINT deployments_deploy_status_check
    CHECK (deploy_status IN ('PENDING_CAB', 'APPROVED', 'BUILDING', 'DEPLOYED', 'ROLLED_BACK', 'FAILED', 'INACTIVE'));

CREATE TABLE devops.commit_events (
    id            UUID PRIMARY KEY,
    tenant_id     UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    repo_id       UUID NOT NULL REFERENCES devops.repositories(id) ON DELETE CASCADE,
    branch_name   TEXT NOT NULL,
    commit_sha    TEXT NOT NULL,
    message       TEXT NOT NULL,
    author_name   TEXT,
    author_handle TEXT,
    committed_at  TIMESTAMPTZ NOT NULL,
    html_url      TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, repo_id, branch_name, commit_sha)
);
CREATE INDEX commit_events_time ON devops.commit_events (tenant_id, committed_at DESC);

CREATE TABLE devops.releases (
    id                       UUID PRIMARY KEY,
    tenant_id                UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    repo_id                  UUID NOT NULL REFERENCES devops.repositories(id),
    release_number           TEXT NOT NULL,
    title                    TEXT NOT NULL,
    notes                    TEXT,
    commit_sha               TEXT NOT NULL,
    testing_url              TEXT,
    testing_deployment_id    UUID REFERENCES devops.deployments(id),
    status                   TEXT NOT NULL CHECK (status IN (
                                 'IN_TESTING', 'QA_PASSED', 'QA_FAILED', 'GOING_LIVE',
                                 'LIVE', 'ROLLED_BACK', 'CANCELLED')),
    required_signoffs        SMALLINT NOT NULL DEFAULT 1 CHECK (required_signoffs BETWEEN 1 AND 10),
    requested_by             UUID NOT NULL REFERENCES core_iam.users(id),
    approved_by              UUID REFERENCES core_iam.users(id),
    self_approved            BOOLEAN NOT NULL DEFAULT false,
    approved_at              TIMESTAMPTZ,
    previous_production_sha  TEXT,
    production_deployment_id UUID REFERENCES devops.deployments(id),
    live_at                  TIMESTAMPTZ,
    rolled_back_by           UUID REFERENCES core_iam.users(id),
    rolled_back_at           TIMESTAMPTZ,
    change_work_item_id      UUID REFERENCES core_work.work_items(id),
    created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, release_number)
);
CREATE INDEX releases_recent ON devops.releases (tenant_id, created_at DESC);

CREATE TABLE devops.release_signoffs (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    release_id  UUID NOT NULL REFERENCES devops.releases(id) ON DELETE CASCADE,
    tester_id   UUID NOT NULL REFERENCES core_iam.users(id),
    verdict     TEXT NOT NULL CHECK (verdict IN ('PASS', 'FAIL')),
    notes       TEXT,
    checklist   JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (release_id, tester_id)
);

GRANT SELECT, INSERT, UPDATE ON devops.commit_events, devops.releases, devops.release_signoffs TO inhousefm_app;
GRANT DELETE ON devops.release_signoffs TO inhousefm_app;

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['devops.commit_events', 'devops.releases', 'devops.release_signoffs'] LOOP
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format(
            'CREATE POLICY p_0028_tenant_iso ON %s FOR ALL TO inhousefm_app USING (tenant_id = core_platform.current_tenant_id()) WITH CHECK (tenant_id = core_platform.current_tenant_id())',
            tbl
        );
    END LOOP;
END
$$;

INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('devops.release:test', 'devops', 'Test a release on the testing environment and sign it off (pass/fail)', 'STANDARD')
ON CONFLICT (key) DO NOTHING;

COMMIT;
