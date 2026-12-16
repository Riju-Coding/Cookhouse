# 01 — Product Vision: INhouseFM Enterprise Business Operating System

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\01-product-vision.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Target Evolution:** Transform `C:\COOKHOUSEADMIN-MAIN` (Cookhouse Admin) into **INhouseFM** while preserving live continuity and keeping `C:\compliances\CatterCom` decoupled as a future mobile consumer endpoint.

---

## 1. Executive Thesis

**INhouseFM** is a multi-tenant, B2B **Enterprise Business Operating System** that unifies three interdependent stakeholder ecosystems on a single secure foundation:

1. **Ecosystem A — Vendor & Service Provider ERP:** Full catering and workplace-services lifecycle covering vendor onboarding, multi-kitchen commissaries, 3-way ingredient/rate reconciliation, recipe BOMs, PPQ/MG production planning, procurement (PO/GRN/FEFO batch inventory), FSSAI food safety logs, GST invoicing (`SAC 996333`), and client-wise financial reconciliation.
2. **Ecosystem B — Corporate Client Organizations:** Tenant-isolated organization, site, building, and cafeteria hierarchy, employee directories, menu governance & revision workflows, meal subsidy policies, dynamic QR coupons, guest meals, tuckshop POS, vendor performance SLAs, and Mobile BFF APIs for employee apps (compatible with future integration to `CatterCom`).
3. **Ecosystem C — INhouseFM Internal Enterprise Workplace:** The platform operator's own internal operating system—combining **HRMS**, **Enterprise ITSM/Helpdesk** (modeled on ServiceNow ITSM/HRSD/WSD workflows), **Project & Task Management**, **Contextual Communication / Email / Calendar integrations**, **IT Asset Management (ITAM)**, **GRC**, and a **Developer & DevOps Control Plane** over GitHub/GitLab/Jenkins.

---

## 2. Turning Cookhouse Admin into INhouseFM: Reality & Opportunity

Inspecting `C:\COOKHOUSEADMIN-MAIN` reveals why transitioning to an enterprise platform architecture is essential right now:

### What Cookhouse Admin Already Proven
- Rich domain vocabulary already modeled in `app/admin/*`: 5-tier menu structures (`services -> sub-services -> meal-plans -> sub-meal-plans -> menu-items`), `company-menus`, `combined-menu`, `meal-plan-structure` (Minimum Guarantee & PPQ planning), `ingredients` (3-Way Linkup across Legacy SQL, Rate Sheet `novRatesData.ts`, and Master Catalog), `recipes`, `contracts`, `compliances`, `attendance`, `recruitment`, `ticketing`, and `task-manager`.
- Modern React/Next.js UI toolkit (`next@14.2.16`, Tailwind CSS v4, Radix UI primitives, `cmdk`, `recharts`, `zod`, `exceljs`).
- Operational momentum: real SQL data ingestion, Excel menu parsers, 3 PM email automations, and live companion touchpoints in `CatterCom`.

### Why Cookhouse Admin Cannot Scale As-Is Into an Enterprise Platform
1. **Browser-Centric Authorization (`lib/auth-guard.ts`):** Security checks currently rely on client-side Firebase Auth state and permissive Firestore rules (`allow read: if isAuthed();`), which violates B2B multi-tenant isolation, OWASP API Security Top 10 (API1 BOLA / API5 BFLA), and India DPDP Act 2023 controls.
2. **Unnormalized NoSQL Document Storage for Relational ERP Workflows:** Costing snapshots, multi-level BOMs, double-entry stock ledgers, PO-GRN-Invoice 3-way matching, SLA timers, and HR/Finance isolation require ACID relational integrity, foreign keys, database transactions, and PostgreSQL Row-Level Security (RLS).
3. **Disconnected Operational Subsystems:** Today's `ticketing` syncs to Google Sheets (`app/api/tickets/sync-to-sheets/route.ts`), attendance alerts run inside Next.js API routes, and internal HR/DevOps/ITAM workflows lack a shared Task, Approval, SLA, and CMDB graph.
4. **Workspace Clutter & Script Debt:** One-off root Python/TS patch scripts and large monolithic page components (2,500+ line UI pages containing business logic directly inside client components) impede multi-developer velocity and automated testing.

---

## 3. Architectural North Star: Learning From ServiceNow & Enterprise Leaders

INhouseFM studies **ServiceNow** as its primary workflow/platform architectural model—and pairs it with **Odoo / SAP / Oracle** ERP rigor and **Linear / Workday / JSM** user ergonomics—while remaining **100% original in code, branding, and UX**:

| Concept Adopted From ServiceNow | How INhouseFM Implements It Originally |
| :--- | :--- |
| **Single System of Action (`Now Platform`)** | Shared PostgreSQL + Event-Driven Modular Monolith (`core.organizations`, `core.sites`, `core.users`, `core.work_items`, `core.approvals`, `core.audit_log`) backing all 3 ecosystems. |
| **Polymorphic Work Engine (`task` inheritance)** | Unified `work_items` backbone extended by Incidents, Service Requests, Menu Change Requests, Vendor Onboarding Cases, Leave/WFH Requests, CAPA Actions, and Release Change Requests—all sharing SLAs, assignment groups, comments, work notes, and audit trails. |
| **Scoped Confidentiality (`HRSD` isolation)** | Strict application-domain boundaries + ABAC attribute guards ensuring Platform IT Admins or DevOps engineers can **never** query confidential HR PII, salaries, or medical docs without explicit HR scope & audit logging. |
| **Declarative Automation (`Flow Designer`)** | JSON/DAG workflow definitions with triggers, role/manager resolvers, conditional branching, multi-step approvals, SLA escalation timers, and signed outbound webhooks. |
| **DevOps Control Plane (`DevOps Change Velocity`)** | Visibility & approval governance over GitHub/GitLab PRs, Jenkins/Actions CI runs, and production deployment Change Requests—without rebuilding Git hosting or CI runners. |

---

## 4. Target Scale & Non-Negotiable Principles

The INhouseFM architecture is designed to evolve smoothly from `COOKHOUSEADMIN-MAIN`'s current footprint to **hundreds of enterprise client & vendor tenants, thousands of physical buildings/kitchens, and 200,000+ active users**:

1. **Zero Client-Trusted Tenant Context:** `tenant_id` and `organization_context` are derived strictly from verified server sessions + explicit membership grants (`user_org_memberships`) and enforced at both API Policy layer and PostgreSQL RLS (`FORCE ROW LEVEL SECURITY`).
2. **Modular Monolith First, Extraction-Ready:** Enforce strict module boundaries inside a clean codebase (`src/core/*`, `src/modules/vendor-erp/*`, `src/modules/client-portal/*`, `src/modules/workplace/*`) communicating through typed service interfaces and transactional outbox events.
3. **Dual-Run Strangler Migration:** Evolve `COOKHOUSEADMIN-MAIN` domain-by-domain without breaking active Firestore menu/recipe/attendance workflows or `CatterCom` app compatibility during transition.
4. **Immutable Financial, Inventory & Audit Ledgers:** Invoice lines, GST tax breakdowns, GRN stock batches, meal coupon redemptions, and security events are append-only ledger records.
5. **No Compliance Theatre:** Align technically with OWASP ASVS, NIST CSF 2.0, ISO 27001:2022, SOC 2, DPDP Act 2023, GST, and FSSAI Schedule 4, without claiming formal certifications until audited.
