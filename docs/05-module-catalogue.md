# 05 — INhouseFM Complete Module Catalogue & Dependency Map

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\05-module-catalogue.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Purpose:** Definitive catalogue of all **52 INhouseFM modules**, mapping every module's domain, key capabilities, database boundary, cross-module events, and migration path from existing `C:\COOKHOUSEADMIN-MAIN` assets.

---

## 1. Module Dependency Map

```mermaid
flowchart BT
    subgraph L0["Layer 0: Shared Platform Kernel (CORE)"]
        IAM["CORE-01/03/04: IAM, Directory & RBAC+ABAC"]
        TEN["CORE-02/12: Multi-Tenant Orgs & B2B Contracts"]
        INFRA["CORE-05..10: Audit, Config, Vault, Notify, Jobs, Search"]
        WF["CORE-11 / AUT-01: Workflow, Approvals & SLAs"]
    end

    subgraph L1["Layer 1: Master Registries & Physical Topology"]
        VORG["VND-01..03: Vendor KYB, Kitchens, Staff & Client SLAs"]
        CORG["CLI-01..02: Client Orgs, Buildings, Cafeterias & Emp Directory"]
        IMAST["VND-04..05: Ingredient Master & 3-Way Data Linkup"]
        HRM["HRM-01..04: Internal HRMS, Leave, WFH & Isolated Payroll"]
    end

    subgraph L2["Layer 2: Operational Execution Engines"]
        REC["VND-06..07: Recipes, BOM, Allergens & Costing"]
        PROC["VND-09..10: Suppliers, PO, GRN & FEFO Batch Ledger"]
        MENUV["VND-08 / CLI-03: 5-Tier Menu Master & Client Approval"]
        ITSM["ITS-01..04: Helpdesk, Service Catalogue, SLA, KB, Problem/Change"]
        ITAM["AST-01 / GRC-01: IT Assets, CMDB Graph & Risk/Compliance"]
    end

    subgraph L3["Layer 3: Live Transactions, Production & DevOps"]
        PROD["VND-11..12: Production KOT, PPQ/MG, Dispatch, Waste & FSSAI"]
        MEAL["CLI-04..06: Pre-Order, Subsidies, QR Coupons, Guest & Tuckshop"]
        COLLAB["PRJ-01..02 / COM-01..02: Projects, Timesheets & Email/Cal"]
        DEVOPS["DEV-01..03: Dev Profiles, Git/CI/CD Visibility & Releases"]
    end

    subgraph L4["Layer 4: Settlement, Intelligence & Mobile Edge"]
        FIN["VND-13..14: GST Invoicing, Client Recon & Vendor Scorecards"]
        FBK["CLI-07 / ANL-01: Feedback, BI Dashboards & Async Reports"]
        MOB["CLI-08: Mobile App BFF API (CatterCom Reference)"]
    end

    L0 --> L1
    IAM --> WF
    TEN --> VORG & CORG
    VORG & IMAST --> REC & PROC
    VORG & CORG & REC --> MENUV
    REC & PROC & MENUV --> PROD
    CORG & MENUV --> MEAL
    PROD & MEAL --> FIN
    CORG & MEAL & FIN --> FBK
    CLI08_DEP["MEAL + FBK"] --> MOB
    IAM & WF --> ITSM & HRM & COLLAB
    HRM --> ITAM & COLLAB
    ITSM & ITAM --> DEVOPS
    DEVOPS -.->|Incident <-> Release Link| ITSM
    FBK -.->|Escalated Complaint -> Work Item| ITSM
```

---

## 2. Complete Module-Wise Feature & Migration Matrix

### A. Platform Foundation (`CORE`)

| ID | Module | Core Capabilities & Sub-Features | Migrated / Evolved From (`COOKHOUSEADMIN-MAIN`) | DB Schema |
| :--- | :--- | :--- | :--- | :--- |
| `CORE-01` | IAM & Sessions | Email/Password + Argon2id, OIDC/SAML SSO, TOTP/Passkey MFA, refresh-token rotation with reuse detection, server `HttpOnly` cookies, device revocation | Replaces client-only `lib/auth-guard.ts` | `core_iam` |
| `CORE-02` | Multi-Tenant & B2B Graph | Org registry (`OPERATOR`, `VENDOR`, `CLIENT`), tenant lifecycle (`onboarding`, `active`, `suspended`), B2B `service_contracts` linking vendor kitchens to client buildings | Evolves `companies`, `vendors`, `contracts` | `core_tenancy` |
| `CORE-03` | Unified User Directory | Global human identity supporting multiple org memberships (e.g., user is Employee in Client B + Canteen Admin in Building 2), SCIM/CSV sync | Consolidates `users`, `employees` | `core_iam` |
| `CORE-04` | RBAC + ABAC Engine | Named Roles + Granular Permissions (`resource:action`) + ABAC Scope Constraints (`org_id`, `site_id`, `building_id`, `department_id`, `confidentiality_tier`) | Replaces `roles`, `permissions`, `access-management` | `core_iam` |
| `CORE-05` | Audit & Telemetry | Append-only hash-chained `audit_logs` capturing who, effective role, tenant context, IP, old/new JSON diffs, PII view events | Replaces `updations`, `attendance_logs` | `core_audit` |
| `CORE-06` | Config & Feature Flags | Per-environment & per-tenant feature flags, timezone/locale settings, tax/fiscal calendars, dual-name mode switches | Evolves `defaults` | `core_platform` |
| `CORE-07` | Document & File Vault | S3-compatible private bucket, short-lived presigned upload/download URLs, MIME/magic-byte check, ClamAV malware scan status, retention rules | Replaces public Firebase Storage URLs | `core_docs` |
| `CORE-08` | Notification Engine | Templated delivery across In-App bell, Email (SMTP/SES/Graph), Mobile Push (FCM/APNs), and Signed Outbound Webhooks with user digest preferences | Evolves `api/notifications/shoot`, `attendance-email.ts` | `core_notify` |
| `CORE-09` | Job Queue & Report Factory | Redis/BullMQ durable queues (`high`, `default`, `bulk`, `reports`), idempotency keys, exponential backoff, Dead Letter Queue UI, async Excel/PDF artifact generator | Replaces synchronous heavy routes & `cron/attendance-3pm` | `core_jobs` |
| `CORE-10` | Global Search Index | Permission- & tenant-filtered search (`tsvector` + optional Meilisearch) via `Cmd+K` palette across tickets, recipes, ingredients, employees, docs & KB | Enhances `cmdk` UI dep | `core_search` |
| `CORE-11` | Unified Work & Approval Core | Polymorphic base `work_items` + multi-step `approval_requests` (sequential, parallel, quorum, manager-resolved) + SLA timers (`work_item_slas`) | Unifies `approvals`, `ticketing`, `task-manager` | `core_work` |
| `CORE-12` | Subscriptions & Licensing | Tenant plans, module entitlements (`enable_erp`, `enable_tuckshop`, `enable_itsm`), seat/building limits, usage metering | New enterprise capability | `core_tenancy` |

### B. Ecosystem A — Vendor & Catering ERP (`VND`)

| ID | Module | Core Capabilities & Sub-Features | Evolved From | DB Schema |
| :--- | :--- | :--- | :--- | :--- |
| `VND-01` | Vendor Onboarding & Facilities | Vendor KYB application, GSTIN/PAN/FSSAI checks, legal entities, brands, central kitchens, satellite kitchens, cold-storage locations | `vendors`, `brands`, `sub-brands`, `areas` | `erp_vendor` |
| `VND-02` | Vendor Workforce & Medicals | Kitchen crew directory, roles (Chef, Steward, Driver, QA), FSSAI medical certificates with expiry alerts, shift rosters | `team-management`, `employees` | `erp_vendor` |
| `VND-03` | Client Contracts & MG Terms | Commercial agreements, per-meal/per-service slabs, Minimum Guarantee (MG) rules, over/under-MG tiered billing formulas, SLA penalties | `contracts`, `assignments` | `erp_vendor` |
| `VND-04` | Ingredient Master & UOM | Standardized canonical ingredients, HSN codes, storage class (`ambient/chiller/deep_freeze`), shelf life days, purchase/base/recipe UOM conversions | `ingredients`, `categories`, `types`, `gp`, `subgp` | `erp_catalog` |
| `VND-05` | 3-Way Reconciliation Hub | Maps Legacy SQL Item IDs (`recipeMaster`) & Store Rate-List Items (`novRatesData`) to Immutable ERP Master Ingredients; supports toggled name reporting | `ingredients` 3-Way Linkup + `lib/novRatesData.ts` | `erp_catalog` |
| `VND-06` | Recipe Master, BOM & Allergens | Versioned recipes, ingredient BOM lines, yield/shrinkage factor, prep/cook SOPs, automatic macro-nutrition & 14-allergen rollup | `recipes` | `erp_catalog` |
| `VND-07` | Food Costing Engine | Point-in-time costing snapshots (Store Rate Card vs. Weighted Moving Average vs. Last PO), portion margin %, price-spike alerts | `novRatesData` rate apply + recipe totals | `erp_catalog` |
| `VND-08` | Menu Master & 5-Tier Grids | 5-tier matrix (`Service -> SubService -> MealPlan -> SubMealPlan -> Item`), cyclic menu templates, AI/Excel parser job (`parse-company-menu-excel`), Combined Menu builder | `menu-items`, `meal-plans`, `sub-meal-plans`, `combined-menu`, `ai/*` | `erp_menu` |
| `VND-09` | Procurement & Purchase Orders | Auto-indent from Combined Menus minus net FEFO stock, supplier rate contracts, RFQs, PO approval workflow, supplier PO portal/PDF dispatch | `suppliers` + new ERP module | `erp_procure` |
| `VND-10` | Inventory, GRN & FEFO Batches | Location-to-location double-entry stock ledger, GRN against PO + temp/weight QC, 3-way match, batch/lot expiry (`safe`/`near_expiry`/`critical`/`expired`), quarantine lock | `CatterCom` `fefoFifoService.ts` logic -> PostgreSQL ACID | `erp_inventory` |
| `VND-11` | Production, PPQ/MG & Dispatch | Daily Kitchen Order Tickets (KOT), PPQ × MG scaling, batch cooking allocation, tamper-sealed dispatch manifests, vehicle temp logs, categorized wastage & Rupee cost loss | `meal-plan-structure`, `dispatch` | `erp_production` |
| `VND-12` | Food Safety & FSSAI Compliance | Schedule 4 hygiene checklists, chiller/cooking/holding CCP logs, sample food retention log, water/pest/FSSAI license vault with automated expiry escalation | `compliances`, `form-templates` | `erp_compliance` |
| `VND-13` | Vendor Billing, GST & Recon | Automated MG vs. Actual invoice draft generator, SAC `996333` (5% no-ITC vs. 18% ITC), CGST+SGST/IGST calculator, dispute workbench, credit/debit notes, IRN JSON export | `tax-templates` + new Finance core | `erp_billing` |
| `VND-14` | Vendor Scorecards & Audits | Weighted SLA scorecards (complaints, audit score, on-time service, temp compliance), scheduled inspections, CAPA tickets | `compliances`, `review` | `erp_compliance` |

### C. Ecosystem B — Client Organization & Employee Dining (`CLI`)

| ID | Module | Core Capabilities & Sub-Features | Evolved From | DB Schema |
| :--- | :--- | :--- | :--- | :--- |
| `CLI-01` | Client Org & Site Hierarchy | Legal entities, Sites/Campuses, Buildings, Cafeterias, Counters, Departments/Cost-Centers, Site & Building Admin assignments | `companies`, `buildings`, `cafetarias`, `structure-*` | `client_org` |
| `CLI-02` | Client Employee Directory | Corporate employee onboarding (CSV/Excel job, SCIM/SSO), badge/RFID/email/phone mapping, offboarding instant subsidy revocation | `employees` (client slice) | `client_org` |
| `CLI-03` | Menu Publishing & Revisions | Building/date menu publication, vendor submission -> Client Building Admin review/approve/reject -> immutable version history & service cutoffs | `company-menus`, `approvals`, `services`, `sub-services` | `client_meal` |
| `CLI-04` | Meal Selection, Orders & Subsidies | Pre-order calendars, live availability decrements, subsidy engine (100% paid / capped ₹ subsidy / co-pay / shift rules), dietary preferences | `CatterCom` ordering reference | `client_meal` |
| `CLI-05` | QR Coupons & Counter Verification | HMAC/EdDSA short-lived rotating QR tokens, counter kiosk/mobile scan verification, idempotent one-time redemption, real-time MG counter | `qr-links`, `standee` | `client_meal` |
| `CLI-06` | Guest Meals, Tuckshop & Wallet | Sponsor-requested guest meal approvals billed to cost-center, tuckshop barcode POS, prepaid employee wallet / UPI / payroll deduction ledger | New capability | `client_meal` |
| `CLI-07` | Feedback, Tickets & Client Dashboards | Meal/item ratings, complaints routed to unified `work_items`, compliance & vendor SLA portals, consumption/wastage/bill reconciliation views | `api/feedback`, `ticketing` | `client_ops` |
| `CLI-08` | Mobile App BFF (`/api/v1/mobile`) | Versioned REST endpoints for future mobile client (auth, company/building bind, menus, pre-order, rotating QR, wallet, notifications, guest requests) | Designed for future integration with `c:\compliances\CatterCom` | `api_bff` |

### D. Ecosystem C — INhouseFM Internal Workplace (`HRM`, `ITS`, `PRJ`, `COM`, `AST`, `GRC`, `DEV`, `AUT`, `ANL`)

| ID | Module | Core Capabilities & Sub-Features | Evolved From | DB Schema |
| :--- | :--- | :--- | :--- | :--- |
| `HRM-01` | Employee Master & Lifecycle | Internal employee records, designations, reporting manager DAG, interactive org chart, automated Joiner/Mover/Leaver onboarding & exit workflows | `employees`, `recruitment` | `hrms` |
| `HRM-02` | Attendance, Leave, WFH & Shifts | Geofenced/office/WFH check-ins, state-machine clock enforcement, leave accruals, multi-step Leave/WFH approvals, shifts & holiday calendars | `attendance`, `attendance-dashboard`, `corporate-calendar` | `hrms` |
| `HRM-03` | Appraisals, Hiring & HR Docs | OKR/appraisal review cycles, ATS requisition-to-hire pipeline, confidential HR policy attestations & encrypted personnel docs | `recruitment`, `ai-training`, `templates` | `hrms` |
| `HRM-04` | Payroll Export & Comp Vault | Isolated confidential compensation schema (restricted exclusively to HR Payroll role; inaccessible to Platform Super-Admins), attendance/LOP/meal-recovery export | New capability | `hrms_restricted` |
| `ITS-01` | Enterprise Helpdesk | Multi-department tickets (IT, HR, Ops, Facilities, Finance) & client escalations; auto-routing, assignment groups, Priority (Impact×Urgency), internal notes vs public replies | `ticketing` | `itsm` (extends `core_work`) |
| `ITS-02` | Employee Center & Catalogue | Self-service intake portal, structured schema-driven catalog items (laptop request, access request, vendor escalation, facility fix) | New capability | `itsm` |
| `ITS-03` | SLA Engine & Escalations | Calendar-aware SLA clocks (`business_hours`, `start/pause/resume/stop`), breach warnings at 75%/90%/100%, auto-escalation paths | New capability | `core_work` |
| `ITS-04` | Knowledge Base, Problem & Change | Role-scoped KB articles/FAQs, Problem RCA linking recurring incidents, Change Requests (`Standard`/`Normal`/`Emergency`) + CAB approval | `kam-notebook` concepts | `itsm` |
| `PRJ-01` | Projects, Kanban & Gantt | Projects, portfolios, milestones, hierarchical tasks/subtasks, dependency links, Kanban boards, calendar & Gantt timeline, `@mentions` | `task-manager` | `projects` |
| `PRJ-02` | Timesheets, Budgets & Capacity | Weekly worklogs against project tasks, approval workflows, cost vs budget tracking, resource utilization heatmaps | New capability | `projects` |
| `COM-01` | Contextual Collaboration | Direct 1:1 DMs, team/department/project channels, embedded ticket discussion streams, read receipts, search & `@mention` notifications | New capability | `comms` |
| `COM-02` | Email & Calendar Integration | Secure OAuth/Graph/Gmail/SMTP bridges: email-to-ticket threading, meeting scheduling, calendar sync, meeting notes -> auto-created action tasks | `nodemailer`, `googleapis` | `comms` |
| `AST-01` | IT Asset Management (ITAM) | Hardware & software licence registry, serial/warranty/AMC tracking, employee assignment & exit recovery, light CMDB service dependencies (`desktop-agent` ready) | `desktop-agent` | `itam` |
| `GRC-01` | Enterprise Risk & Compliance | Risk register, ISO 27001/SOC 2/DPDP control library, policy acceptance logs, audit evidence packages | `compliances` | `grc` |
| `DEV-01` | Developer Profiles & Vault | Engineering squads, developer skills, KMS envelope-encrypted integration credentials (`GitHub App`, `GitLab OAuth`, `Jenkins API`) | New capability | `devops` |
| `DEV-02` | Git & CI/CD Visibility Plane | Synced repos, branches, PRs, code reviews, commits, build runs, unit/security test summaries, SBOM digests | New capability | `devops` |
| `DEV-03` | Release & Deployment Governance | Environments (`dev`/`staging`/`prod`), CAB Change approval gate before Prod deploy, incident-to-commit blame/link, rollback tracking, DORA metrics | New capability | `devops` |
| `AUT-01` | Flow Studio & Webhooks | Admin-configurable Trigger -> Condition -> Approval -> Delay -> Action/Webhook automations with loop/depth/quota guardrails | `approvals` | `automation` |
| `ANL-01` | Analytics & Async Report Factory | Role-scoped operational dashboards, nightly historical KPI snapshots (`kpi_snapshots`), background Excel/PDF export jobs with expiry | `services_export.ts`, `export-meal-plans.ts` | `analytics` |
| `SEC-01` | Hardening & Verification Suite | OWASP/ASVS automated security scans, RLS penetration suite, load/stress benchmarks, DR backup/restore verification | New capability | N/A |
