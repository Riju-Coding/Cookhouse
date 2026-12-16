# Stage 8 Completion Report — Dual-Shell Enterprise UI, Top-Bar Classic Toggle & Production Cutover

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\STAGE-8-PRODUCTION-CUTOVER-REPORT.md`  
**Status:** Complete — **All Stages 1–8 Delivered & Verified**  
**Target Codebase:** `C:\COOKHOUSEADMIN-MAIN` (All live Cookhouse Firestore workflows preserved; `c:\compliances\CatterCom` untouched)

---

## 1. Unified INhouseFM OS Interface & Top-Bar Classic UI Toggle

1. **Top-Bar Version Toggle ([ui-version-toggle.tsx](file:///C:/COOKHOUSEADMIN-MAIN/components/admin/ui-version-toggle.tsx)):**
   - Permanent segmented control `[ INhouseFM OS | Classic UI ]` rendered in the top header bar across **both** shells.
   - Persists selection in `localStorage` (`inhousefm_ui_mode`) and accepts `?ui=classic` or `?ui=new` URL override cleanly without breaking bookmarks or iframes.
2. **New INhouseFM Enterprise AppShell ([inhouse-enterprise-shell.tsx](file:///C:/COOKHOUSEADMIN-MAIN/components/admin/inhouse-enterprise-shell.tsx)):**
   - Clean slate-950 top header bar (removes intrusive red `DEBUG` banners in New UI mode), real-time Firestore pending approvals badge, active role/operator badge, and `SessionTimeTracker`.
   - **Global `Cmd+K` / `Ctrl+K` Launcher:** Searches all role-permitted routes across INhouseFM v2 workspaces and Classic Cookhouse tools.
   - **Ecosystem Workspace Switcher:** Groups navigation cleanly across `All Apps`, `Vendor ERP`, `Client & Meals`, `Workplace HR/ITSM`, `Projects & DevOps`, and `Core, Flow & BI`, visually distinguishing `SQL RLS` vs `Live` Firestore modules.
3. **New INhouseFM Command Center Home ([inhouse-command-home.tsx](file:///C:/COOKHOUSEADMIN-MAIN/components/admin/inhouse-command-home.tsx) wired in [app/admin/page.tsx](file:///C:/COOKHOUSEADMIN-MAIN/app/admin/page.tsx)):**
   - Interactive stakeholder ecosystem cards (`inhouse-vendor-erp`, `inhouse-client-portal`, `inhouse-workplace`, `inhouse-devops-pm`, `inhouse-automation-bi`, `inhouse-core`) plus one-click **Live Cookhouse Firestore Quick-Jump** shortcuts (`ingredients`, `recipes`, `combined-menu`, `company-menus`, `meal-plan-structure`, `dispatch`).
   - Switching to **Classic UI** restores the exact original Cookhouse Admin dashboard and sidebar cleanly.
4. **Single-Source Navigation Registry & Double-Shell Guard ([nav-registry.ts](file:///C:/COOKHOUSEADMIN-MAIN/components/admin/nav-registry.ts) & [admin-layout.tsx](file:///C:/COOKHOUSEADMIN-MAIN/components/admin/admin-layout.tsx)):**
   - Added `InsideAdminShellContext` so `inhouse-*` subpages rendered inside [app/admin/layout.tsx](file:///C:/COOKHOUSEADMIN-MAIN/app/admin/layout.tsx) never double-render navigation bars.

---

## 2. Production Cutover & Dual-Run Transition Checklist

1. **Database & Runtime Engine:**
   - Provision Managed PostgreSQL 16 + PgBouncer (Transaction Pooling) + Redis 7 + S3 Private Vault.
   - Set `NODE_ENV=production`, `INHOUSE_DB_ENGINE=pg`, `DATABASE_MIGRATE_URL` (`inhousefm_migrator` CI-only), `DATABASE_URL` (`inhousefm_app` `NOSUPERUSER NOBYPASSRLS`), strong 64+ char `INHOUSE_SESSION_SECRET` & `INHOUSE_ENCRYPTION_KEY`, and run migrations `0001`–`0011`.
2. **Background Worker & Read-Replica:**
   - Launch BullMQ outbox/email/webhook workers (`src/workers/worker.ts`) and configure Read-Replica routing for `withAnalyticsReadTx` BI reports.
3. **Controlled Cookhouse Firestore → PostgreSQL Cutover:**
   - Keep `Classic UI` toggle available for operations staff while running `cookhouse-etl.ts` side-by-side parity validation on Ingredients (`3-Way Linkup`), Recipes, and 5-Tier Company Menus (`PPQ`, `MG`).
   - Verify `/api/v1/security/hardening` audit returns `status: "PASSED"` (`unprotectedTenantTables: []`) before retiring legacy Firestore collections per module.
4. **DR & Backup Validation:**
   - Enable 5-minute WAL archiving (`RPO <= 15m`), cross-region snapshots, and schedule monthly `PITR_RESTORE_DRILL` checkpoints in `core_platform.dr_restore_drills`.

---

## 3. Final Programme Verification Results

- **Strict TypeScript Check (`strict: true`):** **`115` INhouseFM backend, API, UI shell & test files checked → `0` diagnostics**.
- **Full Vitest Suite (`pnpm --dir C:\COOKHOUSEADMIN-MAIN test -- --api=false`):** **`10` test files passed (`10`), `41 / 41` tests passed, `0` failures, `0` skipped**.
- **Live WSL2 PostgreSQL 14 Verification (`127.0.0.1:5432/inhousefm`):** **`11` migrations applied, `79` relational tables, `0` unprotected tenant tables**.
