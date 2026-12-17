-- 0027: one system role per slug.
--
-- core_iam.roles is UNIQUE (tenant_id, slug), but system roles have tenant_id NULL and
-- NULLs never conflict, so concurrent boots seeding the same new role template each
-- inserted their own copy. Keep the oldest row per slug, move any assignments onto it,
-- drop the rest, and add a partial unique index so it cannot happen again.

WITH ranked AS (
    SELECT id, first_value(id) OVER (PARTITION BY slug ORDER BY created_at, id) AS keep_id
    FROM core_iam.roles
    WHERE tenant_id IS NULL
)
INSERT INTO core_iam.membership_roles (membership_id, role_id, granted_by, granted_at, expires_at)
SELECT mr.membership_id, r.keep_id, mr.granted_by, mr.granted_at, mr.expires_at
FROM core_iam.membership_roles mr
JOIN ranked r ON r.id = mr.role_id AND r.id <> r.keep_id
ON CONFLICT (membership_id, role_id) DO NOTHING;

WITH ranked AS (
    SELECT id, first_value(id) OVER (PARTITION BY slug ORDER BY created_at, id) AS keep_id
    FROM core_iam.roles
    WHERE tenant_id IS NULL
)
DELETE FROM core_iam.roles r
USING ranked
WHERE r.id = ranked.id AND ranked.id <> ranked.keep_id;

CREATE UNIQUE INDEX IF NOT EXISTS roles_system_slug_key
    ON core_iam.roles (slug)
    WHERE tenant_id IS NULL;
