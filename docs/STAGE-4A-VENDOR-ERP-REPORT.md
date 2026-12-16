# Stage 4A Completion Report — Vendor Management & Catering ERP Core

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\STAGE-4A-VENDOR-ERP-REPORT.md`  
**Status:** Complete — **Awaiting Explicit GATE 4 Review** before Stage 4B (Client Organization, 5-Tier Menu Governance, Subsidies & QR Coupons)  
**Target Codebase:** `C:\COOKHOUSEADMIN-MAIN` (All existing live Cookhouse Firestore routes preserved intact)

---

## 1. What Was Implemented

### Infrastructure Provisioned (WSL2 Ubuntu-22.04 Native Services — No Windows Reboot Required)
- Installed and configured **PostgreSQL 14.24**, **PgBouncer 1.16.1**, and **Redis 6.0.16** inside WSL2 (`Ubuntu-22.04`).
- Created databases `inhousefm` and `inhousefm_test` owned by `inhousefm_migrator`, exposed TCP `5432` and Redis `6379`.

### Database Migration (`db/migrations/0006_vendor_erp_procure_billing_fssai.sql`)
- Created `erp_vendor` schema + extended `erp_supply` and `erp_ops_fin` schemas with **13 new tables**: `vendor_profiles`, `vendor_crew`, `suppliers`, `purchase_orders`, `purchase_order_lines`, `grn_receipts`, `grn_lines`, `supplier_invoices`, `production_plans`, `wastage_logs`, `fssai_compliance_logs`, `client_invoices`, `client_invoice_lines`.
- Applied `ENABLE` + `FORCE ROW LEVEL SECURITY` across all Vendor-private tables (`tenant_id = core_platform.current_tenant_id()`) and B2B invoice projection RLS (`client_invoices` visible to Vendor + contracted Client once `recon_status <> 'DRAFT'`).
- Added database `CHECK` Separation of Duties on Purchase Orders (`chk_po_sod`) and seeded `erp.*` RBAC permissions.

### Domain Services (`src/modules/vendor-erp/`)
1. **`catalog.service.ts` (`VND-04`..`VND-07`):** Canonical immutable `ingredients` master, `upsertThreeWayMapping` (`LEGACY_SQL` + `STORE_RATE_LIST` + `SUPPLIER_SKU`), `getThreeWayReconciliationView` with live `MASTER | LEGACY_SQL | STORE_RATE_LIST` dual-name toggle display, versioned `createRecipeWithBom`, and deterministic ₹ costing + allergen rollup (`computeRecipeCostingAndAllergens`) accounting for UOM factor + `prep_loss_pct`.
2. **`supply.service.ts` (`VND-09`..`VND-10`):** Suppliers, PO creation & SoD approval (`approvePurchaseOrder`), atomic GRN receiving generating FEFO `inventory_batches` + append-only `stock_ledger_moves`, strict unexpired `issueStockFefo` (exclusions for expired batches, ordered `expiry_date ASC FOR UPDATE`), and 3-Way Invoice Match (`verifyAndRecordSupplierInvoice` blocking bills `> 101%` of accepted GRN value + committing `MISMATCH_BLOCKED` audit history).
3. **`operations-billing.service.ts` (`VND-11`..`VND-13`):** Daily Production Plans computing `ppq_grams` relative to `minimum_guarantee`, wastage logging, FSSAI CCP temperature/hygiene logs, and GST Billing Engine (`SAC 996333`, `5% no ITC` vs `18% with ITC`, intra-state `CGST+SGST` vs inter-state `IGST`, `max(MG, Actual)` billing counts).

### Versioned APIs (`/api/v1/vendor/*`) & UI (`/admin/inhouse-vendor-erp`)
- Implemented routes: `/api/v1/vendor/ingredients`, `/ingredients/map-3way`, `/recipes`, `/recipes/[versionId]/costing`, `/suppliers`, `/purchase-orders`, `/purchase-orders/[id]/approve`, `/grn`, `/stock/issue-fefo`, `/invoices/supplier-match`, `/production`, `/fssai-logs`, `/invoices/client`.
- Added `/admin/inhouse-vendor-erp` (`app/admin/inhouse-vendor-erp/page.tsx`) + sidebar link in `components/admin/admin-layout.tsx`.

---

## 2. Verification Summary

1. **Automated Vitest Suite (`pnpm --dir C:\COOKHOUSEADMIN-MAIN test -- --api=false`):**
   - `tests/vendor-erp/catering-erp.test.ts`: **4 / 4 passed** (3-Way mapping + dual-name toggle + cross-vendor RLS, BOM costing + allergen rollup, PO SoD + atomic GRN multi-batch FEFO skipping expired lots + 3-Way Match over-billing block, Production PPQ×MG + GST `SAC 996333` B2B invoice visibility).
   - `tests/core/*`: **18 / 18 passed** (RLS isolation, Hybrid Auth/MFA/Refresh Reuse, Crypto/Vault/Outbox).
   - **Total: 4 test files passed, 22 / 22 tests passed, 0 failures, 0 skipped.**
2. **Strict TypeScript Check (`strict: true`):** **61 Stage 3 + Stage 4 files checked -> 0 diagnostics**.
3. **Live TCP PostgreSQL 14 & Redis Verification:** Ran `0001`–`0006` migrations cleanly against live WSL2 PostgreSQL `127.0.0.1:5432/inhousefm` (**6 migrations applied, 43 tables created**) and verified Redis `PING -> PONG` on `127.0.0.1:6379`.

---

## 3. Outstanding Items & Next Business Domain Proposal (`GATE 4`)

- **WSL2 Lifecycle Note:** WSL2 stops idle Linux services if all Windows terminals/WSL handles close; starting a session runs `wsl -d Ubuntu-22.04 -u root -- service postgresql start; service redis-server start` in ~2s (no reboot needed).
- **Deferred Within Vendor Scope for Stage 4B Synergy:** `VND-08` (5-tier Menu Master & Combined Menu migration) intentionally pairs next with `CLI-01`..`CLI-06` (Client Org Hierarchy, Menu Approvals, Employee Subsidies & Dynamic QR Coupons) in **Stage 4B**.
