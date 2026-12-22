-- ============================================================================
-- INhouseFM Migration 0033: page mail module (ENG-0025)
-- One email button that any page can show. Mail Center decides which pages have it,
-- which template each report uses and who gets it by default (To / CC / BCC).
-- A page email is one email (To, CC, BCC) with the report attached; it can also be
-- scheduled, which creates a mail automation that waits for approval like any other.
-- ============================================================================

BEGIN;

-- Reports get their own template category.
ALTER TABLE core_platform.mail_templates DROP CONSTRAINT IF EXISTS mail_templates_category_check;
ALTER TABLE core_platform.mail_templates ADD CONSTRAINT mail_templates_category_check
    CHECK (category IN ('ONBOARDING', 'TESTING', 'NOTICE', 'REMINDER', 'REPORT', 'OTHER'));

-- Which pages show the email button, and the template for an email with no report.
CREATE TABLE core_platform.mail_page_settings (
    page_key      TEXT PRIMARY KEY,
    enabled       BOOLEAN NOT NULL DEFAULT false,
    template_id   UUID REFERENCES core_platform.mail_templates(id) ON DELETE SET NULL,
    updated_by    UUID REFERENCES core_iam.users(id),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Per report: its template, who gets it by default, and whether it may be scheduled.
CREATE TABLE core_platform.mail_report_settings (
    report_key      TEXT PRIMARY KEY,
    template_id     UUID REFERENCES core_platform.mail_templates(id) ON DELETE SET NULL,
    to_user_ids     UUID[] NOT NULL DEFAULT '{}',
    to_emails       TEXT[] NOT NULL DEFAULT '{}',
    cc_user_ids     UUID[] NOT NULL DEFAULT '{}',
    cc_emails       TEXT[] NOT NULL DEFAULT '{}',
    bcc_user_ids    UUID[] NOT NULL DEFAULT '{}',
    bcc_emails      TEXT[] NOT NULL DEFAULT '{}',
    allow_schedule  BOOLEAN NOT NULL DEFAULT true,
    updated_by      UUID REFERENCES core_iam.users(id),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Scheduled page emails: the report to build and the subject/body the requester wrote.
-- Audience for these is {"kind": "ADDRESSES", "to": {...}, "cc": {...}, "bcc": {...}}.
ALTER TABLE core_platform.mail_automations
    ADD COLUMN page_key TEXT,
    ADD COLUMN report_key TEXT,
    ADD COLUMN report_params JSONB,
    ADD COLUMN mail_subject TEXT,
    ADD COLUMN mail_body TEXT;

-- Page sends are logged as their own source, with the report they carried.
ALTER TABLE core_platform.mail_batches DROP CONSTRAINT IF EXISTS mail_batches_source_check;
ALTER TABLE core_platform.mail_batches ADD CONSTRAINT mail_batches_source_check
    CHECK (source IN ('COMPOSE', 'AUTOMATION', 'PAGE'));
ALTER TABLE core_platform.mail_batches
    ADD COLUMN page_key TEXT,
    ADD COLUMN report_key TEXT;

ALTER TABLE core_platform.mail_page_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.mail_report_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core_platform.mail_page_settings, core_platform.mail_report_settings FROM PUBLIC;

-- Built-in report template: the daily stock card.
INSERT INTO core_platform.mail_templates (id, system_key, name, category, subject, body) VALUES
('01938a00-0000-7000-8000-000000000005', 'stock_day_card', 'Report: daily stock card', 'REPORT',
 '{{report_name}} · {{report_period}}',
 'Hello,

Please find attached the **{{report_name}}** for **{{report_period}}**.

{{report_summary}}

In Excel, press **+** on the left to open a category''s items, and **+** above Total consumption to open the breakup (meals, departments, Food Sauda, SBI).

Regards,
{{sender_name}}
{{sender_organisation}}')
ON CONFLICT DO NOTHING;

-- Stock Management shows the button from the start; DevOps uses the tester invite.
INSERT INTO core_platform.mail_page_settings (page_key, enabled, template_id) VALUES
    ('stock-management', true, NULL),
    ('inhouse-devops-pm', true, '01938a00-0000-7000-8000-000000000002')
ON CONFLICT DO NOTHING;
INSERT INTO core_platform.mail_report_settings (report_key, template_id) VALUES
    ('stock_day_card', '01938a00-0000-7000-8000-000000000005')
ON CONFLICT DO NOTHING;

COMMIT;
