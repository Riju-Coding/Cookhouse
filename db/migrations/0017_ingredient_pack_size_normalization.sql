-- ============================================================================
-- INhouseFM Migration 0017: Pack Net Size & Container Normalization Support
-- Enables fixed-size packs (e.g. 230 gm Bottle/Packet) in Vendor Catalog ERP
-- ============================================================================

BEGIN;

ALTER TABLE erp_catalog.ingredients
    ADD COLUMN IF NOT EXISTS pack_net_qty NUMERIC(12,4) CHECK (pack_net_qty IS NULL OR pack_net_qty > 0),
    ADD COLUMN IF NOT EXISTS pack_net_unit VARCHAR(16);

COMMIT;
