-- ============================================================================
-- INhouseFM Migration 0007: Client Organization, 5-Tier Menus, Subsidies,
-- Signed Dynamic QR Coupons & Double-Entry Employee Wallet Ledger
-- ============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS erp_menu;
GRANT USAGE ON SCHEMA erp_menu TO inhousefm_app;

-- 1. Vendor Menu Dish Catalog (`VND-08`)
CREATE TABLE erp_menu.menu_items_catalog (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Vendor Org
    recipe_version_id   UUID REFERENCES erp_catalog.recipe_versions(id),
    name                TEXT NOT NULL,
    dietary_tag         TEXT NOT NULL CHECK (dietary_tag IN ('VEG', 'NON_VEG', 'EGG', 'VEGAN', 'JAIN')),
    allergens           TEXT[] NOT NULL DEFAULT '{}',
    default_price_inr   NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (default_price_inr >= 0),
    is_tuckshop_sku     BOOLEAN NOT NULL DEFAULT false,
    barcode_sku         TEXT,
    is_active           BOOLEAN NOT NULL DEFAULT true,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_menu_catalog_tenant ON erp_menu.menu_items_catalog(tenant_id, is_active);

-- 2. Contracted Building Menus & Revision Approvals (`VND-08` <-> `CLI-03`)
CREATE TABLE erp_menu.company_menus (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Vendor Org (Creator)
    client_org_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    contract_id         UUID NOT NULL REFERENCES core_tenancy.vendor_client_contracts(id),
    building_loc_id     UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    service_date        DATE NOT NULL,
    version_no          INTEGER NOT NULL DEFAULT 1 CHECK (version_no >= 1),
    workflow_status     TEXT NOT NULL CHECK (workflow_status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'PUBLISHED', 'REJECTED')) DEFAULT 'DRAFT',
    work_item_id        UUID REFERENCES core_work.work_items(id),
    submitted_by        UUID REFERENCES core_iam.users(id),
    approved_by         UUID REFERENCES core_iam.users(id),
    approved_at         TIMESTAMPTZ,
    rejection_notes     TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (building_loc_id, service_date, version_no)
);
CREATE INDEX idx_company_menus_client_date ON erp_menu.company_menus(client_org_id, building_loc_id, service_date, workflow_status);

-- 5-Tier Hierarchical Slots: Service -> Sub-Service -> Meal Plan -> Sub-Meal Plan -> Menu Item
CREATE TABLE erp_menu.menu_slots (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Vendor Org
    client_org_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    company_menu_id     UUID NOT NULL REFERENCES erp_menu.company_menus(id) ON DELETE CASCADE,
    service_name        TEXT NOT NULL,
    sub_service_name    TEXT NOT NULL DEFAULT 'Main',
    meal_plan_name      TEXT NOT NULL,
    sub_meal_plan_name  TEXT NOT NULL DEFAULT 'Standard',
    menu_item_id        UUID NOT NULL REFERENCES erp_menu.menu_items_catalog(id),
    item_name_snapshot  TEXT NOT NULL,
    dietary_tag_snap    TEXT NOT NULL,
    allergens_snap      TEXT[] NOT NULL DEFAULT '{}',
    mg_headcount        INTEGER NOT NULL DEFAULT 0 CHECK (mg_headcount >= 0),
    selling_price_inr   NUMERIC(10,2) NOT NULL CHECK (selling_price_inr >= 0),
    cutoff_timestamp    TIMESTAMPTZ,
    max_daily_qty       INTEGER
);
CREATE INDEX idx_menu_slots_menu ON erp_menu.menu_slots(company_menu_id);

-- 3. Client Employee Directory & Offboarding Lifecycle (`CLI-02`)
CREATE TABLE client_meal.client_employees (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Client Org (Strictly Private)
    user_id             UUID REFERENCES core_iam.users(id),
    membership_id       UUID REFERENCES core_iam.org_memberships(id),
    employee_code       TEXT NOT NULL,
    corporate_email     TEXT NOT NULL,
    full_name           TEXT NOT NULL,
    badge_rfid          TEXT,
    department          TEXT,
    cost_center         TEXT,
    home_building_id    UUID REFERENCES core_tenancy.org_locations(id),
    dietary_preference  TEXT CHECK (dietary_preference IS NULL OR dietary_preference IN ('VEG', 'NON_VEG', 'EGG', 'VEGAN', 'JAIN')),
    lifecycle_status    TEXT NOT NULL CHECK (lifecycle_status IN ('INVITED', 'ACTIVE', 'SUSPENDED', 'OFFBOARDED')) DEFAULT 'ACTIVE',
    offboarded_at       TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, employee_code),
    UNIQUE (tenant_id, corporate_email)
);
CREATE INDEX idx_client_emp_lookup ON client_meal.client_employees(tenant_id, lifecycle_status);

-- 4. Subsidy & Eligibility Policies (`CLI-04`)
CREATE TABLE client_meal.subsidy_policies (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Client Org
    policy_name         TEXT NOT NULL,
    department_filter   TEXT, -- NULL = org-wide default
    subsidy_mode        TEXT NOT NULL CHECK (subsidy_mode IN ('PERCENT_100', 'FIXED_CAP_INR', 'FULL_CHARGE')),
    max_subsidy_inr     NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (max_subsidy_inr >= 0),
    daily_meal_limit    INTEGER NOT NULL DEFAULT 3 CHECK (daily_meal_limit >= 1),
    is_active           BOOLEAN NOT NULL DEFAULT true,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Employee & Guest Meal Orders (`CLI-04` / `CLI-06`)
CREATE TABLE client_meal.meal_orders (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Client Org
    vendor_org_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    employee_id         UUID NOT NULL REFERENCES client_meal.client_employees(id),
    building_loc_id     UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    menu_slot_id        UUID NOT NULL REFERENCES erp_menu.menu_slots(id),
    service_date        DATE NOT NULL,
    order_kind          TEXT NOT NULL CHECK (order_kind IN ('EMPLOYEE', 'GUEST', 'TUCKSHOP')) DEFAULT 'EMPLOYEE',
    guest_name          TEXT,
    gross_amount        NUMERIC(10,2) NOT NULL CHECK (gross_amount >= 0),
    subsidy_amount      NUMERIC(10,2) NOT NULL CHECK (subsidy_amount >= 0),
    copay_amount        NUMERIC(10,2) NOT NULL CHECK (copay_amount >= 0),
    order_status        TEXT NOT NULL CHECK (order_status IN ('BOOKED', 'REDEEMED', 'CANCELLED', 'EXPIRED')) DEFAULT 'BOOKED',
    idempotency_key     TEXT UNIQUE NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_meal_orders_emp_date ON client_meal.meal_orders(tenant_id, employee_id, service_date);

-- 6. Cryptographically Signed One-Time QR Coupons (`CLI-05`)
CREATE TABLE client_meal.qr_coupons (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Client Org
    vendor_org_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    order_id            UUID UNIQUE NOT NULL REFERENCES client_meal.meal_orders(id) ON DELETE CASCADE,
    coupon_code         TEXT UNIQUE NOT NULL,
    nonce               TEXT NOT NULL,
    expires_at          TIMESTAMPTZ NOT NULL,
    redeemed_at         TIMESTAMPTZ,
    redeemed_by_user_id UUID REFERENCES core_iam.users(id),
    counter_loc_id      UUID REFERENCES core_tenancy.org_locations(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Double-Entry Employee Wallet Ledger (`CLI-06`)
CREATE TABLE client_meal.wallet_ledger (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Client Org
    employee_id         UUID NOT NULL REFERENCES client_meal.client_employees(id),
    entry_kind          TEXT NOT NULL CHECK (entry_kind IN ('TOPUP', 'MEAL_COPAY', 'GUEST_CHARGE', 'TUCKSHOP_POS', 'REFUND')),
    signed_amount_inr   NUMERIC(12,2) NOT NULL, -- +TOPUP/REFUND, -DEBIT
    reference_id        UUID,
    idempotency_key     TEXT UNIQUE NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_wallet_emp ON client_meal.wallet_ledger(tenant_id, employee_id, created_at DESC);

-- 8. Grants & Row-Level Security
GRANT SELECT, INSERT, UPDATE ON
    erp_menu.menu_items_catalog, erp_menu.company_menus, erp_menu.menu_slots,
    client_meal.client_employees, client_meal.subsidy_policies,
    client_meal.meal_orders, client_meal.qr_coupons
TO inhousefm_app;

-- Wallet ledger is append-only (never UPDATE/DELETE)
GRANT SELECT, INSERT ON client_meal.wallet_ledger TO inhousefm_app;

-- Strict Single-Tenant Policies (Client PII / Wallet / Subsidies NEVER visible to Vendors)
DO $$
DECLARE
    tbl TEXT;
    client_private TEXT[] := ARRAY[
        'client_meal.client_employees',
        'client_meal.subsidy_policies',
        'client_meal.wallet_ledger'
    ];
BEGIN
    FOREACH tbl IN ARRAY client_private LOOP
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format(
            'CREATE POLICY p_client_private_iso ON %s FOR ALL TO inhousefm_app USING (tenant_id = core_platform.current_tenant_id()) WITH CHECK (tenant_id = core_platform.current_tenant_id())',
            tbl
        );
    END LOOP;
END
$$;

-- Vendor-Private Menu Catalog
ALTER TABLE erp_menu.menu_items_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_menu.menu_items_catalog FORCE ROW LEVEL SECURITY;
CREATE POLICY p_menu_catalog_iso ON erp_menu.menu_items_catalog FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

-- Shared Contract Menus: Vendor creates/views own; Client sees & updates approvals once != DRAFT
ALTER TABLE erp_menu.company_menus ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_menu.company_menus FORCE ROW LEVEL SECURITY;
CREATE POLICY p_company_menus_read ON erp_menu.company_menus FOR SELECT TO inhousefm_app
    USING (
        tenant_id = core_platform.current_tenant_id()
        OR (client_org_id = core_platform.current_tenant_id() AND workflow_status <> 'DRAFT')
    );
CREATE POLICY p_company_menus_write ON erp_menu.company_menus FOR INSERT TO inhousefm_app
    WITH CHECK (tenant_id = core_platform.current_tenant_id());
CREATE POLICY p_company_menus_update ON erp_menu.company_menus FOR UPDATE TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id() OR client_org_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id() OR client_org_id = core_platform.current_tenant_id());

ALTER TABLE erp_menu.menu_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_menu.menu_slots FORCE ROW LEVEL SECURITY;
CREATE POLICY p_menu_slots_read ON erp_menu.menu_slots FOR SELECT TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id() OR client_org_id = core_platform.current_tenant_id());
CREATE POLICY p_menu_slots_write ON erp_menu.menu_slots FOR INSERT TO inhousefm_app
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

-- Meal Orders & QR Coupons: Client places/views; Vendor scans & marks REDEEMED ONLY for own vendor_org_id
ALTER TABLE client_meal.meal_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.meal_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY p_meal_orders_iso ON client_meal.meal_orders FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id() OR vendor_org_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id() OR vendor_org_id = core_platform.current_tenant_id());

ALTER TABLE client_meal.qr_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.qr_coupons FORCE ROW LEVEL SECURITY;
CREATE POLICY p_qr_coupons_iso ON client_meal.qr_coupons FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id() OR vendor_org_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id() OR vendor_org_id = core_platform.current_tenant_id());

-- 9. Seed Stage 4B Permissions
INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('vendor.menu:publish', 'erp_menu', 'Draft and submit 5-tier client building menus', 'STANDARD'),
    ('vendor.qr:redeem', 'client_meal', 'Verify and redeem dynamic employee QR meal coupons at counters', 'STANDARD'),
    ('client.employee:manage', 'client_meal', 'Onboard, map badges/subsidies, and offboard client employees', 'CONFIDENTIAL'),
    ('client.menu:approve', 'client_meal', 'Approve or reject submitted vendor building menus', 'STANDARD'),
    ('client.meal:order', 'client_meal', 'Browse published menus, order meals and view own coupons/wallet', 'STANDARD'),
    ('client.guest:approve', 'client_meal', 'Approve visitor/VIP guest meals on department cost center', 'STANDARD')
ON CONFLICT (key) DO NOTHING;

COMMIT;
