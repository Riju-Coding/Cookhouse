-- ============================================================================
-- INhouseFM Migration 0013: SQL-Level Idempotent Sync of System Role Matrix
-- Ensures all 18 separated ecosystem roles & Stage 5-8 / People permissions
-- exist cleanly immediately after `db:migrate` (Local & Cloud portable).
-- ============================================================================

BEGIN;

DO $$
DECLARE
    v_role_id UUID;
    v_spec RECORD;
    v_perm TEXT;
BEGIN
    FOR v_spec IN
        SELECT * FROM (VALUES
            ('platform_super_admin', 'Platform Super Admin', 'PLATFORM_OPERATOR',
             ARRAY['platform.tenant:provision','platform.flags:manage','org.location:manage','org.location:read','org.contract:manage','org.contract:read','iam.membership:manage','iam.membership:read','audit.log:read','work.item:create','work.item:read','work.item:approve','work.item:internal_note','docs.vault:write','docs.vault:read','itsm.ticket:triage','itsm.kb:publish','projects.work:manage','comms.channel:post','itam.asset:manage','grc.risk:manage','devops.vault:manage','devops.deploy:request','devops.release:approve','automation.flow:manage','automation.flow:activate','analytics.bi:read','analytics.report:export','secops.hardening:audit','people.directory:read','people.directory:manage','people.hrms_config:manage']),
            ('internal_hr_exec', 'Internal HR & Payroll Executive', 'PLATFORM_OPERATOR',
             ARRAY['iam.membership:read','work.item:create','work.item:read','work.item:approve','work.item:internal_note','docs.vault:write','docs.vault:read','hrms.employee:manage','hrms.attendance:self','hrms.leave:approve','hrms.pii:read','hrms.payroll:export','people.directory:read','people.directory:manage','people.hrms_config:manage','audit.log:read']),
            ('internal_ops_manager', 'Internal Operations & Vendor Onboarding Manager', 'PLATFORM_OPERATOR',
             ARRAY['org.location:manage','org.location:read','org.contract:manage','org.contract:read','iam.membership:read','work.item:create','work.item:read','work.item:approve','work.item:internal_note','hrms.attendance:self','people.directory:read','analytics.bi:read']),
            ('internal_finance_controller', 'Internal Finance & Billing Controller', 'PLATFORM_OPERATOR',
             ARRAY['org.contract:read','work.item:read','work.item:approve','analytics.bi:read','analytics.report:export','hrms.attendance:self','audit.log:read']),
            ('vendor_owner', 'Vendor Owner', 'VENDOR',
             ARRAY['org.location:manage','org.location:read','org.contract:read','iam.membership:manage','iam.membership:read','audit.log:read','work.item:create','work.item:read','work.item:approve','work.item:internal_note','docs.vault:write','docs.vault:read','erp.vendor:manage','erp.ingredient:manage','erp.recipe:manage','erp.costing:read','erp.procurement:manage','erp.procurement:approve','erp.stock:ledger_write','erp.production:manage','erp.fssai:log','erp.billing:manage','vendor.menu:publish','vendor.qr:redeem','automation.flow:manage','analytics.bi:read','analytics.report:export','people.directory:read','people.directory:manage','people.hrms_config:manage','hrms.employee:manage','hrms.attendance:self','hrms.leave:approve']),
            ('vendor_hr_manager', 'Vendor HR & Workforce Compliance Manager', 'VENDOR',
             ARRAY['org.location:read','iam.membership:manage','iam.membership:read','work.item:create','work.item:read','work.item:approve','docs.vault:write','docs.vault:read','erp.vendor:manage','people.directory:read','people.directory:manage','people.hrms_config:manage','hrms.employee:manage','hrms.attendance:self','hrms.leave:approve']),
            ('vendor_kitchen_manager', 'Vendor Kitchen Manager', 'VENDOR',
             ARRAY['org.location:read','org.contract:read','work.item:create','work.item:read','work.item:internal_note','docs.vault:write','docs.vault:read','erp.ingredient:manage','erp.recipe:manage','erp.stock:ledger_write','erp.production:manage','erp.fssai:log','vendor.menu:publish','vendor.qr:redeem','people.directory:read','hrms.attendance:self']),
            ('vendor_executive_chef', 'Vendor Executive Chef & R&D', 'VENDOR',
             ARRAY['org.location:read','erp.ingredient:manage','erp.recipe:manage','erp.production:manage','vendor.menu:publish','hrms.attendance:self']),
            ('vendor_qa_officer', 'Vendor Food Safety & QA Officer', 'VENDOR',
             ARRAY['org.location:read','docs.vault:write','docs.vault:read','erp.fssai:log','erp.production:manage','people.directory:read','hrms.attendance:self']),
            ('vendor_procurement_accounts', 'Vendor Procurement & GST Accounts', 'VENDOR',
             ARRAY['org.location:read','org.contract:read','erp.costing:read','erp.procurement:manage','erp.stock:ledger_write','erp.billing:manage','analytics.bi:read','analytics.report:export','hrms.attendance:self']),
            ('vendor_site_supervisor', 'Vendor Site & Counter Supervisor', 'VENDOR',
             ARRAY['org.location:read','erp.production:manage','erp.fssai:log','vendor.qr:redeem','people.directory:read','hrms.attendance:self']),
            ('client_corp_admin', 'Client Corporate Admin', 'CLIENT',
             ARRAY['org.location:manage','org.location:read','org.contract:read','iam.membership:manage','iam.membership:read','audit.log:read','work.item:create','work.item:read','work.item:approve','work.item:internal_note','docs.vault:write','docs.vault:read','client.employee:manage','client.menu:approve','client.meal:order','client.guest:approve','automation.flow:manage','analytics.bi:read','analytics.report:export','client.mobile:self','people.directory:read','people.directory:manage','people.hrms_config:manage','hrms.employee:manage','hrms.attendance:self','hrms.leave:approve']),
            ('client_hr_admin', 'Client Corporate HR Admin', 'CLIENT',
             ARRAY['org.location:read','iam.membership:manage','iam.membership:read','work.item:create','work.item:read','work.item:approve','client.employee:manage','people.directory:read','people.directory:manage','people.hrms_config:manage','hrms.employee:manage','hrms.attendance:self','hrms.leave:approve']),
            ('client_building_admin', 'Client Building Admin', 'CLIENT',
             ARRAY['org.location:read','org.contract:read','work.item:create','work.item:read','work.item:approve','docs.vault:read','client.menu:approve','client.guest:approve','analytics.bi:read','client.mobile:self','people.directory:read']),
            ('client_finance_approver', 'Client Finance & Recon Approver', 'CLIENT',
             ARRAY['org.contract:read','work.item:read','work.item:approve','analytics.bi:read','analytics.report:export','people.directory:read']),
            ('client_employee', 'Client Corporate Employee', 'CLIENT',
             ARRAY['org.location:read','work.item:create','work.item:read','client.meal:order','client.mobile:self','hrms.attendance:self'])
        ) AS t(slug, name, org_scope, perms)
    LOOP
        SELECT id INTO v_role_id
        FROM core_iam.roles
        WHERE tenant_id IS NULL AND slug = v_spec.slug
        LIMIT 1;

        IF v_role_id IS NULL THEN
            v_role_id := (
                substr(md5(v_spec.slug), 1, 8) || '-' ||
                substr(md5(v_spec.slug), 9, 4) || '-' ||
                '4' || substr(md5(v_spec.slug), 14, 3) || '-' ||
                '8' || substr(md5(v_spec.slug), 18, 3) || '-' ||
                substr(md5(v_spec.slug), 21, 12)
            )::uuid;

            INSERT INTO core_iam.roles (id, tenant_id, name, slug, org_type_scope, is_system)
            VALUES (v_role_id, NULL, v_spec.name, v_spec.slug, v_spec.org_scope::core_tenancy.org_type, true);
        END IF;

        FOREACH v_perm IN ARRAY v_spec.perms LOOP
            INSERT INTO core_iam.role_permissions (role_id, permission_key)
            VALUES (v_role_id, v_perm)
            ON CONFLICT DO NOTHING;
        END LOOP;
    END LOOP;
END
$$;

COMMIT;
