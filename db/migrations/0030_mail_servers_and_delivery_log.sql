-- ============================================================================
-- INhouseFM Migration 0030: Mail system
-- SMTP servers set up from the dashboard (password encrypted with the app key),
-- one default server for the platform, and a delivery log of every email sent.
-- Platform-level settings: read and written by the server only (system
-- transactions) after a platform.mail:manage check. The app role gets no access.
-- ============================================================================

BEGIN;

CREATE TABLE core_platform.mail_servers (
    id                UUID PRIMARY KEY,
    name              TEXT NOT NULL,
    host              TEXT NOT NULL,
    port              INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
    -- SSL: TLS from the first byte (usually 465). STARTTLS: upgrade required (usually 587).
    security          TEXT NOT NULL CHECK (security IN ('SSL', 'STARTTLS', 'NONE')),
    username          TEXT,
    password_enc      BYTEA,
    from_name         TEXT,
    from_email        TEXT NOT NULL,
    reply_to          TEXT,
    is_default        BOOLEAN NOT NULL DEFAULT false,
    enabled           BOOLEAN NOT NULL DEFAULT true,
    last_tested_at    TIMESTAMPTZ,
    last_test_ok      BOOLEAN,
    last_test_message TEXT,
    created_by        UUID REFERENCES core_iam.users(id),
    updated_by        UUID REFERENCES core_iam.users(id),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mail_servers_name_key ON core_platform.mail_servers (lower(name));
-- At most one default server.
CREATE UNIQUE INDEX mail_servers_one_default ON core_platform.mail_servers ((true)) WHERE is_default;

CREATE TABLE core_platform.mail_deliveries (
    id                UUID PRIMARY KEY,
    server_id         UUID REFERENCES core_platform.mail_servers(id) ON DELETE SET NULL,
    -- 'env' when sent through the Vercel-variable fallback.
    server_label      TEXT,
    -- What the email was for: password_reset, test, menu_delivery, ...
    purpose           TEXT NOT NULL,
    tenant_id         UUID REFERENCES core_tenancy.organizations(id),
    requested_by      UUID REFERENCES core_iam.users(id),
    recipients        TEXT[] NOT NULL,
    subject           TEXT NOT NULL,
    attachment_names  TEXT[] NOT NULL DEFAULT '{}',
    attachment_bytes  BIGINT NOT NULL DEFAULT 0,
    status            TEXT NOT NULL CHECK (status IN ('SENT', 'FAILED', 'NOT_CONFIGURED')),
    provider_message_id TEXT,
    error             TEXT,
    duration_ms       INTEGER,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_mail_deliveries_recent ON core_platform.mail_deliveries (created_at DESC);
CREATE INDEX idx_mail_deliveries_purpose ON core_platform.mail_deliveries (purpose, created_at DESC);

-- RLS on with no policy: only the owner (system transactions) can read or write.
ALTER TABLE core_platform.mail_servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.mail_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core_platform.mail_servers, core_platform.mail_deliveries FROM PUBLIC;

INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('platform.mail:manage', 'platform', 'Set up mail servers, send test emails and read the delivery log', 'SYSTEM')
ON CONFLICT (key) DO NOTHING;

COMMIT;
