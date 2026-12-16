-- ============================================================================
-- INhouseFM Migration 0009: Projects, Kanban/Gantt, Timesheets, Comms/Meetings,
-- IT Asset Management (ITAM), Enterprise GRC & Encrypted DevOps Control Plane
-- ============================================================================

BEGIN;

-- 1. Projects, Milestones, Tasks/Dependencies & Timesheets (`PRJ-01`, `PRJ-02`)
CREATE TABLE projects.projects (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    owner_user_id   UUID NOT NULL REFERENCES core_iam.users(id),
    budget_inr      NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (budget_inr >= 0),
    hourly_cost_inr NUMERIC(10,2) NOT NULL DEFAULT 1500 CHECK (hourly_cost_inr >= 0),
    status          TEXT NOT NULL CHECK (status IN ('PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED')) DEFAULT 'ACTIVE',
    start_date      DATE,
    target_end_date DATE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, code)
);

CREATE TABLE projects.tasks (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    project_id          UUID NOT NULL REFERENCES projects.projects(id) ON DELETE CASCADE,
    work_item_id        UUID REFERENCES core_work.work_items(id),
    title               TEXT NOT NULL,
    kanban_column       TEXT NOT NULL CHECK (kanban_column IN ('BACKLOG', 'TODO', 'IN_PROGRESS', 'REVIEW', 'DONE')) DEFAULT 'TODO',
    depends_on_task_id  UUID REFERENCES projects.tasks(id),
    assignee_user_id    UUID REFERENCES core_iam.users(id),
    estimated_hours     NUMERIC(8,2) NOT NULL DEFAULT 0 CHECK (estimated_hours >= 0),
    due_date            DATE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE projects.timesheets (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    project_id          UUID NOT NULL REFERENCES projects.projects(id) ON DELETE CASCADE,
    task_id             UUID REFERENCES projects.tasks(id),
    employee_user_id    UUID NOT NULL REFERENCES core_iam.users(id),
    work_date           DATE NOT NULL,
    hours_logged        NUMERIC(5,2) NOT NULL CHECK (hours_logged > 0 AND hours_logged <= 24),
    billable            BOOLEAN NOT NULL DEFAULT false,
    notes               TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Contextual Collaboration, Meetings & Email/Calendar Bridges (`COM-01`, `COM-02`)
CREATE SCHEMA IF NOT EXISTS comms;
GRANT USAGE ON SCHEMA comms TO inhousefm_app;

CREATE TABLE comms.channels (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    channel_kind    TEXT NOT NULL CHECK (channel_kind IN ('DM', 'DEPARTMENT', 'PROJECT', 'WORK_ITEM')),
    name            TEXT NOT NULL,
    reference_id    UUID,
    created_by      UUID NOT NULL REFERENCES core_iam.users(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE comms.channel_messages (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    channel_id      UUID NOT NULL REFERENCES comms.channels(id) ON DELETE CASCADE,
    sender_user_id  UUID NOT NULL REFERENCES core_iam.users(id),
    body            TEXT NOT NULL,
    mentions        UUID[] NOT NULL DEFAULT '{}',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE comms.calendar_meetings (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    title               TEXT NOT NULL,
    organizer_user_id   UUID NOT NULL REFERENCES core_iam.users(id),
    provider            TEXT NOT NULL CHECK (provider IN ('INHOUSE', 'GOOGLE_WORKSPACE', 'MICROSOFT_365')) DEFAULT 'INHOUSE',
    external_event_id   TEXT,
    starts_at           TIMESTAMPTZ NOT NULL,
    ends_at             TIMESTAMPTZ NOT NULL,
    meeting_notes       TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. IT Asset Management (ITAM) & Enterprise GRC (`AST-01`, `GRC-01`)
CREATE TABLE itam_grc.assets (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    asset_tag           TEXT NOT NULL,
    serial_number       TEXT,
    asset_kind          TEXT NOT NULL CHECK (asset_kind IN ('LAPTOP', 'DESKTOP', 'TABLET', 'QR_SCANNER', 'PRINTER', 'SOFTWARE_LICENSE')),
    model_name          TEXT NOT NULL,
    assigned_to_user_id UUID REFERENCES core_iam.users(id),
    location_id         UUID REFERENCES core_tenancy.org_locations(id),
    warranty_expiry     DATE,
    lifecycle_status    TEXT NOT NULL CHECK (lifecycle_status IN ('IN_STOCK', 'ALLOCATED', 'MAINTENANCE', 'RETIRED')) DEFAULT 'IN_STOCK',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, asset_tag)
);

CREATE TABLE itam_grc.risks_controls (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    framework           TEXT NOT NULL CHECK (framework IN ('ISO27001', 'SOC2', 'DPDP_2023', 'FSSAI', 'INTERNAL')),
    control_code        TEXT NOT NULL,
    title               TEXT NOT NULL,
    severity            TEXT NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
    owner_user_id       UUID REFERENCES core_iam.users(id),
    status              TEXT NOT NULL CHECK (status IN ('OPEN', 'MITIGATED', 'ACCEPTED')) DEFAULT 'OPEN',
    linked_work_item_id UUID REFERENCES core_work.work_items(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, framework, control_code)
);

-- 4. Encrypted Developer & DevOps Control Plane (`DEV-01`..`DEV-03`)
CREATE TABLE devops.developer_profiles (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    user_id         UUID NOT NULL REFERENCES core_iam.users(id),
    squad_name      TEXT NOT NULL,
    github_handle   TEXT,
    gitlab_handle   TEXT,
    primary_stack   TEXT NOT NULL DEFAULT 'TypeScript/PostgreSQL',
    UNIQUE (tenant_id, user_id)
);

CREATE TABLE devops.provider_integrations (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    provider            TEXT NOT NULL CHECK (provider IN ('GITHUB', 'GITLAB', 'JENKINS')),
    base_url            TEXT NOT NULL,
    token_fingerprint   TEXT NOT NULL, -- e.g. 'ghp_...9a1f' (safe masked display only)
    secret_token_enc    BYTEA NOT NULL, -- KMS AES-256-GCM encrypted (never returned in SELECT DTO)
    webhook_secret_enc  BYTEA NOT NULL, -- KMS AES-256-GCM encrypted HMAC key
    is_active           BOOLEAN NOT NULL DEFAULT true,
    created_by          UUID NOT NULL REFERENCES core_iam.users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, provider)
);

CREATE TABLE devops.repositories (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    integration_id  UUID NOT NULL REFERENCES devops.provider_integrations(id),
    provider        TEXT NOT NULL CHECK (provider IN ('GITHUB', 'GITLAB', 'JENKINS')),
    repo_full_name  TEXT NOT NULL, -- e.g. 'inhousefm/core-platform'
    default_branch  TEXT NOT NULL DEFAULT 'main',
    is_private      BOOLEAN NOT NULL DEFAULT true,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, provider, repo_full_name)
);

CREATE TABLE devops.pipeline_runs (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    repo_id             UUID NOT NULL REFERENCES devops.repositories(id) ON DELETE CASCADE,
    branch_name         TEXT NOT NULL,
    commit_sha          TEXT NOT NULL,
    pr_number           INTEGER,
    pr_title            TEXT,
    pr_author_handle    TEXT,
    build_status        TEXT NOT NULL CHECK (build_status IN ('QUEUED', 'RUNNING', 'PASSED', 'FAILED')),
    tests_passed        INTEGER NOT NULL DEFAULT 0,
    tests_failed        INTEGER NOT NULL DEFAULT 0,
    sast_findings       INTEGER NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE devops.deployments (
    id                      UUID PRIMARY KEY,
    tenant_id               UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    repo_id                 UUID NOT NULL REFERENCES devops.repositories(id),
    pipeline_run_id         UUID REFERENCES devops.pipeline_runs(id),
    environment             TEXT NOT NULL CHECK (environment IN ('development', 'staging', 'production')),
    commit_sha              TEXT NOT NULL,
    change_work_item_id     UUID REFERENCES core_work.work_items(id),
    requested_by            UUID NOT NULL REFERENCES core_iam.users(id),
    approved_by             UUID REFERENCES core_iam.users(id),
    deploy_status           TEXT NOT NULL CHECK (deploy_status IN ('PENDING_CAB', 'APPROVED', 'DEPLOYED', 'ROLLED_BACK', 'FAILED')),
    rollback_of_deploy_id   UUID REFERENCES devops.deployments(id),
    linked_incident_id      UUID REFERENCES core_work.work_items(id),
    deployed_at             TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_prod_cab_sod CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

-- 5. Grants & Mandatory FORCE ROW LEVEL SECURITY
GRANT SELECT, INSERT, UPDATE ON
    projects.projects, projects.tasks, projects.timesheets,
    comms.channels, comms.channel_messages, comms.calendar_meetings,
    itam_grc.assets, itam_grc.risks_controls,
    devops.developer_profiles, devops.provider_integrations,
    devops.repositories, devops.pipeline_runs, devops.deployments
TO inhousefm_app;

DO $$
DECLARE
    tbl TEXT;
    s5_tables TEXT[] := ARRAY[
        'projects.projects',
        'projects.tasks',
        'projects.timesheets',
        'comms.channels',
        'comms.channel_messages',
        'comms.calendar_meetings',
        'itam_grc.assets',
        'itam_grc.risks_controls',
        'devops.developer_profiles',
        'devops.provider_integrations',
        'devops.repositories',
        'devops.pipeline_runs',
        'devops.deployments'
    ];
BEGIN
    FOREACH tbl IN ARRAY s5_tables LOOP
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format(
            'CREATE POLICY p_s5b_tenant_iso ON %s FOR ALL TO inhousefm_app USING (tenant_id = core_platform.current_tenant_id()) WITH CHECK (tenant_id = core_platform.current_tenant_id())',
            tbl
        );
    END LOOP;
END
$$;

-- 6. Seed Stage 5B Permissions
INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('projects.work:manage', 'projects', 'Create projects, Kanban/Gantt tasks and approve timesheets', 'STANDARD'),
    ('comms.channel:post', 'comms', 'Post messages, mentions and schedule synced meetings', 'STANDARD'),
    ('itam.asset:manage', 'itam_grc', 'Manage hardware/licence inventory, allocation and return checklists', 'CONFIDENTIAL'),
    ('grc.risk:manage', 'itam_grc', 'Manage compliance controls, risk register and audit CAPAs', 'CONFIDENTIAL'),
    ('devops.vault:manage', 'devops', 'Configure encrypted GitHub/GitLab/Jenkins integrations', 'SYSTEM'),
    ('devops.deploy:request', 'devops', 'Trigger staging deployments and submit production CAB release requests', 'STANDARD'),
    ('devops.release:approve', 'devops', 'Approve Production CAB releases and execute emergency rollbacks (SoD guarded)', 'CONFIDENTIAL')
ON CONFLICT (key) DO NOTHING;

COMMIT;
