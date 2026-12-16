-- ============================================================================
-- INhouseFM Migration 0023: Phase 5 Legacy Compliances, Fleet, Tickets,
-- Tasks, Reminders, Rewards, Live Notifications, Recruitment & AI Training
-- ============================================================================

BEGIN;

-- ─── 1. Compliances & Fleet (`itam_grc`) ───────────────────────────────────────

CREATE TABLE IF NOT EXISTS itam_grc.legacy_compliance_forms (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    vendor_id       TEXT NOT NULL DEFAULT '',
    company_id      TEXT NOT NULL DEFAULT '',
    building_id     TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS itam_grc.legacy_compliance_sub_forms (
    legacy_fs_id    TEXT PRIMARY KEY,
    form_id         TEXT NOT NULL DEFAULT '',
    sort_order      INTEGER NOT NULL DEFAULT 0,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_comp_sub_forms_form
    ON itam_grc.legacy_compliance_sub_forms (form_id, sort_order);

CREATE TABLE IF NOT EXISTS itam_grc.legacy_compliance_templates (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    template_type   TEXT NOT NULL DEFAULT '',
    vendor_id       TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS itam_grc.legacy_compliance_template_fields (
    legacy_fs_id    TEXT PRIMARY KEY,
    template_id     TEXT NOT NULL DEFAULT '',
    sort_order      INTEGER NOT NULL DEFAULT 0,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_comp_tpl_fields_tpl
    ON itam_grc.legacy_compliance_template_fields (template_id, sort_order);

CREATE TABLE IF NOT EXISTS itam_grc.legacy_compliance_records (
    legacy_fs_id    TEXT PRIMARY KEY,
    vendor_id       TEXT NOT NULL DEFAULT '',
    company_id      TEXT NOT NULL DEFAULT '',
    building_id     TEXT NOT NULL DEFAULT '',
    template_id     TEXT NOT NULL DEFAULT '',
    record_date     TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'submitted',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_comp_records_lookup
    ON itam_grc.legacy_compliance_records (record_date DESC, company_id, building_id);

CREATE TABLE IF NOT EXISTS itam_grc.legacy_vendor_compliance_templates (
    legacy_fs_id    TEXT PRIMARY KEY,
    vendor_id       TEXT NOT NULL DEFAULT '',
    category        TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS itam_grc.legacy_vehicles (
    legacy_fs_id    TEXT PRIMARY KEY,
    vehicle_number  TEXT NOT NULL DEFAULT '',
    vendor_id       TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── 2. Tickets & Comments (`itsm`) ────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS itsm.legacy_tickets (
    legacy_fs_id    TEXT PRIMARY KEY,
    company_id      TEXT NOT NULL DEFAULT '',
    assignee_id     TEXT,
    creator_id      TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'Open',
    priority        TEXT NOT NULL DEFAULT 'Medium',
    category        TEXT,
    sla_breach_at   TIMESTAMPTZ,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_tickets_company_created
    ON itsm.legacy_tickets (company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_legacy_tickets_assignee
    ON itsm.legacy_tickets (assignee_id, created_at DESC);

CREATE TABLE IF NOT EXISTS itsm.legacy_ticket_comments (
    legacy_fs_id    TEXT PRIMARY KEY,
    ticket_id       TEXT NOT NULL DEFAULT '',
    user_id         TEXT NOT NULL DEFAULT '',
    commented_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_ticket_comments_ticket
    ON itsm.legacy_ticket_comments (ticket_id, commented_at ASC);

-- ─── 3. Tasks, Reminders & Rewards (`projects`) ────────────────────────────────

CREATE TABLE IF NOT EXISTS projects.legacy_system_tasks (
    legacy_fs_id    TEXT PRIMARY KEY,
    assignee_id     TEXT NOT NULL DEFAULT '',
    creator_id      TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'To Do',
    priority        TEXT NOT NULL DEFAULT 'Medium',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects.legacy_reminders (
    legacy_fs_id    TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL DEFAULT '',
    completed       BOOLEAN NOT NULL DEFAULT false,
    due_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_reminders_user
    ON projects.legacy_reminders (user_id, completed, due_at ASC);

CREATE TABLE IF NOT EXISTS projects.legacy_rewards (
    legacy_fs_id    TEXT PRIMARY KEY,
    kam_id          TEXT NOT NULL DEFAULT '',
    manager_id      TEXT NOT NULL DEFAULT '',
    ticket_id       TEXT,
    points          INTEGER NOT NULL DEFAULT 0,
    rewarded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects.legacy_user_reward_stats (
    kam_id          TEXT PRIMARY KEY,
    kam_name        TEXT NOT NULL DEFAULT '',
    total_points    INTEGER NOT NULL DEFAULT 0,
    badges          JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── 4. Recruitment (`hrms`) & Notifications / AI Training (`core_platform`) ──

CREATE TABLE IF NOT EXISTS hrms.legacy_tech_rounds (
    legacy_fs_id    TEXT PRIMARY KEY,
    title           TEXT NOT NULL DEFAULT '',
    round_type      TEXT NOT NULL DEFAULT '',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hrms.legacy_tech_candidates (
    legacy_fs_id    TEXT PRIMARY KEY,
    email           TEXT NOT NULL DEFAULT '',
    round_id        TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'pending',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_tech_candidates_email
    ON hrms.legacy_tech_candidates (email, status);

CREATE TABLE IF NOT EXISTS core_platform.legacy_live_notifications (
    legacy_fs_id    TEXT PRIMARY KEY,
    company_id      TEXT NOT NULL DEFAULT '',
    ticket_id       TEXT NOT NULL DEFAULT '',
    notif_type      TEXT NOT NULL DEFAULT 'feedback_ticket',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_live_notifs_created
    ON core_platform.legacy_live_notifications (created_at DESC);

CREATE TABLE IF NOT EXISTS core_platform.legacy_ai_training_profiles (
    legacy_fs_id    TEXT PRIMARY KEY,
    service_id      TEXT NOT NULL DEFAULT '',
    sub_service_id  TEXT NOT NULL DEFAULT '',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core_platform.legacy_ai_training_logs (
    legacy_fs_id    TEXT PRIMARY KEY,
    service_id      TEXT NOT NULL DEFAULT '',
    sub_service_id  TEXT NOT NULL DEFAULT '',
    logged_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── 5. Fail-Closed RLS (Server APIs via withSystemTx only) ───────────────────

REVOKE ALL ON TABLE
    itam_grc.legacy_compliance_forms,
    itam_grc.legacy_compliance_sub_forms,
    itam_grc.legacy_compliance_templates,
    itam_grc.legacy_compliance_template_fields,
    itam_grc.legacy_compliance_records,
    itam_grc.legacy_vendor_compliance_templates,
    itam_grc.legacy_vehicles,
    itsm.legacy_tickets,
    itsm.legacy_ticket_comments,
    projects.legacy_system_tasks,
    projects.legacy_reminders,
    projects.legacy_rewards,
    projects.legacy_user_reward_stats,
    hrms.legacy_tech_rounds,
    hrms.legacy_tech_candidates,
    core_platform.legacy_live_notifications,
    core_platform.legacy_ai_training_profiles,
    core_platform.legacy_ai_training_logs
FROM PUBLIC;

ALTER TABLE itam_grc.legacy_compliance_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE itam_grc.legacy_compliance_sub_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE itam_grc.legacy_compliance_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE itam_grc.legacy_compliance_template_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE itam_grc.legacy_compliance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE itam_grc.legacy_vendor_compliance_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE itam_grc.legacy_vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE itsm.legacy_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE itsm.legacy_ticket_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects.legacy_system_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects.legacy_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects.legacy_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects.legacy_user_reward_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms.legacy_tech_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms.legacy_tech_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.legacy_live_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.legacy_ai_training_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.legacy_ai_training_logs ENABLE ROW LEVEL SECURITY;

COMMIT;
