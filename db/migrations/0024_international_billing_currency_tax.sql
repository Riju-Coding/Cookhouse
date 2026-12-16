-- ============================================================================
-- INhouseFM Migration 0024: International Multi-Currency & Regional Tax Billing
-- Extends erp_ops_fin.client_invoices for GST (IN), VAT (AE/SA/GB/EU),
-- and Sales Tax (US) while preserving all existing INR/GST defaults.
-- ============================================================================

BEGIN;

ALTER TABLE erp_ops_fin.client_invoices
    ADD COLUMN IF NOT EXISTS region_preset VARCHAR(8) NOT NULL DEFAULT 'IN',
    ADD COLUMN IF NOT EXISTS currency_code VARCHAR(8) NOT NULL DEFAULT 'INR',
    ADD COLUMN IF NOT EXISTS tax_regime TEXT NOT NULL DEFAULT 'GST',
    ADD COLUMN IF NOT EXISTS tax_rate_pct NUMERIC(6,2) NOT NULL DEFAULT 5,
    ADD COLUMN IF NOT EXISTS other_tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0;

COMMIT;
