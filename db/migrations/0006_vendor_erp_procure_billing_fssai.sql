-- ============================================================================
-- INhouseFM Migration 0006: Vendor Management & Full Catering ERP
-- Covers KYB Profiles, Kitchen Crew Medicals, Suppliers, POs, GRN + 3-Way Match,
-- Production Plans (PPQ x MG), Wastage, FSSAI CCP Logs & GST Billing (SAC 996333)
-- ============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS erp_vendor;
GRANT USAGE ON SCHEMA erp_vendor TO inhousefm_app;

-- 1. Vendor KYB & Operational Profiles (`VND-01`)
CREATE TABLE erp_vendor.vendor_profiles (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID UNIQUE NOT NULL REFERENCES core_tenancy.organizations(id),
    fssai_license_no    VARCHAR(20) NOT NULL,
    fssai_license_type  TEXT NOT NULL CHECK (fssai_license_type IN ('BASIC', 'STATE', 'CENTRAL')),
    fssai_valid_until   DATE NOT NULL,
    msme_udyam_no       TEXT,
    bank_account_enc    BYTEA, -- KMS encrypted account + IFSC JSON
    kyb_status          TEXT NOT NULL CHECK (kyb_status IN ('DRAFT', 'SUBMITTED', 'VERIFIED', 'SUSPENDED')) DEFAULT 'DRAFT',
    kyb_verified_by     UUID REFERENCES core_iam.users(id),
    kyb_verified_at     TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Vendor Workforce & FSSAI Medical Fitness Registry (`VND-02`)
CREATE TABLE erp_vendor.vendor_crew (
    id                      UUID PRIMARY KEY,
    tenant_id               UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    kitchen_location_id     UUID REFERENCES core_tenancy.org_locations(id),
    full_name               TEXT NOT NULL,
    role_title              TEXT NOT NULL, -- Chef, Steward, QA, Driver, Supervisor
    phone_e164              TEXT,
    medical_cert_expiry     DATE,
    police_verified         BOOLEAN NOT NULL DEFAULT false,
    status                  TEXT NOT NULL CHECK (status IN ('ACTIVE', 'ON_LEAVE', 'INACTIVE')) DEFAULT 'ACTIVE',
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_vendor_crew_medical ON erp_vendor.vendor_crew(tenant_id, medical_cert_expiry) WHERE status = 'ACTIVE';

-- 3. Suppliers & Rate Contracts (`VND-09`)
CREATE TABLE erp_supply.suppliers (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    legal_name          TEXT NOT NULL,
    gstin               VARCHAR(15),
    fssai_license_no    VARCHAR(20),
    payment_terms_days  INTEGER NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
    lead_time_days      INTEGER NOT NULL DEFAULT 1 CHECK (lead_time_days >= 0),
    contact_email       TEXT,
    contact_phone       TEXT,
    is_active           BOOLEAN NOT NULL DEFAULT true,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, legal_name)
);

-- 4. Purchase Orders (`VND-09`)
CREATE TABLE erp_supply.purchase_orders (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    supplier_id         UUID NOT NULL REFERENCES erp_supply.suppliers(id),
    delivery_loc_id     UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    po_number           TEXT NOT NULL,
    status              TEXT NOT NULL CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PARTIAL_RECEIVED', 'RECEIVED', 'CANCELLED')) DEFAULT 'DRAFT',
    subtotal_amount     NUMERIC(14,2) NOT NULL DEFAULT 0,
    gst_amount          NUMERIC(14,2) NOT NULL DEFAULT 0,
    total_amount        NUMERIC(14,2) NOT NULL DEFAULT 0,
    created_by          UUID NOT NULL REFERENCES core_iam.users(id),
    approved_by         UUID REFERENCES core_iam.users(id),
    approved_at         TIMESTAMPTZ,
    expected_date       DATE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, po_number),
    CONSTRAINT chk_po_sod CHECK (approved_by IS NULL OR approved_by <> created_by)
);

CREATE TABLE erp_supply.purchase_order_lines (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    po_id               UUID NOT NULL REFERENCES erp_supply.purchase_orders(id) ON DELETE CASCADE,
    ingredient_id       UUID NOT NULL REFERENCES erp_catalog.ingredients(id),
    ordered_qty_base    NUMERIC(14,4) NOT NULL CHECK (ordered_qty_base > 0),
    received_qty_base   NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (received_qty_base >= 0),
    unit_price_base     NUMERIC(14,6) NOT NULL CHECK (unit_price_base >= 0),
    gst_rate_pct        NUMERIC(5,2) NOT NULL DEFAULT 0,
    UNIQUE (po_id, ingredient_id)
);

-- 5. Goods Receipt Notes (`GRN` - `VND-10`)
CREATE TABLE erp_supply.grn_receipts (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    po_id               UUID NOT NULL REFERENCES erp_supply.purchase_orders(id),
    location_id         UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    grn_number          TEXT NOT NULL,
    arrival_temp_c      NUMERIC(5,2),
    vehicle_number      TEXT,
    received_by         UUID NOT NULL REFERENCES core_iam.users(id),
    qa_status           TEXT NOT NULL CHECK (qa_status IN ('ACCEPTED', 'PARTIAL_REJECTED', 'REJECTED')) DEFAULT 'ACCEPTED',
    notes               TEXT,
    received_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, grn_number)
);

CREATE TABLE erp_supply.grn_lines (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    grn_id              UUID NOT NULL REFERENCES erp_supply.grn_receipts(id) ON DELETE CASCADE,
    po_line_id          UUID NOT NULL REFERENCES erp_supply.purchase_order_lines(id),
    ingredient_id       UUID NOT NULL REFERENCES erp_catalog.ingredients(id),
    accepted_qty_base   NUMERIC(14,4) NOT NULL CHECK (accepted_qty_base >= 0),
    rejected_qty_base   NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (rejected_qty_base >= 0),
    batch_id            UUID REFERENCES erp_supply.inventory_batches(id)
);

-- 6. Supplier 3-Way Invoice Match (`PO <-> GRN <-> Supplier Bill`)
CREATE TABLE erp_supply.supplier_invoices (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    po_id               UUID NOT NULL REFERENCES erp_supply.purchase_orders(id),
    grn_id              UUID NOT NULL REFERENCES erp_supply.grn_receipts(id),
    supplier_bill_no    TEXT NOT NULL,
    billed_amount       NUMERIC(14,2) NOT NULL CHECK (billed_amount >= 0),
    match_status        TEXT NOT NULL CHECK (match_status IN ('MATCHED', 'MISMATCH_BLOCKED', 'PAID')),
    mismatch_reason     TEXT,
    recorded_by         UUID NOT NULL REFERENCES core_iam.users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, supplier_bill_no, po_id)
);

-- 7. Production KOT Plans (PPQ x MG), Wastage & FSSAI CCP Compliance (`VND-11`, `VND-12`)
CREATE TABLE erp_ops_fin.production_plans (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Vendor Org
    contract_id         UUID REFERENCES core_tenancy.vendor_client_contracts(id),
    kitchen_loc_id      UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    client_bldg_loc_id  UUID REFERENCES core_tenancy.org_locations(id),
    service_date        DATE NOT NULL,
    meal_slot_name      TEXT NOT NULL, -- Breakfast, Lunch, Dinner, Snacks
    recipe_version_id   UUID NOT NULL REFERENCES erp_catalog.recipe_versions(id),
    minimum_guarantee   INTEGER NOT NULL CHECK (minimum_guarantee >= 0),
    planned_portions    INTEGER NOT NULL CHECK (planned_portions >= 0),
    ppq_grams           NUMERIC(10,3), -- Per Person Quantity wrt MG
    status              TEXT NOT NULL CHECK (status IN ('PLANNED', 'IN_PRODUCTION', 'DISPATCHED', 'COMPLETED')) DEFAULT 'PLANNED',
    created_by          UUID NOT NULL REFERENCES core_iam.users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_prod_plans_date ON erp_ops_fin.production_plans(tenant_id, service_date);

CREATE TABLE erp_ops_fin.wastage_logs (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    location_id         UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    ingredient_id       UUID REFERENCES erp_catalog.ingredients(id),
    batch_id            UUID REFERENCES erp_supply.inventory_batches(id),
    waste_category      TEXT NOT NULL CHECK (waste_category IN ('PREP_TRIM', 'OVERPRODUCTION', 'EXPIRY_SPOILAGE', 'TRANSIT_DAMAGE', 'PLATE_WASTE')),
    qty_base            NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
    cost_loss_inr       NUMERIC(14,2) NOT NULL CHECK (cost_loss_inr >= 0),
    reason_notes        TEXT,
    logged_by           UUID NOT NULL REFERENCES core_iam.users(id),
    logged_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE erp_ops_fin.fssai_compliance_logs (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    location_id         UUID NOT NULL REFERENCES core_tenancy.org_locations(id),
    check_kind          TEXT NOT NULL CHECK (check_kind IN ('CHILLER_TEMP', 'FREEZER_TEMP', 'COOK_CORE_TEMP', 'HOLDING_TEMP', 'OIL_TPC', 'HYGIENE_AUDIT', 'SAMPLE_RETENTION')),
    measured_value      NUMERIC(8,2),
    unit                TEXT,
    passed              BOOLEAN NOT NULL,
    notes               TEXT,
    evidence_doc_id     UUID REFERENCES core_platform.documents(id),
    logged_by           UUID NOT NULL REFERENCES core_iam.users(id),
    logged_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. Client-Wise Billing, GST Engine (SAC 996333) & Financial Reconciliation (`VND-13`)
CREATE TABLE erp_ops_fin.client_invoices (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id), -- Vendor Org
    client_org_id       UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    contract_id         UUID NOT NULL REFERENCES core_tenancy.vendor_client_contracts(id),
    invoice_number      TEXT NOT NULL,
    period_start        DATE NOT NULL,
    period_end          DATE NOT NULL,
    supply_type         TEXT NOT NULL CHECK (supply_type IN ('INTRA_STATE_CGST_SGST', 'INTER_STATE_IGST')),
    tax_mode            TEXT NOT NULL CHECK (tax_mode IN ('GST_5_NO_ITC', 'GST_18_WITH_ITC')),
    sac_code            VARCHAR(10) NOT NULL DEFAULT '996333',
    taxable_amount      NUMERIC(14,2) NOT NULL CHECK (taxable_amount >= 0),
    cgst_amount         NUMERIC(14,2) NOT NULL DEFAULT 0,
    sgst_amount         NUMERIC(14,2) NOT NULL DEFAULT 0,
    igst_amount         NUMERIC(14,2) NOT NULL DEFAULT 0,
    total_invoice_amt   NUMERIC(14,2) NOT NULL CHECK (total_invoice_amt >= 0),
    recon_status        TEXT NOT NULL CHECK (recon_status IN ('DRAFT', 'SENT_FOR_RECON', 'DISPUTED', 'APPROVED_FINAL', 'PAID')) DEFAULT 'DRAFT',
    created_by          UUID NOT NULL REFERENCES core_iam.users(id),
    finalized_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, invoice_number)
);

CREATE TABLE erp_ops_fin.client_invoice_lines (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES core_tenancy.organizations(id),
    invoice_id          UUID NOT NULL REFERENCES erp_ops_fin.client_invoices(id) ON DELETE CASCADE,
    service_label       TEXT NOT NULL,
    mg_count            INTEGER NOT NULL DEFAULT 0,
    actual_count        INTEGER NOT NULL DEFAULT 0,
    billable_count      INTEGER NOT NULL CHECK (billable_count >= 0),
    rate_per_meal       NUMERIC(12,2) NOT NULL CHECK (rate_per_meal >= 0),
    line_amount         NUMERIC(14,2) NOT NULL CHECK (line_amount >= 0)
);

-- 9. Grants & Strict FORCE ROW LEVEL SECURITY on All New Vendor ERP Tables
GRANT SELECT, INSERT, UPDATE ON
    erp_vendor.vendor_profiles, erp_vendor.vendor_crew,
    erp_supply.suppliers, erp_supply.purchase_orders, erp_supply.purchase_order_lines,
    erp_supply.grn_receipts, erp_supply.grn_lines, erp_supply.supplier_invoices,
    erp_ops_fin.production_plans, erp_ops_fin.wastage_logs,
    erp_ops_fin.fssai_compliance_logs, erp_ops_fin.client_invoices, erp_ops_fin.client_invoice_lines
TO inhousefm_app;

-- Vendor-Private Tables
DO $$
DECLARE
    tbl TEXT;
    tables TEXT[] := ARRAY[
        'erp_vendor.vendor_profiles',
        'erp_vendor.vendor_crew',
        'erp_supply.suppliers',
        'erp_supply.purchase_orders',
        'erp_supply.purchase_order_lines',
        'erp_supply.grn_receipts',
        'erp_supply.grn_lines',
        'erp_supply.supplier_invoices',
        'erp_ops_fin.production_plans',
        'erp_ops_fin.wastage_logs',
        'erp_ops_fin.fssai_compliance_logs',
        'erp_ops_fin.client_invoice_lines'
    ];
BEGIN
    FOREACH tbl IN ARRAY tables LOOP
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format(
            'CREATE POLICY p_tenant_iso ON %s FOR ALL TO inhousefm_app USING (tenant_id = core_platform.current_tenant_id()) WITH CHECK (tenant_id = core_platform.current_tenant_id())',
            tbl
        );
    END LOOP;
END
$$;

-- B2B Shared Invoice Visibility: Vendor owns & drafts, Client views/reconciles contracted bills ONLY
ALTER TABLE erp_ops_fin.client_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_ops_fin.client_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY p_client_invoices_b2b ON erp_ops_fin.client_invoices
    FOR SELECT TO inhousefm_app
    USING (
        tenant_id = core_platform.current_tenant_id()
        OR (client_org_id = core_platform.current_tenant_id() AND recon_status <> 'DRAFT')
    );
CREATE POLICY p_client_invoices_vendor_write ON erp_ops_fin.client_invoices
    FOR INSERT TO inhousefm_app
    WITH CHECK (tenant_id = core_platform.current_tenant_id());
CREATE POLICY p_client_invoices_vendor_update ON erp_ops_fin.client_invoices
    FOR UPDATE TO inhousefm_app
    USING (tenant_id = core_platform.current_tenant_id() OR client_org_id = core_platform.current_tenant_id())
    WITH CHECK (tenant_id = core_platform.current_tenant_id() OR client_org_id = core_platform.current_tenant_id());

-- 10. Seed Granular ERP Permissions
INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('erp.vendor:manage', 'erp', 'Manage vendor KYB profile and crew roster', 'CONFIDENTIAL'),
    ('erp.recipe:manage', 'erp', 'Create and version recipes, BOMs, nutrition and allergens', 'STANDARD'),
    ('erp.costing:read', 'erp', 'View food costing and recipe gross margins', 'CONFIDENTIAL'),
    ('erp.procurement:manage', 'erp', 'Manage suppliers, POs, GRNs and 3-way match', 'CONFIDENTIAL'),
    ('erp.procurement:approve', 'erp', 'Approve supplier Purchase Orders (SoD guarded)', 'CONFIDENTIAL'),
    ('erp.production:manage', 'erp', 'Manage kitchen KOT production plans and wastage logs', 'STANDARD'),
    ('erp.fssai:log', 'erp', 'Record FSSAI CCP temperatures and hygiene inspections', 'STANDARD'),
    ('erp.billing:manage', 'erp', 'Draft GST invoices and financial reconciliations', 'CONFIDENTIAL')
ON CONFLICT (key) DO NOTHING;

-- Attach ERP permissions to Vendor roles cleanly
INSERT INTO core_iam.role_permissions (role_id, permission_key)
SELECT r.id, p.key
FROM core_iam.roles r
CROSS JOIN core_iam.permissions p
WHERE r.slug = 'vendor_owner'
  AND r.tenant_id IS NULL
  AND p.key LIKE 'erp.%'
ON CONFLICT DO NOTHING;

INSERT INTO core_iam.role_permissions (role_id, permission_key)
SELECT r.id, p.key
FROM core_iam.roles r
CROSS JOIN core_iam.permissions p
WHERE r.slug = 'vendor_kitchen_manager'
  AND r.tenant_id IS NULL
  AND p.key IN ('erp.recipe:manage', 'erp.production:manage', 'erp.fssai:log')
ON CONFLICT DO NOTHING;

COMMIT;
