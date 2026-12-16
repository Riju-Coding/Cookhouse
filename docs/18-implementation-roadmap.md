# 18 — Phased Implementation Roadmap (Stages 1–8 / Phases 0–13)

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\18-implementation-roadmap.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Governance Mandate:** Execute strictly gate-by-gate on `C:\COOKHOUSEADMIN-MAIN`. No phase begins without prior Gate sign-off; no module is marked complete without automated tests and security verification.

---

## Stage-to-Phase Master Alignment

| Programme Stage (Part 14) | Roadmap Phases (Part 12) | Approval Gate |
| :--- | :--- | :--- |
| **Stage 1: Deep Research** | **Phase 0:** Product Discovery & Blueprint (`docs/01–20`) | **GATE 1** *(Current Stop)* |
| **Stage 2: Architecture Finalization** | **Phase 0.5:** Stack Lock, ADRs, Environment Setup & Initial SQL Migrations | **GATE 2** |
| **Stage 3: Core Platform Foundation** | **Phase 1 & Phase 2:** Core Infra, IAM, Multi-Tenancy, RLS, RBAC+ABAC, Audit, Vault, Queue, Work Kernel | **GATE 3** |
| **Stage 4: Business Ecosystems (A & B)** | **Phase 3 (Vendor ERP)** & **Phase 4 (Client Organization & Meals)** + Transition Bridge | **GATE 4 (per domain)** |
| **Stage 5: Internal Workplace (C)** | **Phase 5 (HRMS)**, **Phase 6 (ITSM)**, **Phase 7 (Projects/Comms)**, **Phase 8 (ITAM/GRC)**, **Phase 9 (DevOps)** | **GATE 5 (per domain)** |
| **Stage 6: Automation & Mobile Edge** | **Phase 10 (Flow Studio)**, **Phase 11 (BI & Async Reports)**, **Phase 12 (Mobile App BFF APIs)** | Domain Reviews |
| **Stage 7: Enterprise Hardening** | **Phase 13:** OWASP/VAPT, RLS Penetration, Load/Stress, Backup/DR Validation | **GATE 6 (Prod Go-Live)** |
| **Stage 8: Production & Evolution** | Live Operations, Monitoring, Continuous Improvement & Controlled Legacy Decommission | Ongoing Change Control |

---

## Detailed Phase-by-Phase Execution Blueprint

### PHASE 0 — Research & Product Discovery *(Stage 1 — COMPLETE)*
- **Objective:** Align business, ServiceNow/ERP benchmarks, multi-tenant security, and `COOKHOUSEADMIN-MAIN` evolution path before coding.
- **Deliverables:** `docs/01`–`docs/20`, `PROJECT_STATUS.md`, `IMPLEMENTATION_TRACKER.md`.
- **Acceptance Criteria:** Explicit Gate 1 sign-off & resolution of Priority Open Questions (`docs/19`).

### PHASE 1 — Core Infrastructure, Repo Hygiene & Platform Kernel *(Stage 3A)*
- **Business Objective:** Clean `C:\COOKHOUSEADMIN-MAIN` structural foundation, introduce PostgreSQL + Redis + BullMQ + S3 Vault + Audit + Notifications + Unified Work Kernel.
- **Scope & Features:** Workspace restructuring (`src/core`, `src/modules`, archive loose root `patch_*.py`), Docker Compose dev stack (Postgres 16 + PgBouncer + Redis + Mailpit + MinIO S3), Prisma/Drizzle migration harness, `CORE-05` Audit Logs, `CORE-06` Config/Flags, `CORE-07` Presigned S3 Docs, `CORE-08` Email/In-App Notifications, `CORE-09` BullMQ + Outbox, `CORE-10` Global Search, `CORE-11` Base `work_items` & Approvals, Vitest/Playwright harness.
- **DB Entities:** `core_platform.*`, `core_work.*`.
- **APIs & Frontend:** `/api/v1/health/*`, `/api/v1/core/docs/*`, `/api/v1/core/notifications/*`, unified AppShell + Command Palette (`Cmd+K`).
- **Dependencies:** Gate 2 Architecture Sign-off.
- **Security:** `inhousefm_app` non-superuser role, Zod env validation, RFC 9457 error formatting, SAST/Gitleaks CI active.
- **Acceptance & Tests:** CI passes lint, TS strict, Outbox->BullMQ integration test, health checks, and clean container boot.
- **Estimated Complexity:** **High** | **Primary Risk:** Breaking existing Cookhouse Next.js build while restructuring folders (mitigate via compatibility imports + CI check).

### PHASE 2 — IAM, Multi-Tenant Orgs & Scoped RBAC+ABAC Engine *(Stage 3B)*
- **Business Objective:** Replace client-side `lib/auth-guard.ts` with zero-trust server IAM, MFA, Multi-Context Org Switcher, and PostgreSQL RLS.
- **Scope & Features:** `CORE-01` Auth (Argon2id + OIDC SSO + TOTP MFA + refresh rotation), `CORE-02` Organizations & Locations & B2B Contracts, `CORE-03` Multi-Context User Directory, `CORE-04` Scoped RBAC+ABAC Guard, `CORE-12` Tenant Provisioning & Plans.
- **DB Entities:** `core_iam.*`, `core_tenancy.*` + `FORCE ROW LEVEL SECURITY` policies.
- **APIs & Frontend:** `/api/v1/auth/*`, `/api/v1/orgs/*`, Platform Control Tower UI (`/admin/access-management` & `/admin/roles` upgraded).
- **Dependencies:** Phase 1 DB/Redis/Audit.
- **Security:** Mandatory Cross-Tenant RLS Penetration Suite via PgBouncer, OWASP API1/API2/API5 matrix tests, login rate limiting.
- **Acceptance & Tests:** 100% RLS isolation tests pass under concurrency; MFA verified; zero client-supplied `tenant_id` trust.
- **Estimated Complexity:** **Very High** | **Primary Risk:** PgBouncer session bleed or over-strict RLS blocking legitimate B2B joins (mitigate via automated B2B contract test matrix).

### PHASE 3 — Vendor Management & Catering Operations ERP *(Stage 4A)*
- **Business Objective:** Migrate & upgrade Cookhouse's core vendor/catering modules into ACID relational ERP spanning onboarding -> 3-way ingredient linkup -> recipes -> PO/GRN/FEFO -> production -> FSSAI -> GST billing.
- **Scope & Features:** Sub-phases **3A** (`VND-01..03` Vendors, Kitchens, Staff Medicals, Contracts), **3B** (`VND-04..07` Ingredients, **3-Way Linkup Hub** migrating `novRatesData` & SQL mappings, Recipes, BOM, Allergens, Costing), **3C** (`VND-08` 5-Tier Menu Master + async AI Excel Menu Parser), **3D** (`VND-09..10` Suppliers, POs, GRN, Double-Entry FEFO Stock Ledger), **3E** (`VND-11..12` KOT Production PPQ/MG, Dispatch, Wastage, FSSAI CCP Logs), **3F** (`VND-13..14` GST Invoicing `SAC 996333`, Client Recon, Vendor Audits/CAPA).
- **DB Entities:** `erp_catalog.*`, `erp_supply.*`, `erp_ops_fin.*`.
- **APIs & Frontend:** `/api/v1/vendor/*`, Vendor Catering Command & Vendor Finance workspaces (reusing/upgrading `ingredients`, `recipes`, `contracts`, `dispatch`, `tax-templates`).
- **Dependencies:** Phase 2; Firestore read-only ETL import scripts for existing Cookhouse live data.
- **Security:** Blind-cost DTO projection (clients cannot read vendor supplier costs), Separation of Duties on PO approvals, immutable invoice ledger.
- **Acceptance & Tests:** Unit tests 90%+ on GST/MG/FEFO/UOM math; 3-way match rejects over-GRN invoices; dual-name toggled average & billing report parity verified against Cookhouse baselines.
- **Estimated Complexity:** **Very High** | **Primary Risk:** Live data parity during Cookhouse migration (mitigate with side-by-side reconciliation validation scripts).

### PHASE 4 — Client Organization, Menus, Meal Subsidies & QR Consumption *(Stage 4B)*
- **Business Objective:** Deliver secure corporate client portals for multi-building management, menu approvals, employee dining, subsidies, dynamic QR coupons, guest meals, tuckshop & vendor SLAs.
- **Scope & Features:** **4A** (`CLI-01..02` Sites/Buildings/Cafeterias & CSV/SCIM Employee Directory), **4B** (`CLI-03..04` Menu Approval/Publish & Pre-Order/Subsidy Engine), **4C** (`CLI-05..06` Rotating Signed QR Coupons, Counter Scanner, Guest Meals, Tuckshop POS & Wallet), **4D** (`CLI-07` Feedback -> `work_items` Complaints, Compliance & Vendor SLA Dashboards).
- **DB Entities:** `client_meal.*`, B2B views into `erp_ops_fin.*`.
- **APIs & Frontend:** `/api/v1/client/*`, Client Corporate Admin Workspace + Client Employee Web Portal + Tablet Counter Scanner view.
- **Dependencies:** Phase 3B/3C (Menus/Recipes), Phase 2.
- **Security:** Double-redemption lock on QR coupons (`SELECT ... FOR UPDATE`), instant subsidy revocation upon employee offboarding, DPDP consent capture.
- **Acceptance & Tests:** Concurrency test proves a QR coupon scanned simultaneously at 2 counters succeeds strictly once; client A admin cannot see client B menus/employees.
- **Estimated Complexity:** **High** | **Primary Risk:** Lunch-hour DB contention on coupon redemption (mitigate with Redis rate protection + short-locked PG row transaction).

### PHASE 5 — Internal HRMS & People Operations *(Stage 5A)*
- **Business Objective:** Run INhouseFM's own HR lifecycle, attendance, leave/WFH, appraisals, recruitment & isolated payroll integration natively.
- **Scope & Features:** `HRM-01` Employee Master & Org Chart + Onboarding/Exit Automation, `HRM-02` Geofenced Attendance/Leave/WFH/Holidays/Shifts, `HRM-03` Appraisals & ATS, `HRM-04` Strictly Isolated Payroll Export & Comp Vault.
- **DB Entities:** `hrms.*`, `hrms_restricted.*`.
- **Dependencies:** Phase 2 (`CORE-11` approvals), Phase 1 (`CORE-07` docs).
- **Security:** `HRSD`-grade scope isolation verified—Platform Super Admin & IT Support tokens receive `403` on `hrms_restricted` endpoints.
- **Estimated Complexity:** **High** | **Primary Risk:** Accidental PII leakage in global search/notifications (mitigate via explicit search ACL scoping & redaction).

### PHASE 6 — Enterprise ITSM, Service Catalogue, SLAs & Knowledge Base *(Stage 5B)*
- **Business Objective:** Deploy ServiceNow-class multi-department helpdesk for Internal Teams & Client Escalations.
- **Scope & Features:** `ITS-01` Incident/Request Desk (IT, HR, Ops, Facilities, Finance), `ITS-02` Employee Center & Schema Service Catalogue, `ITS-03` Business-Hours SLA Engine (`Start/Pause/Stop` + Escalations), `ITS-04` Knowledge Base + Problem RCA + Change Requests (`CAB`).
- **DB Entities:** `itsm.*` extending `core_work.work_items`.
- **Dependencies:** Phase 2, Phase 5 (Org hierarchy & groups).
- **Security:** Public comment vs Internal work-note filtering on client/employee portals; SoD on Change approvals.
- **Estimated Complexity:** **Medium-High** | **Primary Risk:** SLA timer drift under concurrency (mitigate via deterministic target timestamp calculation + indexed due-time sweeper).

### PHASE 7 — Project Management, Timesheets & Collaboration Bridges *(Stage 5C)*
- **Business Objective:** Manage internal projects/rollouts & team collaboration without rebuilding Gmail/Teams servers.
- **Scope & Features:** `PRJ-01..02` Kanban, Gantt dependencies, milestones, timesheets, budgets; `COM-01..02` Contextual ticket/project chat threads + OAuth/API integrations with Google Workspace / M365 (Email threading + Calendar meetings + Action item extraction).
- **DB Entities:** `projects.*`, `comms.*`.
- **Dependencies:** Phase 5, Phase 6.
- **Security:** KMS-encrypted OAuth refresh tokens per connected mailbox/calendar; strict channel membership checks.
- **Estimated Complexity:** **Medium-High** | **Primary Risk:** External email/calendar webhook quota storms (mitigate via BullMQ rate-limited sync workers).

### PHASE 8 — IT Asset Management (ITAM) & Enterprise GRC *(Stage 5D)*
- **Business Objective:** Track internal hardware/software licences (including cafeteria POS tablets & `desktop-agent` devices) and unified GRC controls.
- **Scope & Features:** `AST-01` Asset lifecycle, assignments, warranties, software seat pool, offboarding return workflows; `GRC-01` Risk register, ISO/DPDP/FSSAI controls & CAPA linkage.
- **DB Entities:** `itam_grc.*`.
- **Dependencies:** Phase 5 (Joiner/Leaver), Phase 6 (`ITS-01`/`ITS-04`).
- **Estimated Complexity:** **Medium** | **Primary Risk:** Asset duplication without unique serial enforcement (mitigate via normalized serial + asset tag unique index).

### PHASE 9 — Developer Workspace & DevOps Control Plane *(Stage 5E)*
- **Business Objective:** Connect engineering squads, GitHub/GitLab repos, CI pipelines, and release CAB governance directly into INhouseFM.
- **Scope & Features:** `DEV-01` Encrypted Integration Vault, `DEV-02` Repo/PR/Commit/CI Visibility, `DEV-03` Environment Release Promotion + Production CAB Gate + Incident-to-Deploy Linking + Rollback Audit.
- **DB Entities:** `devops.*`.
- **Dependencies:** Phase 6 (`ITS-04` Change Requests), Phase 2.
- **Security:** HMAC signature validation on every GitHub/GitLab/Jenkins webhook; zero plaintext tokens; SoD blocking author self-approval on Prod deploy.
- **Estimated Complexity:** **Medium-High** | **Primary Risk:** SSRF/spoofed CI webhooks (mitigate via HMAC verification + replay window + DNS allowlisting).

### PHASE 10 — Advanced Flow Studio & No-Code Automation *(Stage 6A)*
- **Business Objective:** Expose safe UI builder for admins to author custom approval chains, SLA escalations, scheduled triggers & signed outbound webhooks.
- **DB Entities:** `automation.*`.
- **Security & Tests:** Recursion depth cap (`5`), step quota (`100`), SSRF blocklist, sandbox dry-run mode before workflow activation.
- **Estimated Complexity:** **High** | **Primary Risk:** Infinite trigger loops (mitigate via cycle correlation IDs & strict limits).

### PHASE 11 — Enterprise Analytics, KPI Snapshots & Async Reports *(Stage 6B)*
- **Business Objective:** Deliver cross-ecosystem executive dashboards, nightly time-series KPI snapshots, and Read-Replica-powered async Excel/PDF packs.
- **Dependencies:** Read Replica configured; `ANL-01` report factory.
- **Estimated Complexity:** **Medium** | **Primary Risk:** Heavy queries impacting transactional DB (mitigate via Read Replica routing & statement timeouts).

### PHASE 12 — Employee Mobile App BFF APIs (`CatterCom` Reference Integration) *(Stage 6C)*
- **Business Objective:** Expose hardened `/api/v1/mobile/*` APIs powering employee auth, menus, pre-orders, dynamic QR coupons, wallet/UPI payments, feedback & push alerts—ready for `CatterCom` or next-gen mobile integration.
- **Dependencies:** Phase 4, Phase 2 (OAuth2 PKCE + device binding).
- **Estimated Complexity:** **Medium-High** | **Primary Risk:** Mobile payload bloat on poor cellular networks & offline QR fraud (mitigate via ETag delta responses & signed short-TTL QR tokens).

### PHASE 13 — Performance Optimization & Enterprise Hardening *(Stage 7 -> Gate 6)*
- **Business Objective:** Validate scale, security, backup/DR, and compliance readiness before full production cutover.
- **Scope:** Full OWASP API Top 10 / ASVS verification, automated & third-party VAPT readiness, k6 load/stress benchmarks, PgBouncer pool tuning, DR failover & PITR restore test, final Legacy Firestore dual-run retirement checklist.
- **Estimated Complexity:** **High** | **Primary Risk:** Discovering late bottlenecks (mitigated by running continuous load & RLS checks from Phase 2 onward).
