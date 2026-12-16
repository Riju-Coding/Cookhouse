-- ============================================================================
-- INhouseFM Migration 0022: Phase 4 Legacy Workforce, Attendance, Shifts & Logs
-- Migrates employees, attendance, attendance_sessions, attendance_policies,
-- global_shifts, login_sessions (+ activity_logs & screenshots subcollections),
-- visit_logs, attendanceEmailLogs, feedbackEmailLogs & settings/attendance_email_settings.
-- ============================================================================

BEGIN;

-- ─── 1. Workforce & Attendance ────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS hrms.legacy_employees (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    email           TEXT NOT NULL DEFAULT '',
    company_id      TEXT,
    building_id     TEXT,
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hrms.legacy_attendance_records (
    legacy_fs_id    TEXT PRIMARY KEY,
    user_id         TEXT,
    company_id      TEXT,
    building_id     TEXT,
    cafeteria_id    TEXT,
    status          TEXT NOT NULL DEFAULT '',
    recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_attendance_recorded
    ON hrms.legacy_attendance_records (recorded_at DESC, user_id);

CREATE TABLE IF NOT EXISTS hrms.legacy_attendance_sessions (
    legacy_fs_id    TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL DEFAULT '',
    company_id      TEXT NOT NULL DEFAULT '',
    session_date    TEXT NOT NULL DEFAULT '',
    current_state   TEXT NOT NULL DEFAULT 'SHIFT_NOT_STARTED',
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_att_sessions_date_user
    ON hrms.legacy_attendance_sessions (session_date, user_id);

CREATE TABLE IF NOT EXISTS hrms.legacy_attendance_policies (
    legacy_fs_id    TEXT PRIMARY KEY,
    company_id      TEXT NOT NULL DEFAULT '',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hrms.legacy_global_shifts (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    start_time      TEXT NOT NULL DEFAULT '',
    end_time        TEXT NOT NULL DEFAULT '',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hrms.legacy_visit_logs (
    legacy_fs_id    TEXT PRIMARY KEY,
    kam_id          TEXT NOT NULL DEFAULT '',
    company_id      TEXT NOT NULL DEFAULT '',
    visited_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_visit_logs_kam
    ON hrms.legacy_visit_logs (kam_id, visited_at DESC);

-- ─── 2. Login Sessions & Subcollections ───────────────────────────────────────

CREATE TABLE IF NOT EXISTS core_iam.legacy_login_sessions (
    legacy_fs_id    TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active',
    login_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    logout_at       TIMESTAMPTZ,
    last_heartbeat  TIMESTAMPTZ NOT NULL DEFAULT now(),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_login_sessions_user
    ON core_iam.legacy_login_sessions (login_at DESC, user_id);

CREATE TABLE IF NOT EXISTS core_iam.legacy_login_session_logs (
    session_id      TEXT NOT NULL,
    log_type        TEXT NOT NULL CHECK (log_type IN ('activity_logs', 'screenshots')),
    legacy_fs_id    TEXT NOT NULL,
    server_time     TIMESTAMPTZ NOT NULL DEFAULT now(),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (session_id, log_type, legacy_fs_id)
);

CREATE INDEX IF NOT EXISTS idx_legacy_login_session_logs_lookup
    ON core_iam.legacy_login_session_logs (session_id, log_type, server_time DESC);

-- ─── 3. Platform Email Logs & Settings ────────────────────────────────────────

CREATE TABLE IF NOT EXISTS core_platform.legacy_email_logs (
    log_type        TEXT NOT NULL CHECK (log_type IN ('attendanceEmailLogs', 'feedbackEmailLogs')),
    legacy_fs_id    TEXT NOT NULL,
    logged_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    status          TEXT NOT NULL DEFAULT 'success',
    company_id      TEXT,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (log_type, legacy_fs_id)
);

CREATE INDEX IF NOT EXISTS idx_legacy_email_logs_lookup
    ON core_platform.legacy_email_logs (log_type, logged_at DESC);

CREATE TABLE IF NOT EXISTS core_platform.legacy_settings (
    setting_key     TEXT PRIMARY KEY,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── 4. Fail-Closed RLS (Server APIs via withSystemTx only) ───────────────────

REVOKE ALL ON TABLE
    hrms.legacy_employees,
    hrms.legacy_attendance_records,
    hrms.legacy_attendance_sessions,
    hrms.legacy_attendance_policies,
    hrms.legacy_global_shifts,
    hrms.legacy_visit_logs,
    core_iam.legacy_login_sessions,
    core_iam.legacy_login_session_logs,
    core_platform.legacy_email_logs,
    core_platform.legacy_settings
FROM PUBLIC;

ALTER TABLE hrms.legacy_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms.legacy_attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms.legacy_attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms.legacy_attendance_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms.legacy_global_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE hrms.legacy_visit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.legacy_login_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.legacy_login_session_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.legacy_email_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.legacy_settings ENABLE ROW LEVEL SECURITY;

COMMIT;
