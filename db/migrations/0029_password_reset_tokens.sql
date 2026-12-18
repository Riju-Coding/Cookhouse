-- ============================================================================
-- INhouseFM Migration 0029: Self-service password reset by email
-- One-time reset links. Only a SHA-256 hash of the secret is stored, so a leaked
-- table cannot be used to reset anyone's password. Used by the server only
-- (system transactions): the app role gets no access.
-- ============================================================================

BEGIN;

CREATE TABLE core_iam.password_reset_tokens (
    id              UUID PRIMARY KEY,
    user_id         UUID NOT NULL REFERENCES core_iam.users(id) ON DELETE CASCADE,
    token_hash      CHAR(64) NOT NULL,
    expires_at      TIMESTAMPTZ NOT NULL,
    used_at         TIMESTAMPTZ,
    -- Set when a newer link was sent or the password was changed another way.
    superseded_at   TIMESTAMPTZ,
    requested_ip    TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX password_reset_tokens_hash_key ON core_iam.password_reset_tokens (token_hash);
CREATE INDEX idx_password_reset_tokens_user_recent ON core_iam.password_reset_tokens (user_id, created_at DESC);

-- RLS on with no policy: any role other than the owner (the system transactions) sees nothing.
ALTER TABLE core_iam.password_reset_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core_iam.password_reset_tokens FROM PUBLIC;

COMMIT;
