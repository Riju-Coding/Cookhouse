# Stage 4B Completion Report — Client Organization, 5-Tier Menus, Subsidies, QR Coupons & Cookhouse ETL

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\STAGE-4B-CLIENT-MENUS-QR-REPORT.md`  
**Status:** Complete — **Awaiting Explicit GATE 5 Approval** before Stage 5 (INhouseFM Internal Enterprise Workplace: HRMS, ITSM, Projects, ITAM, GRC & DevOps)  
**Target Codebase:** `C:\COOKHOUSEADMIN-MAIN` (All live Cookhouse Firestore pages & `CatterCom` untouched)

---

## 1. What Was Implemented

### Database Schema & RLS ([0007_client_menus_subsidies_qr.sql](file:///C:/COOKHOUSEADMIN-MAIN/db/migrations/0007_client_menus_subsidies_qr.sql))
- Added `erp_menu` schema (`menu_items_catalog`, `company_menus`, `menu_slots`) and populated `client_meal` (`client_employees`, `subsidy_policies`, `meal_orders`, `qr_coupons`, `wallet_ledger`).
- Enforced strict **Single-Tenant Client PII Privacy** (`client_employees`, `subsidy_policies`, `wallet_ledger` inaccessible to Vendors or rival Clients via `FORCE ROW LEVEL SECURITY`), **Vendor-Private Dish Catalog**, immutable dish metadata snapshots on `menu_slots` (`item_name_snapshot`, `dietary_tag_snap`, `allergens_snap` preventing RLS leakage and preserving menu history), and **Contract-Scoped B2B Menu & QR Visibility**.
- Seeded permissions: `vendor.menu:publish`, `vendor.qr:redeem`, `client.employee:manage`, `client.menu:approve`, `client.meal:order`, `client.guest:approve`.

### Domain Services (`src/modules/client-meal/` & `src/modules/vendor-erp/cookhouse-etl.ts`)
1. **`menu-governance.service.ts` (`VND-08`, `CLI-03`):** Vendor catalog items, B2B contract-verified 5-tier Building Menu submissions creating linked `MENU_REVISION` `work_items`, ABAC building-scoped approval (`decideCompanyMenu` blocking Building 1 Admin from Building 2), and client employee published menu queries.
2. **`dining-qr.service.ts` (`CLI-02`, `CLI-04`–`CLI-06`):** Client employee directory & instant offboarding (simultaneously revoking `org_memberships` and subsidized ordering), subsidy policy split engine (`PERCENT_100`, `FIXED_CAP_INR`, `FULL_CHARGE`), double-entry wallet ledger (`TOPUP`, `MEAL_COPAY`, `GUEST_CHARGE`, `TUCKSHOP_POS`), idempotent order + HMAC-SHA256 signed rotating QR token issuance, and `SELECT ... FOR UPDATE` counter redemption blocking double-scans and wrong-vendor fraud.
3. **`cookhouse-etl.ts`:** Pure deterministic Strangler-Fig migration adapter importing Cookhouse Firestore ingredients, `novRatesData` 01-Nov rate-sheet mappings, and Old SQL billing names cleanly into PostgreSQL `erp_catalog` without mutating Firestore.

### APIs (`/api/v1/*`) & UI Workspace (`/admin/inhouse-client-portal`)
- API routes: `/api/v1/vendor/menus`, `/api/v1/vendor/qr/redeem`, `/api/v1/client/employees`, `/api/v1/client/employees/[id]/offboard`, `/api/v1/client/menus`, `/api/v1/client/menus/[id]/decide`, `/api/v1/client/orders`.
- UI workspace at [page.tsx](file:///C:/COOKHOUSEADMIN-MAIN/app/admin/inhouse-client-portal/page.tsx) linked in [admin-layout.tsx](file:///C:/COOKHOUSEADMIN-MAIN/components/admin/admin-layout.tsx#L76).

---

## 2. Verification Results

- **Automated Vitest Suite (`pnpm test -- --api=false` across Stages 3, 4A, 4B):**
  - `tests/client-meal/client-menus-qr-etl.test.ts`: **4 / 4 passed** (5-tier menu approval + ABAC building isolation, subsidy split + wallet balance + idempotent replay + concurrent counter QR double-scan lock + wrong-vendor rejection, immediate offboarding revocation, Cookhouse 3-Way ETL parity).
  - `tests/vendor-erp/catering-erp.test.ts`: **4 / 4 passed**.
  - `tests/core/*`: **18 / 18 passed**.
  - **Total: 5 test files passed, 26 / 26 tests passed, 0 failures, 0 skipped.**
- **Strict TypeScript Check (`strict: true`):** **73 Stage 3 + Stage 4 files checked -> 0 diagnostics.**
- **Live WSL2 PostgreSQL 14 & Redis Verification:** `0001`–`0007` applied cleanly (**7 / 7 migrations, 51 relational tables**), Redis `PING -> PONG`.

---

## 3. Security Fix Caught During Stage 4B Testing

- **Resolved Vendor-to-Client RLS Join Leak:** Joining Client `menu_slots` directly to Vendor-private `erp_menu.menu_items_catalog` triggered PostgreSQL RLS fail-closed blocking for corporate employees. Solved architecturally by snapshotting `item_name_snapshot`, `dietary_tag_snap`, and `allergens_snap` onto `erp_menu.menu_slots` upon submission — giving both zero leakage of Vendor catalog internals and immutable historical menu records.
