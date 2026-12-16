-- ============================================================================
-- INhouseFM Migration 0020: Phase 2 Legacy ERP, 3-Way Linkup, Recipes & Stock Bridge
-- Stores Cookhouse catalog hierarchies, ingredients, store rate mappings, recipes,
-- services/departments, and daily opening/purchase/consumption/issue ledgers 1:1
-- in PostgreSQL so ERP & Stock Management run on Cloud SQL without breaking Phases 3-4.
-- ============================================================================

BEGIN;

-- 1. Unified Catalog Entities (`templates`, `brands`, `subBrands`, `types`, `defaults`,
--    `gps`, `subgps`, `typeDefaults`, `taxTemplates`, `suppliers`, `services`, `subServices`)
CREATE TABLE IF NOT EXISTS erp_catalog.legacy_catalog_entities (
    entity_type     TEXT NOT NULL,
    legacy_fs_id    TEXT NOT NULL,
    name            TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active',
    sort_order      INTEGER,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (entity_type, legacy_fs_id)
);

CREATE INDEX IF NOT EXISTS idx_legacy_catalog_type_name
    ON erp_catalog.legacy_catalog_entities (entity_type, lower(name));

-- 2. Legacy Master Ingredients (1:1 with Firestore `ingredients`, preserving pack/rate/history fields)
CREATE TABLE IF NOT EXISTS erp_catalog.legacy_ingredients (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    template_id     TEXT NOT NULL DEFAULT '',
    brand_id        TEXT NOT NULL DEFAULT '',
    u1              TEXT NOT NULL DEFAULT '',
    u1_price        NUMERIC(14,4),
    maintain_stock  BOOLEAN NOT NULL DEFAULT true,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_ingredients_name
    ON erp_catalog.legacy_ingredients (lower(name));

CREATE INDEX IF NOT EXISTS idx_legacy_ingredients_template
    ON erp_catalog.legacy_ingredients (template_id);

-- 3. Store Rate List 3-Way Mappings (`settings/nov_2026_rate_mappings`)
CREATE TABLE IF NOT EXISTS erp_catalog.legacy_rate_mappings (
    sheet_key       TEXT PRIMARY KEY,
    sheet_item_name TEXT NOT NULL DEFAULT '',
    master_id       TEXT,
    master_name     TEXT,
    status          TEXT NOT NULL DEFAULT 'UNMATCHED',
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_rate_mappings_master
    ON erp_catalog.legacy_rate_mappings (master_id)
    WHERE master_id IS NOT NULL AND master_id <> '';

-- 4. Legacy Recipes & Recipe Master (`recipeMaster` + `recipes`, including Old SQL 3-Way Ingredient Links)
CREATE TABLE IF NOT EXISTS erp_catalog.legacy_recipes (
    source_collection TEXT NOT NULL DEFAULT 'recipeMaster',
    legacy_fs_id      TEXT NOT NULL,
    name              TEXT NOT NULL DEFAULT '',
    menu_item_id      TEXT,
    old_sql_id        TEXT,
    ingredients       JSONB NOT NULL DEFAULT '[]'::jsonb,
    payload           JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (source_collection, legacy_fs_id)
);

CREATE INDEX IF NOT EXISTS idx_legacy_recipes_name
    ON erp_catalog.legacy_recipes (source_collection, lower(name));

-- 5. Stock Issue Departments / Cost Centers (`stock_issue_departments`)
CREATE TABLE IF NOT EXISTS erp_supply.legacy_stock_departments (
    legacy_fs_id    TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    code            TEXT,
    type            TEXT NOT NULL DEFAULT 'kitchen_section',
    is_active       BOOLEAN NOT NULL DEFAULT true,
    sort_order      INTEGER NOT NULL DEFAULT 100,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Opening Stock Snapshots (`stock_opening_snapshots`)
CREATE TABLE IF NOT EXISTS erp_supply.legacy_stock_opening_snapshots (
    legacy_fs_id    TEXT PRIMARY KEY,
    effective_date  DATE NOT NULL,
    ingredient_id   TEXT NOT NULL,
    ingredient_name TEXT NOT NULL DEFAULT '',
    opening_qty     NUMERIC(16,4) NOT NULL DEFAULT 0,
    unit            TEXT NOT NULL DEFAULT 'Kg',
    rate            NUMERIC(14,4) NOT NULL DEFAULT 0,
    opening_amount  NUMERIC(16,4) NOT NULL DEFAULT 0,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_stock_open_date_ing
    ON erp_supply.legacy_stock_opening_snapshots (effective_date, ingredient_id);

-- 7. Stock Purchases Ledger (`stock_purchases`)
CREATE TABLE IF NOT EXISTS erp_supply.legacy_stock_purchases (
    legacy_fs_id    TEXT PRIMARY KEY,
    tx_date         DATE NOT NULL,
    ingredient_id   TEXT NOT NULL,
    ingredient_name TEXT NOT NULL DEFAULT '',
    qty             NUMERIC(16,4) NOT NULL DEFAULT 0,
    unit            TEXT NOT NULL DEFAULT 'Kg',
    rate            NUMERIC(14,4) NOT NULL DEFAULT 0,
    amount          NUMERIC(16,4) NOT NULL DEFAULT 0,
    supplier_id     TEXT,
    supplier_name   TEXT,
    invoice_no      TEXT,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_stock_purch_date_ing
    ON erp_supply.legacy_stock_purchases (tx_date, ingredient_id);

-- 8. Stock Consumptions Ledger (`stock_consumptions`)
CREATE TABLE IF NOT EXISTS erp_supply.legacy_stock_consumptions (
    legacy_fs_id    TEXT PRIMARY KEY,
    tx_date         DATE NOT NULL,
    ingredient_id   TEXT NOT NULL,
    ingredient_name TEXT NOT NULL DEFAULT '',
    qty             NUMERIC(16,4) NOT NULL DEFAULT 0,
    unit            TEXT NOT NULL DEFAULT 'Kg',
    rate            NUMERIC(14,4) NOT NULL DEFAULT 0,
    amount          NUMERIC(16,4) NOT NULL DEFAULT 0,
    source          TEXT,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_stock_cons_date_ing
    ON erp_supply.legacy_stock_consumptions (tx_date, ingredient_id);

-- 9. Stock Issues = Consumption Outflow Ledger (`stock_issues`)
CREATE TABLE IF NOT EXISTS erp_supply.legacy_stock_issues (
    legacy_fs_id    TEXT PRIMARY KEY,
    tx_date         DATE NOT NULL,
    ingredient_id   TEXT NOT NULL,
    ingredient_name TEXT NOT NULL DEFAULT '',
    qty             NUMERIC(16,4) NOT NULL DEFAULT 0,
    unit            TEXT NOT NULL DEFAULT 'Kg',
    rate            NUMERIC(14,4) NOT NULL DEFAULT 0,
    amount          NUMERIC(16,4) NOT NULL DEFAULT 0,
    target_type     TEXT,
    issue_category  TEXT,
    department_id   TEXT,
    department_name TEXT,
    service_id      TEXT,
    service_name    TEXT,
    company_id      TEXT,
    company_name    TEXT,
    issued_to       TEXT,
    slip_no         TEXT,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legacy_stock_issues_date_ing
    ON erp_supply.legacy_stock_issues (tx_date, ingredient_id);

-- Fail-closed security: server APIs access these strictly via withSystemTx
REVOKE ALL ON TABLE
    erp_catalog.legacy_catalog_entities,
    erp_catalog.legacy_ingredients,
    erp_catalog.legacy_rate_mappings,
    erp_catalog.legacy_recipes,
    erp_supply.legacy_stock_departments,
    erp_supply.legacy_stock_opening_snapshots,
    erp_supply.legacy_stock_purchases,
    erp_supply.legacy_stock_consumptions,
    erp_supply.legacy_stock_issues
FROM PUBLIC;

ALTER TABLE erp_catalog.legacy_catalog_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_catalog.legacy_ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_catalog.legacy_rate_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_catalog.legacy_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_supply.legacy_stock_departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_supply.legacy_stock_opening_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_supply.legacy_stock_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_supply.legacy_stock_consumptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_supply.legacy_stock_issues ENABLE ROW LEVEL SECURITY;

COMMIT;
