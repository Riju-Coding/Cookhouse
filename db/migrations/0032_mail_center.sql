-- ============================================================================
-- INhouseFM Migration 0032: Mail Center
-- Templates, saved recipient lists, send batches, automations that only run after
-- an approver switches them on, and onboarding (set-your-password) links.
-- Like 0030 these are platform tables: read and written by the server only (system
-- transactions) after a permission check; the app role gets no access.
-- ============================================================================

BEGIN;

INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('platform.mail:send', 'platform', 'Send email from the Mail Center to the people you are allowed to see', 'STANDARD'),
    ('platform.mail:approve', 'platform', 'Approve mail automations before they send anything', 'SYSTEM')
ON CONFLICT (key) DO NOTHING;

-- Email templates. tenant_id NULL = platform template (managed with platform.mail:manage);
-- otherwise owned by that organization and usable only there.
CREATE TABLE core_platform.mail_templates (
    id            UUID PRIMARY KEY,
    tenant_id     UUID REFERENCES core_tenancy.organizations(id) ON DELETE CASCADE,
    -- Stable key for built-in templates (onboarding, tester_invite, ...); NULL for custom ones.
    system_key    TEXT,
    name          TEXT NOT NULL,
    category      TEXT NOT NULL CHECK (category IN ('ONBOARDING', 'TESTING', 'NOTICE', 'REMINDER', 'OTHER')),
    subject       TEXT NOT NULL,
    -- Simple markup (paragraphs, **bold**, - lists, [text](link), [[Button|link]]) with {{placeholders}}.
    body          TEXT NOT NULL,
    archived      BOOLEAN NOT NULL DEFAULT false,
    created_by    UUID REFERENCES core_iam.users(id),
    updated_by    UUID REFERENCES core_iam.users(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mail_templates_system_key ON core_platform.mail_templates (system_key) WHERE system_key IS NOT NULL;
CREATE INDEX idx_mail_templates_tenant ON core_platform.mail_templates (tenant_id, archived);

-- Saved recipient lists, owned by the organization of whoever made them.
CREATE TABLE core_platform.mail_lists (
    id            UUID PRIMARY KEY,
    tenant_id     UUID NOT NULL REFERENCES core_tenancy.organizations(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    user_ids      UUID[] NOT NULL DEFAULT '{}',
    -- Addresses without an account (only people with platform.mail:manage may add these).
    emails        TEXT[] NOT NULL DEFAULT '{}',
    created_by    UUID REFERENCES core_iam.users(id),
    updated_by    UUID REFERENCES core_iam.users(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mail_lists_name_key ON core_platform.mail_lists (tenant_id, lower(name));

-- Mail automations. Nothing is sent unless status = 'ACTIVE', which only an approver sets;
-- any change to a rule sends it back for approval.
CREATE TABLE core_platform.mail_automations (
    id                UUID PRIMARY KEY,
    name              TEXT NOT NULL,
    trigger_type      TEXT NOT NULL CHECK (trigger_type IN ('USER_CREATED', 'TESTING_ROUND_STARTED', 'SCHEDULE')),
    -- USER_CREATED: {"orgTypes": ["VENDOR", ...]}; SCHEDULE: {"frequency": "DAILY"|"WEEKLY"|"MONTHLY", "weekday": 1, "monthDay": 1}
    trigger_config    JSONB NOT NULL DEFAULT '{}'::jsonb,
    template_id       UUID NOT NULL REFERENCES core_platform.mail_templates(id),
    -- {"kind": "TRIGGER_USER"} | {"kind": "TESTERS"} | {"kind": "LIST", "listId": "..."} | {"kind": "USERS", "userIds": [...]}
    audience          JSONB NOT NULL,
    status            TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'PAUSED', 'REJECTED')) DEFAULT 'PENDING_APPROVAL',
    requested_by      UUID REFERENCES core_iam.users(id),
    approved_by       UUID REFERENCES core_iam.users(id),
    approved_at       TIMESTAMPTZ,
    self_approved     BOOLEAN NOT NULL DEFAULT false,
    decision_note     TEXT,
    last_run_at       TIMESTAMPTZ,
    last_run_status   TEXT,
    run_count         INTEGER NOT NULL DEFAULT 0,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mail_automations_name_key ON core_platform.mail_automations (lower(name));
CREATE INDEX idx_mail_automations_trigger ON core_platform.mail_automations (trigger_type, status);

-- One row per send from the Mail Center or an automation (each recipient's email is in mail_deliveries).
CREATE TABLE core_platform.mail_batches (
    id                UUID PRIMARY KEY,
    tenant_id         UUID REFERENCES core_tenancy.organizations(id),
    source            TEXT NOT NULL CHECK (source IN ('COMPOSE', 'AUTOMATION')),
    automation_id     UUID REFERENCES core_platform.mail_automations(id) ON DELETE SET NULL,
    template_id       UUID REFERENCES core_platform.mail_templates(id) ON DELETE SET NULL,
    subject           TEXT NOT NULL,
    sent_by           UUID REFERENCES core_iam.users(id),
    recipient_count   INTEGER NOT NULL DEFAULT 0,
    sent_count        INTEGER NOT NULL DEFAULT 0,
    failed_count      INTEGER NOT NULL DEFAULT 0,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_mail_batches_recent ON core_platform.mail_batches (created_at DESC);

-- What each automation already did, so the same event never mails twice.
CREATE TABLE core_platform.mail_automation_runs (
    id              UUID PRIMARY KEY,
    automation_id   UUID NOT NULL REFERENCES core_platform.mail_automations(id) ON DELETE CASCADE,
    -- user:<id>, release:<id>, day:<yyyy-mm-dd>
    event_key       TEXT NOT NULL,
    batch_id        UUID REFERENCES core_platform.mail_batches(id) ON DELETE SET NULL,
    status          TEXT NOT NULL CHECK (status IN ('SENT', 'PARTIAL', 'FAILED', 'NO_RECIPIENTS')),
    detail          TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (automation_id, event_key)
);

ALTER TABLE core_platform.mail_deliveries
    ADD COLUMN batch_id UUID REFERENCES core_platform.mail_batches(id) ON DELETE SET NULL;
CREATE INDEX idx_mail_deliveries_batch ON core_platform.mail_deliveries (batch_id) WHERE batch_id IS NOT NULL;

-- Onboarding links reuse the reset-link machinery with a longer life.
ALTER TABLE core_iam.password_reset_tokens
    ADD COLUMN purpose TEXT NOT NULL DEFAULT 'RESET' CHECK (purpose IN ('RESET', 'ONBOARDING'));

ALTER TABLE core_platform.mail_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.mail_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.mail_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.mail_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.mail_automation_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core_platform.mail_templates, core_platform.mail_lists, core_platform.mail_automations,
    core_platform.mail_batches, core_platform.mail_automation_runs FROM PUBLIC;

-- Built-in templates.
INSERT INTO core_platform.mail_templates (id, system_key, name, category, subject, body) VALUES
('01938a00-0000-7000-8000-000000000001', 'onboarding', 'Welcome: your account is ready', 'ONBOARDING',
 'Your {{app_name}} account is ready',
 'Hello {{first_name}},

Your account on {{app_name}} has been created for {{organisation}}. Choose your password with the button below, then sign in with **{{email}}**.

[[Choose my password|{{set_password_link}}]]

The button works once and expires in 72 hours. After that, use "Forgot password" on the sign-in page.

Sign in any time at: {{login_link}}

If you have questions, reply to this email.

Regards,
{{sender_name}}
{{sender_organisation}}'),
('01938a00-0000-7000-8000-000000000002', 'tester_invite', 'Testing: please test this version', 'TESTING',
 'Please test {{release_number}}: {{release_title}}',
 'Hello {{first_name}},

A new version is ready for testing on the Testing site. Please check it and press **Pass** or **Fail** on the DevOps page.

[[Open the Testing site|{{testing_link}}]]

**What to check**
{{release_notes}}

Sign off here: {{devops_link}}

Testing uses its own test database, so nothing you do there changes live data.

Thank you,
{{sender_name}}'),
('01938a00-0000-7000-8000-000000000003', 'set_password_reminder', 'Reminder: you have not signed in yet', 'REMINDER',
 'Reminder: set up your {{app_name}} account',
 'Hello {{first_name}},

You have an account on {{app_name}} but have not signed in yet. Choose your password to get started:

[[Choose my password|{{set_password_link}}]]

Then sign in at {{login_link}} with **{{email}}**.

Regards,
{{sender_name}}'),
('01938a00-0000-7000-8000-000000000004', 'general_notice', 'General notice', 'NOTICE',
 'Update from {{sender_organisation}}',
 'Hello {{first_name}},

Write your message here.

Regards,
{{sender_name}}
{{sender_organisation}}')
ON CONFLICT DO NOTHING;

COMMIT;
