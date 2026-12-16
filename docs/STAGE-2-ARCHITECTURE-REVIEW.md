# Stage 2 — Technical Architecture Review & Finalization Report

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\STAGE-2-ARCHITECTURE-REVIEW.md`  
**Status:** Complete — **Awaiting Explicit GATE 2 Approval** before Stage 3 Foundation Development  
**Target Repository:** `C:\COOKHOUSEADMIN-MAIN`  
**Approved Gate 1 Strategy:** Hybrid Auth Bridge (`firebase-admin` Server Verification + FCM) -> Gradual PostgreSQL 16 Strangler-Fig Core (`Option B -> Option A`)

---

## 1. Stage 2 Deliverables Summary Across All 12 Mandates

| # | Architecture Mandate | Finalized Specification & Artifact Links | Status |
| :-: | :--- | :--- | :--- |
| **1** | **Technology Stack** | TypeScript `strict: true`, Next.js 14+ App Router (`C:\COOKHOUSEADMIN-MAIN`), Tailwind v4 + Radix UI, PostgreSQL 16 + `PgBouncer` + SQL/`Drizzle` Migrations, Redis 7 + BullMQ, S3 (`ap-south-1` default) + ClamAV + KMS, `firebase-admin` Auth/Push transition bridge ([ADR-002](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-002-technology-stack.md)) | Finalized |
| **2** | **Application Architecture** | Modular Monolith under `src/core/*`, `src/modules/*`, `src/workers/*` with ESLint boundary enforcement, preserving live Cookhouse routes (`LIVE_NO_DISRUPT`) during cutover ([ADR-001](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-001-modular-monolith-vs-microservices.md), [ADR-007](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-007-cookhouse-strangler-migration-and-codebase-layout.md)) | Finalized |
| **3** | **Database & ERD Model** | Normalized multi-schema PostgreSQL 16 architecture (`core_*`, `erp_*`, `client_meal`, `hrms`, `hrms_restricted`, `itsm`, `projects`, `itam_grc`, `devops`, `automation`, `analytics`) with UUIDv7 PKs, `NUMERIC(14,4)` ledger precision, and partitioned audit trail ([09-database-architecture.md](file:///C:/COOKHOUSEADMIN-MAIN/docs/09-database-architecture.md)) | Finalized |
| **4** | **Tenant Isolation Strategy** | Two-layer defense: Server Membership Resolver (zero frontend tenant trust) + PostgreSQL `FORCE ROW LEVEL SECURITY` via `withTenantTx()` calling `set_config('app.current_tenant_id', ..., true)` inside explicit PgBouncer transactions ([ADR-003](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-003-multi-tenancy-rls-and-app-authz.md), [10-multi-tenancy-strategy.md](file:///C:/COOKHOUSEADMIN-MAIN/docs/10-multi-tenancy-strategy.md)) | Finalized |
| **5** | **Identity & Permission Architecture** | Multi-context `users` <-> `org_memberships` supporting Firebase UID Bridge + Argon2id + OIDC/SAML + MFA + Scoped RBAC+ABAC (`building_id`/`kitchen_id`/`contract`/`SoD`) + isolated `hrms_restricted` schema ([ADR-004](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-004-iam-auth-rbac-abac.md), [06-user-personas-and-roles.md](file:///C:/COOKHOUSEADMIN-MAIN/docs/06-user-personas-and-roles.md)) | Finalized |
| **6** | **API Standards** | Versioned `/api/v1/workspace/*`, `/api/v1/mobile/*`, `/api/v1/integrations/*` over HTTPS; Zod OpenAPI contracts, RFC 9457 Problem Details errors, mandatory `Idempotency-Key` on writes, cursor pagination, DTO output allowlisting ([12-api-architecture.md](file:///C:/COOKHOUSEADMIN-MAIN/docs/12-api-architecture.md)) | Finalized |
| **7** | **Security Architecture** | All 30 controls: KMS envelope encryption for PAN/Bank/Git/OAuth tokens, `inhousefm_app` `NOBYPASSRLS`, CSRF + CSP, presigned S3 + ClamAV scanning, HMAC webhooks, SSRF allowlist, login/API rate limiting, DPDP/GST/FSSAI guardrails ([11-security-architecture.md](file:///C:/COOKHOUSEADMIN-MAIN/docs/11-security-architecture.md)) | Finalized |
| **8** | **Background Processing & Queues** | Transactional `core_platform.outbox_events` -> BullMQ prioritized queues (`critical-notifications`, `menu-ai`, `bulk-imports`, `heavy-reports`) + exponential backoff + Dead-Letter Queue + async S3 Read-Replica reports ([ADR-005](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-005-workflow-and-background-jobs.md), [13-performance-and-scalability.md](file:///C:/COOKHOUSEADMIN-MAIN/docs/13-performance-and-scalability.md)) | Finalized |
| **9** | **Caching & Scalability** | Redis tenant-prefixed caches (`tenant:{org_id}:*`) strictly banned from authoritative financial/stock/permission state; PgBouncer transaction pooling + Read Replica path + monthly range partitioning ([13-performance-and-scalability.md](file:///C:/COOKHOUSEADMIN-MAIN/docs/13-performance-and-scalability.md)) | Finalized |
| **10** | **Deployment & CI/CD** | Containerized App + Worker nodes behind Multi-AZ ALB + WAF; Terraform IaC; CI gates (`ESLint boundaries`, `TS strict`, `Gitleaks`, `Semgrep`, `Vitest + RLS Penetration Suite`, `Trivy`, `CycloneDX SBOM`) + CAB Change Request gate before Production ([14-devops-and-cicd.md](file:///C:/COOKHOUSEADMIN-MAIN/docs/14-devops-and-cicd.md)) | Finalized |
| **11** | **Environments (`dev`/`staging`/`prod`)** | Strict isolation of DBs, KMS keys, S3 vaults, Mailpit/sandbox gateways, and synthetic non-prod datasets (`prod` PII banned in `dev`); KMS-encrypted WAL PITR (`RPO <= 15m`, `RTO <= 1-2h`) ([17-deployment-and-disaster-recovery.md](file:///C:/COOKHOUSEADMIN-MAIN/docs/17-deployment-and-disaster-recovery.md)) | Finalized |
| **12** | **Initial SQL Migrations & ADRs** | 4 foundational PostgreSQL 16 migration scripts prepared in `db/migrations/` + 7 finalized ADRs (`ADR-001`..`ADR-007`) | Finalized |

---

## 2. Repository Configuration Audit (`C:\COOKHOUSEADMIN-MAIN`)

Verified findings from Stage 2 codebase configuration check:
1. **`tsconfig.json`:** Already configures `"strict": true`, `"moduleResolution": "bundler"`, `"paths": { "@/*": ["./*"] }`.
2. **`next.config.mjs` Build Gap (Must Fix Incrementally in Stage 3):** Lines 4–9 currently set `eslint.ignoreDuringBuilds: true` and `typescript.ignoreBuildErrors: true`.
   - **Stage 3 Action Plan:** Do NOT suddenly break emergency Cookhouse hotfixes by turning global `next build` strictness on across legacy untouched pages on Day 1; instead, add dedicated CI scripts (`typecheck:core` and `lint:core`) covering `src/**/*`, `tests/**/*`, and `app/api/v1/**/*` with **zero tolerance for errors**, while burning down legacy page TS/lint warnings phase-by-phase.
3. **Working Codebase Preservation List (`LIVE_NO_DISRUPT`):**
   Until Stage 4 PostgreSQL parity verification completes, the following existing Cookhouse routes remain live on Firebase:
   - `app/admin/ingredients` (3-Way Data Linkup & `novRatesData.ts`), `app/admin/recipes`, `app/admin/company-menus` (+ `/excel-upload`), `app/admin/combined-menu`, `app/admin/meal-plan-structure`, `app/admin/attendance`, `app/admin/compliances`, and `c:\compliances\CatterCom` (`LIVE`, untouched).

---

## 3. Initial PostgreSQL Migration Blueprints Prepared

Verified SQL migration set created under `C:\COOKHOUSEADMIN-MAIN\db\migrations\`:
1. [0001_core_schemas_and_roles.sql](file:///C:/COOKHOUSEADMIN-MAIN/db/migrations/0001_core_schemas_and_roles.sql) — Provisions 16 domain schemas, restricted `inhousefm_app` (`NOSUPERUSER NOBYPASSRLS`) role, fail-closed `current_tenant_id()` / `current_user_id()` functions, and `updated_at` trigger helper.
2. [0002_core_tenancy_iam_and_rls.sql](file:///C:/COOKHOUSEADMIN-MAIN/db/migrations/0002_core_tenancy_iam_and_rls.sql) — Creates `organizations`, unified `org_locations`, multi-bridge `users` (`firebase_uid` + `oidc_subject` + `password_hash`), multi-context `org_memberships` (`scoped_location_ids`), `roles`/`permissions`, and B2B `vendor_client_contracts` with `ENABLE` + `FORCE ROW LEVEL SECURITY`.
3. [0003_core_work_audit_outbox_docs.sql](file:///C:/COOKHOUSEADMIN-MAIN/db/migrations/0003_core_work_audit_outbox_docs.sql) — Creates ServiceNow-inspired `work_items`, `work_comments` (`PUBLIC`/`INTERNAL_ONLY`), `approval_steps` (with `CHECK` Separation of Duties), `work_item_slas`, partitioned append-only `audit_logs`, `documents`, and transactional `outbox_events` with RLS.
4. [0004_erp_catering_3way_and_fefo.sql](file:///C:/COOKHOUSEADMIN-MAIN/db/migrations/0004_erp_catering_3way_and_fefo.sql) — Creates immutable `ingredients`, normalized 3-Way `ingredient_external_mappings` (`LEGACY_SQL`, `STORE_RATE_LIST`, `SUPPLIER_SKU`), versioned `recipes`/`recipe_bom_lines`, `inventory_batches` (FEFO), and append-only double-entry `stock_ledger_moves` with `FORCE ROW LEVEL SECURITY`.

---

## 4. Architecture Decisions Confirmed vs. Defaulted (For Gate 2 Review)

- **Locked from Gate 1:** Hybrid Auth Bridge (`firebase-admin` verified server-side + FCM) -> Gradual Strangler-Fig migration into PostgreSQL 16 + RLS.
- **Documented Defaults Ready for Stage 3 Unless Modified at Gate 2:**
  - Cloud region: **AWS Mumbai (`ap-south-1`)** for India DPDP residency (container-portable so GCP/Azure remains straightforward).
  - Monolith packaging: Unified `C:\COOKHOUSEADMIN-MAIN` workspace (`src/core`, `src/modules`, `app/*`, plus standalone `src/workers/worker.ts` runtime entrypoint).
- **Still Open for Stage 4 Business Logic (Does NOT block Stage 3 Core Foundation):** Exact MG billing formulas, preferred UPI/Payment Gateway vendor (Razorpay vs Cashfree), Vendor kitchen crew payroll ownership, and GitHub vs GitLab/Jenkins provider choice for Stage 5 DevOps.

---

## 5. Gate 2 Authorization Checklist

Approving **Gate 2** authorizes starting **Stage 3 — INhouseFM Core Foundation (Phases 1 & 2)**:
1. Initialize `src/core`, `src/modules`, `src/workers`, `tests/`, and clean workspace structure inside `C:\COOKHOUSEADMIN-MAIN` (non-destructively preserving active Cookhouse routes).
2. Set up local Docker PostgreSQL 16 + PgBouncer + Redis + Mailpit + MinIO dev stack and execute migrations `0001`–`0003`.
3. Build server-side Hybrid Auth Bridge (`firebase-admin` + HttpOnly/JWT session rotation + RBAC+ABAC + `withTenantTx` RLS), Audit Log, S3 Presigned Docs, Outbox + BullMQ Worker, Base Work Kernel, and run the **Cross-Tenant RLS Penetration & Security Verification Suite**.
