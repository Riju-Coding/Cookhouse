-- ============================================================================
-- INhouseFM Migration 0021: Phase 3 Legacy Menus, Dispatch & Client Sites Bridge
-- Migrates companies/buildings/vendors extensions, areas, cafetarias, assignments,
-- holidays, qr_links, vendor contracts/locations, meal plans, menu items, rules,
-- structure assignments, combined/company menus, repetition logs, updations,
-- approval requests, and daily dispatch 1:1 into Cloud SQL with fail-closed RLS.
-- ============================================================================

BEGIN;

-- ─── 1. Client Sites, Areas, Cafetarias, Assignments, Holidays & QR Links ──────

CREATE TABLE IF NOT EXISTS core_tenancy.legacy_areas (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    area_type       TEXT NOT NULL DEFAULT 'company',
    parent_area_id  TEXT,
    company_id      TEXT,
    building_id     TEXT,
    cafeteria_id    TEXT,
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core_tenancy.legacy_cafetarias (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    company_id      TEXT,
    building_id     TEXT,
    vendor_id       TEXT,
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core_tenancy.legacy_assignments (
    legacy_fs_id    TEXT PRIMARY KEY,
    vendor_id       TEXT,
    company_id      TEXT,
    building_id     TEXT,
    cafetaria_id    TEXT,
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core_tenancy.legacy_holidays (
    legacy_fs_id    TEXT PRIMARY KEY,
    holiday_date    TEXT NOT NULL DEFAULT '',
    name            TEXT NOT NULL DEFAULT '',
    company_id      TEXT,
    building_id     TEXT,
    holiday_type    TEXT NOT NULL DEFAULT 'company',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core_tenancy.legacy_qr_links (
    legacy_fs_id    TEXT PRIMARY KEY,
    company_id      TEXT,
    building_id     TEXT,
    cafe_id         TEXT,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS erp_vendor.legacy_vendor_contracts (
    legacy_fs_id    TEXT PRIMARY KEY,
    vendor_id       TEXT,
    company_id      TEXT,
    contract_number TEXT,
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS erp_vendor.legacy_vendor_locations (
    legacy_fs_id    TEXT PRIMARY KEY,
    vendor_id       TEXT,
    name            TEXT NOT NULL DEFAULT '',
    location_type   TEXT NOT NULL DEFAULT 'base_kitchen',
    is_primary_hq   BOOLEAN NOT NULL DEFAULT false,
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── 2. Menus, Meal Plans, Categories, Rules & Structure Assignments ─────────

CREATE TABLE IF NOT EXISTS client_meal.legacy_menu_catalog (
    entity_type     TEXT NOT NULL CHECK (entity_type IN ('mealPlans', 'subMealPlans', 'categories', 'menuItems')),
    legacy_fs_id    TEXT NOT NULL,
    name            TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active',
    category        TEXT,
    meal_plan_id    TEXT,
    sort_order      INTEGER,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (entity_type, legacy_fs_id)
);

CREATE INDEX IF NOT EXISTS idx_legacy_menu_catalog_lookup
    ON client_meal.legacy_menu_catalog (entity_type, lower(name));

CREATE TABLE IF NOT EXISTS client_meal.legacy_structure_assignments (
    assignment_type TEXT NOT NULL CHECK (assignment_type IN ('structureAssignments', 'mealPlanStructureAssignments')),
    legacy_fs_id    TEXT NOT NULL,
    company_id      TEXT,
    building_id     TEXT,
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (assignment_type, legacy_fs_id)
);

CREATE INDEX IF NOT EXISTS idx_legacy_struct_assign_comp_bldg
    ON client_meal.legacy_structure_assignments (assignment_type, company_id, building_id);

CREATE TABLE IF NOT EXISTS client_meal.legacy_menu_planning_rules (
    legacy_fs_id    TEXT PRIMARY KEY,
    service_id      TEXT NOT NULL DEFAULT '',
    sub_service_id  TEXT NOT NULL DEFAULT '',
    company_id      TEXT,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS client_meal.legacy_combined_menus (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    start_date      TEXT,
    end_date        TEXT,
    status          TEXT NOT NULL DEFAULT 'active',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS client_meal.legacy_company_menus (
    legacy_fs_id     TEXT PRIMARY KEY,
    combined_menu_id TEXT,
    company_id       TEXT,
    building_id      TEXT,
    service_id       TEXT,
    start_date       TEXT,
    end_date         TEXT,
    status           TEXT NOT NULL DEFAULT 'active',
    payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_company_menus_lookup
    ON client_meal.legacy_company_menus (company_id, building_id, combined_menu_id);

CREATE TABLE IF NOT EXISTS client_meal.legacy_repetition_logs (
    legacy_fs_id     TEXT PRIMARY KEY,
    menu_item_id     TEXT,
    company_id       TEXT,
    combined_menu_id TEXT,
    log_date         TEXT,
    payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_rep_logs_item
    ON client_meal.legacy_repetition_logs (menu_item_id, company_id);

CREATE TABLE IF NOT EXISTS client_meal.legacy_updations (
    legacy_fs_id     TEXT PRIMARY KEY,
    menu_id          TEXT,
    company_id       TEXT,
    menu_type        TEXT,
    updation_number  INTEGER NOT NULL DEFAULT 0,
    payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_updations_menu
    ON client_meal.legacy_updations (menu_id, company_id);

CREATE TABLE IF NOT EXISTS client_meal.legacy_approval_requests (
    legacy_fs_id    TEXT PRIMARY KEY,
    request_type    TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'pending',
    company_id      TEXT,
    building_id     TEXT,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS erp_supply.legacy_daily_dispatch (
    legacy_fs_id    TEXT PRIMARY KEY,
    dispatch_date   TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'draft',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── 3. Fail-Closed RLS (Server APIs via withSystemTx only) ───────────────────

REVOKE ALL ON TABLE
    core_tenancy.legacy_areas,
    core_tenancy.legacy_cafetarias,
    core_tenancy.legacy_assignments,
    core_tenancy.legacy_holidays,
    core_tenancy.legacy_qr_links,
    erp_vendor.legacy_vendor_contracts,
    erp_vendor.legacy_vendor_locations,
    client_meal.legacy_menu_catalog,
    client_meal.legacy_structure_assignments,
    client_meal.legacy_menu_planning_rules,
    client_meal.legacy_combined_menus,
    client_meal.legacy_company_menus,
    client_meal.legacy_repetition_logs,
    client_meal.legacy_updations,
    client_meal.legacy_approval_requests,
    erp_supply.legacy_daily_dispatch
FROM PUBLIC;

ALTER TABLE core_tenancy.legacy_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_tenancy.legacy_cafetarias ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_tenancy.legacy_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_tenancy.legacy_holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_tenancy.legacy_qr_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_vendor.legacy_vendor_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_vendor.legacy_vendor_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.legacy_menu_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.legacy_structure_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.legacy_menu_planning_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.legacy_combined_menus ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.legacy_company_menus ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.legacy_repetition_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.legacy_updations ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal.legacy_approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_supply.legacy_daily_dispatch ENABLE ROW LEVEL SECURITY;

COMMIT;
