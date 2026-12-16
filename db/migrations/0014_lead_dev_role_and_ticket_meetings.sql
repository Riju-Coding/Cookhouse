-- ============================================================================
-- INhouseFM Migration 0014: Main/Lead Developer Role Template (`PLATFORM_OPERATOR`)
-- & ServiceNow Ticket-Linked Outlook/Google Meeting Support
-- ============================================================================

BEGIN;

ALTER TABLE comms.calendar_meetings
    ADD COLUMN IF NOT EXISTS linked_work_item_id UUID REFERENCES core_work.work_items(id),
    ADD COLUMN IF NOT EXISTS attendees_emails TEXT[] NOT NULL DEFAULT '{}';

DO $$
DECLARE
    v_role_id UUID;
    v_perm TEXT;
    v_perms TEXT[] := ARRAY[
        'org.location:read', 'org.contract:read', 'iam.membership:read',
        'work.item:create', 'work.item:read', 'work.item:approve', 'work.item:internal_note',
        'docs.vault:write', 'docs.vault:read',
        'itsm.ticket:triage', 'itsm.kb:publish',
        'projects.work:manage', 'comms.channel:post', 'itam.asset:manage',
        'devops.vault:manage', 'devops.deploy:request', 'devops.release:approve',
        'automation.flow:manage', 'analytics.bi:read',
        'people.directory:read', 'hrms.attendance:self'
    ];
BEGIN
    SELECT id INTO v_role_id
    FROM core_iam.roles
    WHERE tenant_id IS NULL AND slug = 'internal_lead_developer'
    LIMIT 1;

    IF v_role_id IS NULL THEN
        v_role_id := (
            substr(md5('internal_lead_developer'), 1, 8) || '-' ||
            substr(md5('internal_lead_developer'), 9, 4) || '-' ||
            '4' || substr(md5('internal_lead_developer'), 14, 3) || '-' ||
            '8' || substr(md5('internal_lead_developer'), 18, 3) || '-' ||
            substr(md5('internal_lead_developer'), 21, 12)
        )::uuid;

        INSERT INTO core_iam.roles (id, tenant_id, name, slug, org_type_scope, is_system)
        VALUES (
            v_role_id,
            NULL,
            'Main Developer / Principal Tech Lead',
            'internal_lead_developer',
            'PLATFORM_OPERATOR'::core_tenancy.org_type,
            true
        );
    END IF;

    FOREACH v_perm IN ARRAY v_perms LOOP
        INSERT INTO core_iam.role_permissions (role_id, permission_key)
        VALUES (v_role_id, v_perm)
        ON CONFLICT DO NOTHING;
    END LOOP;
END
$$;

COMMIT;
