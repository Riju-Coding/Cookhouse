-- ============================================================================
-- INhouseFM Migration 0019: Add legacy_fs_id to core_tenancy.organizations
-- Links Firestore vendor & company IDs directly to Cloud SQL organizations.
-- ============================================================================

BEGIN;

ALTER TABLE core_tenancy.organizations
    ADD COLUMN IF NOT EXISTS legacy_fs_id TEXT UNIQUE;

COMMIT;
