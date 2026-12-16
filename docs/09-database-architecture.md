# 09 — Relational Database Architecture & Domain Model Proposal

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\09-database-architecture.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Engine:** PostgreSQL 16+ (ACID transactions, Composite Keys, JSONB with GIN indices, Native Range Partitioning, Row-Level Security)

---

## 1. Logical Schema Segmentation

All tables reside inside one PostgreSQL cluster partitioned logically into clear domain schemas (`Modular Monolith Schema Isolation`):

| Schema | Responsibility |
| :--- | :--- |
| `core_iam` | Users, credentials, MFA devices, sessions, refresh tokens, roles, permissions, role assignments |
| `core_tenancy` | Organizations (`OPERATOR`, `VENDOR`, `CLIENT`), legal entities, sites, buildings, cafeterias, B2B vendor-client contracts |
| `core_work` | Polymorphic base `work_items`, `work_comments`, `approval_chains`, `approval_steps`, `sla_definitions`, `work_item_slas` |
| `core_platform` | `audit_logs` (partitioned), `documents`, `notifications`, `outbox_events`, `feature_flags`, `configs` |
| `erp_catalog` | Ingredient masters, UOM conversions, 3-way mappings (`sql`/`rate_card`/`master`), effective-dated rate cards, versioned recipes, BOMs, allergens |
| `erp_supply` | Suppliers, procurement indents, POs, PO lines, GRNs, double-entry `inventory_locations` & `stock_moves`, `inventory_batches` (FEFO) |
| `erp_ops_fin` | Production KOTs, PPQ/MG plans, dispatch manifests, wastage logs, FSSAI CCP inspection records, client invoices, GST tax lines, reconciliations |
| `client_meal` | Client employee directory, subsidy rules, 5-tier menus, immutable `menu_versions`, meal pre-orders, QR coupons, redemptions, guest requests, tuckshop & wallet ledger |
| `hrms` | Internal employees, org chart (`reporting_manager_id`), shifts, geofenced attendance, leave/WFH balances & requests, appraisals, recruitment |
| `hrms_restricted` | Separate schema holding confidential compensation, tax/PAN, bank details, medical docs—isolated via strict grants & ABAC policies |
| `itsm` | Ticket extension metadata (`incident`, `problem`, `change_request`, `service_request`), KB articles, service catalog definitions, assignment groups |
| `projects` | Projects, milestones, tasks, dependencies, timesheets/worklogs, project budgets |
| `itam_grc` | Hardware/software assets, allocations, warranties, CMDB asset dependency edges, risk register, compliance controls & CAPAs |
| `devops` | Encrypted GitHub/GitLab/Jenkins integration links, repos, PRs, commits, CI runs, environments, deployments linked to `core_work` Change Requests |

---

## 2. Core Cross-Ecosystem Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    ORGANIZATIONS ||--o{ ORG_LOCATIONS : has
    ORGANIZATIONS ||--o{ ORG_MEMBERSHIPS : grants
    USERS ||--o{ ORG_MEMBERSHIPS : holds
    ORGANIZATIONS ||--o{ VENDOR_CLIENT_CONTRACTS : vendor_side
    ORGANIZATIONS ||--o{ VENDOR_CLIENT_CONTRACTS : client_side

    VENDOR_CLIENT_CONTRACTS ||--o{ CONTRACT_BUILDINGS : covers
    ORG_LOCATIONS ||--o{ CONTRACT_BUILDINGS : assigned_to

    INGREDIENTS ||--o{ INGREDIENT_EXTERNAL_MAPPINGS : reconciles_3way
    INGREDIENTS ||--o{ RECIPE_BOM_LINES : used_in
    RECIPES ||--o{ RECIPE_VERSIONS : versions
    RECIPE_VERSIONS ||--o{ RECIPE_BOM_LINES : contains

    MENU_VERSIONS ||--o{ MENU_SLOTS : organizes
    MENU_SLOTS }o--|| RECIPE_VERSIONS : serves
    CLIENT_EMPLOYEES ||--o{ MEAL_ORDERS : places
    MEAL_ORDERS ||--|| QR_COUPONS : issues
    MEAL_ORDERS }o--|| MENU_SLOTS : selects

    SUPPLIER_POS ||--o{ GRN_RECEIPTS : receives
    GRN_RECEIPTS ||--o{ INVENTORY_BATCHES : creates_fefo
    INVENTORY_BATCHES ||--o{ STOCK_LEDGER_MOVES : debits_credits

    WORK_ITEMS ||--o{ APPROVAL_STEPS : requires
    WORK_ITEMS ||--o{ WORK_ITEM_SLAS : tracks
    WORK_ITEMS ||--o{ WORK_COMMENTS : discusses
    WORK_ITEMS ||--o{ DEPLOYMENT_RECORDS : cab_governs
```

---

## 3. Initial Core PostgreSQL DDL Proposal (Key Anchors)

> Note: Full Prisma/Drizzle migrations will be finalized in Stage 2 after schema review. All timestamps use `TIMESTAMPTZ`; money values strictly use `NUMERIC(14,4)` (or `BIGINT` minor paise units); UUIDv7 primary keys prevent B-tree index fragmentation.

```sql
-- ============================================================
-- 1. CORE TENANCY & MULTI-CONTEXT IDENTITY
-- ============================================================
CREATE SCHEMA IF NOT EXISTS core_tenancy;
CREATE SCHEMA IF NOT EXISTS core_iam;
CREATE SCHEMA IF NOT EXISTS core_work;
CREATE SCHEMA IF NOT EXISTS erp_catalog;
CREATE SCHEMA IF NOT EXISTS erp_supply;
CREATE SCHEMA IF NOT EXISTS client_meal;

CREATE TYPE core_tenancy.org_type AS ENUM ('PLATFORM_OPERATOR', 'VENDOR', 'CLIENT');
CREATE TYPE core_tenancy.org_status AS ENUM ('ONBOARDING', 'ACTIVE', 'SUSPENDED', 'ARCHIVED');

CREATE TABLE core_tenancy.organizations (
    id              UUID PRIMARY KEY,
    parent_org_id   UUID REFERENCES core_tenancy.organizations(id),
    org_type        core_tenancy.org_type NOT NULL,
    legal_name      TEXT NOT NULL,
    display_name    TEXT NOT NULL,
    slug            TEXT UNIQUE NOT NULL,
    gstin           VARCHAR(15),
    pan             VARCHAR(10),
    fssai_license   VARCHAR(20),
    timezone        TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    status          core_tenancy.org_status NOT NULL DEFAULT 'ONBOARDING',
    settings_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Unified physical/logical hierarchy: Vendor Kitchens + Client Sites -> Buildings -> Cafeterias
CREATE TABLE core_tenancy.org_locations (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    parent_id       UUID REFERENCES core_tenancy.org_locations(id),
    location_kind   TEXT NOT NULL CHECK (location_kind IN (
                        'SITE', 'BUILDING', 'CAFETERIA', 'COUNTER',
                        'CENTRAL_KITCHEN', 'SITE_KITCHEN', 'WAREHOUSE', 'COLD_ROOM'
                    )),
    name            TEXT NOT NULL,
    code            TEXT,
    geo_lat         NUMERIC(9,6),
    geo_lng         NUMERIC(9,6),
    geofence_m      INTEGER,
    capacity        INTEGER,
    is_active       BOOLEAN NOT NULL DEFAULT true,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_org_locations_tenant ON core_tenancy.org_locations(tenant_id, location_kind);

CREATE TABLE core_iam.users (
    id              UUID PRIMARY KEY,
    email           TEXT UNIQUE,
    phone_e164      TEXT UNIQUE,
    full_name       TEXT NOT NULL,
    password_hash   TEXT, -- Argon2id when local password enabled
    mfa_enabled     BOOLEAN NOT NULL DEFAULT false,
    status          TEXT NOT NULL CHECK (status IN ('INVITED', 'ACTIVE', 'LOCKED', 'DISABLED')),
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Multi-Context Membership: One human can belong to multiple orgs with distinct roles & building scopes
CREATE TABLE core_iam.org_memberships (
    id              UUID PRIMARY KEY,
    user_id         UUID NOT NULL REFERENCES core_iam.users(id),
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    employee_code   TEXT,
    department      TEXT,
    designation     TEXT,
    scoped_loc_ids  UUID[] NOT NULL DEFAULT '{}', -- ABAC restriction to specific buildings/kitchens
    status          TEXT NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'OFFBOARDED')),
    effective_from  DATE NOT NULL DEFAULT CURRENT_DATE,
    effective_to    DATE,
    UNIQUE (user_id, tenant_id)
);
CREATE INDEX idx_memberships_tenant ON core_iam.org_memberships(tenant_id, user_id);

-- Tri-Party B2B Service Contract Graph
CREATE TABLE core_tenancy.vendor_client_contracts (
    id              UUID PRIMARY KEY,
    vendor_org_id   UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    client_org_id   UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    contract_code   TEXT NOT NULL,
    tax_mode        TEXT NOT NULL CHECK (tax_mode IN ('GST_5_NO_ITC', 'GST_18_WITH_ITC')),
    sac_code        VARCHAR(10) NOT NULL DEFAULT '996333',
    effective_from  DATE NOT NULL,
    effective_to    DATE,
    mg_policy_json  JSONB NOT NULL, -- Min guarantee rules, penalty slabs, cutoff hours
    status          TEXT NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'SUSPENDED', 'EXPIRED')),
    UNIQUE (vendor_org_id, client_org_id, contract_code)
);

-- ============================================================
-- 2. POLYMORPHIC WORK ENGINE (ServiceNow task pattern)
-- ============================================================
CREATE TABLE core_work.work_items (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    counterparty_org_id UUID REFERENCES core_tenancy.organizations(id), -- Set for B2B vendor-client complaints/menu requests
    work_type           TEXT NOT NULL CHECK (work_type IN (
                            'INCIDENT', 'SERVICE_REQUEST', 'PROBLEM', 'CHANGE_REQUEST',
                            'MENU_REVISION', 'VENDOR_ONBOARDING', 'CAPA', 'HR_LEAVE_WFH',
                            'PROJECT_TASK', 'PURCHASE_APPROVAL'
                        )),
    ticket_number       TEXT NOT NULL,
    title               TEXT NOT NULL,
    description         TEXT,
    status              TEXT NOT NULL,
    priority            SMALLINT NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
    confidentiality     TEXT NOT NULL DEFAULT 'STANDARD' CHECK (confidentiality IN ('STANDARD', 'CONFIDENTIAL', 'HR_RESTRICTED')),
    location_id         UUID REFERENCES core_tenancy.org_locations(id),
    requester_user_id   UUID NOT NULL REFERENCES core_iam.users(id),
    assigned_group_id   UUID,
    assigned_user_id    UUID REFERENCES core_iam.users(id),
    parent_work_id      UUID REFERENCES core_work.work_items(id),
    extension_data      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, ticket_number)
);
CREATE INDEX idx_work_items_tenant_queue ON core_work.work_items(tenant_id, work_type, status, priority);

-- ============================================================
-- 3. CATERING ERP: 3-WAY INGREDIENT MAP, FEFO BATCHES & LEDGER
-- ============================================================
CREATE TABLE erp_catalog.ingredients (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Vendor Org
    canonical_name    TEXT NOT NULL,
    category          TEXT NOT NULL,
    hsn_code          VARCHAR(10),
    gst_rate_pct      NUMERIC(5,2) NOT NULL DEFAULT 0,
    base_uom          VARCHAR(16) NOT NULL, -- g, ml, pcs
    purchase_uom      VARCHAR(16) NOT NULL, -- kg, l, box
    uom_factor        NUMERIC(14,6) NOT NULL CHECK (uom_factor > 0),
    storage_condition TEXT NOT NULL CHECK (storage_condition IN ('AMBIENT', 'CHILLER', 'DEEP_FREEZE')),
    shelf_life_days   INTEGER,
    allergens         TEXT[] NOT NULL DEFAULT '{}',
    is_active         BOOLEAN NOT NULL DEFAULT true,
    UNIQUE (tenant_id, canonical_name)
);

-- Replaces fragile JSON maps with normalized 3-Way Data Linkup
CREATE TABLE erp_catalog.ingredient_external_mappings (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    ingredient_id   UUID NOT NULL REFERENCES erp_catalog.ingredients(id),
    source_system   TEXT NOT NULL CHECK (source_system IN ('LEGACY_SQL', 'STORE_RATE_LIST', 'SUPPLIER_SKU')),
    external_code   TEXT NOT NULL,
    external_name   TEXT NOT NULL,
    external_uom    TEXT,
    unit_rate       NUMERIC(14,4),
    rate_valid_from DATE,
    confidence      TEXT NOT NULL DEFAULT 'MANUAL',
    mapped_by       UUID REFERENCES core_iam.users(id),
    mapped_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, source_system, external_code)
);

-- FEFO Batch & Double-Entry Stock Ledger (No blind qty mutation)
CREATE TABLE erp_supply.inventory_batches (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    location_id       UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    ingredient_id     UUID NOT NULL REFERENCES erp_catalog.ingredients(id),
    grn_id            UUID,
    batch_number      TEXT NOT NULL,
    mfg_date          DATE,
    expiry_date       DATE NOT NULL,
    unit_cost_base    NUMERIC(14,6) NOT NULL,
    qty_remaining     NUMERIC(14,4) NOT NULL CHECK (qty_remaining >= 0),
    status            TEXT NOT NULL CHECK (status IN ('ACTIVE', 'QUARANTINED', 'CONSUMED', 'DISCARDED'))
);
CREATE INDEX idx_batches_fefo ON erp_supply.inventory_batches(tenant_id, location_id, ingredient_id, expiry_date) WHERE status = 'ACTIVE';

CREATE TABLE erp_supply.stock_ledger_moves (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    batch_id          UUID NOT NULL REFERENCES erp_supply.inventory_batches(id),
    from_location_id  UUID REFERENCES core_tenancy.org_locations(id), -- NULL on Supplier GRN
    to_location_id    UUID REFERENCES core_tenancy.org_locations(id), -- NULL on Production Consumption/Waste
    move_type         TEXT NOT NULL CHECK (move_type IN ('GRN_IN', 'TRANSFER', 'PRODUCTION_ISSUE', 'WASTAGE', 'ADJUSTMENT')),
    qty_base          NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
    reference_type    TEXT,
    reference_id      UUID,
    actor_user_id     UUID NOT NULL REFERENCES core_iam.users(id),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 4. Partitioning, Archival & Migration Discipline
- High-growth append tables (`core_platform.audit_logs`, `client_meal.meal_orders`, `erp_supply.stock_ledger_moves`) are designed for **declarative monthly PostgreSQL range partitioning** (`PARTITION BY RANGE (created_at)`) once row counts cross ~5M rows/year.
- Schema changes occur **strictly via versioned migration scripts** (`Prisma Migrate` or `Drizzle Kit` checked into Git), never via ad-hoc manual DDL edits in production.
