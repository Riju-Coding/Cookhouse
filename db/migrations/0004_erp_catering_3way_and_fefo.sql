-- ============================================================================
-- INhouseFM Migration 0004: Catering ERP Core (3-Way Ingredient Map,
-- Versioned Recipes/BOM, Double-Entry FEFO Batch Stock Ledger) + RLS
-- Directly preserves Cookhouse's immutable Master + Dual-Name Toggle design.
-- ============================================================================

BEGIN;

-- 1. Canonical Immutable Vendor Ingredient Master
CREATE TABLE erp_catalog.ingredients (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Vendor Org
    canonical_name    TEXT NOT NULL,
    category          TEXT NOT NULL,
    hsn_code          VARCHAR(10),
    gst_rate_pct      NUMERIC(5,2) NOT NULL DEFAULT 0.00,
    base_uom          VARCHAR(16) NOT NULL, -- g, ml, pcs
    purchase_uom      VARCHAR(16) NOT NULL, -- kg, ltr, case
    uom_factor        NUMERIC(14,6) NOT NULL CHECK (uom_factor > 0),
    storage_condition TEXT NOT NULL CHECK (storage_condition IN ('AMBIENT', 'CHILLER', 'DEEP_FREEZE')),
    shelf_life_days   INTEGER CHECK (shelf_life_days IS NULL OR shelf_life_days > 0),
    allergens         TEXT[] NOT NULL DEFAULT '{}',
    legacy_fs_id      TEXT, -- Original Cookhouse Firestore ingredient ID for Stage 4 sync
    is_active         BOOLEAN NOT NULL DEFAULT true,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, canonical_name)
);
CREATE INDEX idx_ingredients_tenant_active ON erp_catalog.ingredients(tenant_id, is_active);

-- 2. Formal 3-Way Data Reconciliation Bridge (Replaces fragile JSON/Rate settings docs)
CREATE TABLE erp_catalog.ingredient_external_mappings (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    ingredient_id   UUID NOT NULL REFERENCES erp_catalog.ingredients(id) ON DELETE RESTRICT,
    source_system   TEXT NOT NULL CHECK (source_system IN ('LEGACY_SQL', 'STORE_RATE_LIST', 'SUPPLIER_SKU')),
    external_code   TEXT NOT NULL, -- e.g. 'nov_12' or SQL item key
    external_name   TEXT NOT NULL,
    external_uom    TEXT,
    unit_rate       NUMERIC(14,4) CHECK (unit_rate IS NULL OR unit_rate >= 0),
    rate_valid_from DATE,
    confidence      TEXT NOT NULL DEFAULT 'MANUAL',
    mapped_by       UUID REFERENCES core_iam.users(id),
    mapped_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_system, external_code)
);
CREATE INDEX idx_ing_ext_map_ing ON erp_catalog.ingredient_external_mappings(tenant_id, ingredient_id);

-- 3. Recipe Master, Versions & BOM Lines (PPQ + Yield Aware)
CREATE TABLE erp_catalog.recipes (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    recipe_code     TEXT NOT NULL,
    name            TEXT NOT NULL,
    legacy_sql_name TEXT,
    dietary_tag     TEXT NOT NULL CHECK (dietary_tag IN ('VEG', 'NON_VEG', 'EGG', 'VEGAN', 'JAIN')),
    legacy_fs_id    TEXT,
    is_active       BOOLEAN NOT NULL DEFAULT true,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, recipe_code)
);

CREATE TABLE erp_catalog.recipe_versions (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    recipe_id           UUID NOT NULL REFERENCES erp_catalog.recipes(id),
    version_no          INTEGER NOT NULL CHECK (version_no >= 1),
    standard_portions   NUMERIC(10,2) NOT NULL CHECK (standard_portions > 0),
    portion_weight_g    NUMERIC(10,2),
    yield_pct           NUMERIC(5,2) NOT NULL DEFAULT 100.00 CHECK (yield_pct > 0 AND yield_pct <= 100),
    sop_markdown        TEXT,
    status              TEXT NOT NULL CHECK (status IN ('DRAFT', 'APPROVED', 'ARCHIVED')) DEFAULT 'DRAFT',
    effective_from      DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (recipe_id, version_no)
);

CREATE TABLE erp_catalog.recipe_bom_lines (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    recipe_version_id   UUID NOT NULL REFERENCES erp_catalog.recipe_versions(id) ON DELETE CASCADE,
    ingredient_id       UUID NOT NULL REFERENCES erp_catalog.ingredients(id),
    qty_base_uom        NUMERIC(14,4) NOT NULL CHECK (qty_base_uom > 0),
    prep_loss_pct       NUMERIC(5,2) NOT NULL DEFAULT 0.00 CHECK (prep_loss_pct >= 0 AND prep_loss_pct < 100),
    UNIQUE (recipe_version_id, ingredient_id)
);

-- 4. FEFO / FIFO Batch Inventory & Double-Entry Stock Ledger
CREATE TABLE erp_supply.inventory_batches (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    location_id         UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    ingredient_id       UUID NOT NULL REFERENCES erp_catalog.ingredients(id),
    grn_ref_id          UUID,
    batch_number        TEXT NOT NULL,
    mfg_date            DATE,
    expiry_date         DATE NOT NULL,
    unit_cost_base      NUMERIC(14,6) NOT NULL CHECK (unit_cost_base >= 0),
    qty_initial_base    NUMERIC(14,4) NOT NULL CHECK (qty_initial_base > 0),
    qty_remaining_base  NUMERIC(14,4) NOT NULL CHECK (qty_remaining_base >= 0),
    status              TEXT NOT NULL CHECK (status IN ('ACTIVE', 'QUARANTINED', 'CONSUMED', 'DISCARDED')) DEFAULT 'ACTIVE',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_batches_fefo_pick ON erp_supply.inventory_batches(tenant_id, location_id, ingredient_id, expiry_date ASC) WHERE status = 'ACTIVE';

CREATE TABLE erp_supply.stock_ledger_moves (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    batch_id            UUID NOT NULL REFERENCES erp_supply.inventory_batches(id),
    from_location_id    UUID REFERENCES core_tenancy.org_locations(id),
    to_location_id      UUID REFERENCES core_tenancy.org_locations(id),
    move_type           TEXT NOT NULL CHECK (move_type IN ('GRN_IN', 'TRANSFER', 'PRODUCTION_ISSUE', 'WASTAGE', 'ADJUSTMENT')),
    qty_base            NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
    idempotency_key     TEXT UNIQUE NOT NULL,
    reference_type      TEXT,
    reference_id        UUID,
    actor_user_id       UUID NOT NULL REFERENCES core_iam.users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_moves_tenant_time ON erp_supply.stock_ledger_moves(tenant_id, created_at DESC);

-- 5. Grants & Mandatory RLS Policies
GRANT SELECT, INSERT, UPDATE ON
    erp_catalog.ingredients, erp_catalog.ingredient_external_mappings,
    erp_catalog.recipes, erp_catalog.recipe_versions, erp_catalog.recipe_bom_lines,
    erp_supply.inventory_batches
TO inhousefm_app;

-- Stock moves are append-only ledger records (never UPDATE/DELETE)
GRANT SELECT, INSERT ON erp_supply.stock_ledger_moves TO inhousefm_app;

ALTER TABLE erp_catalog.ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_catalog.ingredients FORCE ROW LEVEL SECURITY;
CREATE POLICY p_ing_iso ON erp_catalog.ingredients FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE erp_catalog.ingredient_external_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_catalog.ingredient_external_mappings FORCE ROW LEVEL SECURITY;
CREATE POLICY p_ing_map_iso ON erp_catalog.ingredient_external_mappings FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE erp_catalog.recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_catalog.recipes FORCE ROW LEVEL SECURITY;
CREATE POLICY p_recipes_iso ON erp_catalog.recipes FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE erp_catalog.recipe_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_catalog.recipe_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_recipe_vers_iso ON erp_catalog.recipe_versions FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE erp_catalog.recipe_bom_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_catalog.recipe_bom_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY p_recipe_bom_iso ON erp_catalog.recipe_bom_lines FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE erp_supply.inventory_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_supply.inventory_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY p_batches_iso ON erp_supply.inventory_batches FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

ALTER TABLE erp_supply.stock_ledger_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_supply.stock_ledger_moves FORCE ROW LEVEL SECURITY;
CREATE POLICY p_stock_moves_iso ON erp_supply.stock_ledger_moves FOR ALL TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id());

COMMIT;
