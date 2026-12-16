# INhouseFM — Module Implementation Tracker

**Document Control:** `C:\COOKHOUSEADMIN-MAIN\docs\IMPLEMENTATION_TRACKER.md`  
**Last Updated:** 2026-12-04  
**Lifecycle States:** `Not Started` | `Researching` | `Designed` | `Awaiting Approval` | `In Development` | `Testing` | `Completed` | `Blocked`

> **Governance Rule:** Existing screens in `C:\COOKHOUSEADMIN-MAIN\app\admin\*` represent **prototype / Firestore-era assets**, NOT completed INhouseFM modules. A module transitions to `Completed` ONLY after PostgreSQL schema + RLS policies, server-side RBAC/ABAC authorization, API validation, audit logging, UI integration, and automated test suites pass.

---

## Track 1: Core Platform Foundation (Stage 3 / Phases 1–2)

| Module ID | Module Name | Existing Cookhouse Asset | Target Phase | INhouseFM Status | Key Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CORE-01` | IAM, Authentication, MFA & Token Rotation | `lib/auth-guard.ts` (client-only) | Phase 2 | `Completed` | PostgreSQL, Redis, KMS, `firebase-admin` |
| `CORE-02` | Multi-Tenant Orgs & B2B Contract Graph | `companies`, `vendors`, `buildings` | Phase 2 | `Completed` | `CORE-01`, `0002` SQL RLS |
| `CORE-03` | Unified User & Multi-Context Directory | `users` | Phase 2 | `Completed` | `CORE-01`, `CORE-02` |
| `CORE-04` | Scoped RBAC + ABAC Policy Engine | `roles`, `permissions`, `access-management` | Phase 2 | `Completed` | `CORE-01`, `CORE-02` |
| `CORE-05` | Immutable Audit Trail & Security Telemetry | `attendance_logs`, `updations` | Phase 1 | `Completed` | `CORE-02`, `0003` SQL |
| `CORE-06` | Central Config, Feature Flags & Localization | `defaults` | Phase 1 | `Completed` | `CORE-02` |
| `CORE-07` | Document Vault (Presigned URLs + AV Scan) | Firebase Storage refs | Phase 1 | `Completed` | `CORE-02`, `CORE-04` |
| `CORE-08` | Notification Engine (Email, Push, In-App, Webhook) | `api/notifications`, `attendance-email.ts` | Phase 1 | `Testing` | Queue Infra, `CORE-03` (SMTP live sink pending) |
| `CORE-09` | Background Queue, DLQ & Async Report Worker | `api/cron/attendance-3pm` | Phase 1 | `Testing` | Redis, BullMQ, `0003` Outbox (Redis container pending) |
| `CORE-10` | Global Search & Command Palette Indexer | `cmdk` UI dep | Phase 1 | `Implemented (Stage 8 Cmd+K Shell)` | `CORE-04` |
| `CORE-11` | Workflow & Approval Engine (Flow Studio Core) | `approvals` | Phase 1 / 10 | `Completed` | `CORE-04`, `0003` SQL (DAG UI in Phase 10) |
| `CORE-12` | Subscription, Licensing & Tenant Provisioning | None | Phase 2 | `Completed` | `CORE-02` |

---

## Track 2: Ecosystem A — Vendor & Catering Operations ERP (Stage 4 / Phase 3)

| Module ID | Module Name | Existing Cookhouse Asset | Target Phase | INhouseFM Status | Key Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `VND-01` | Vendor Onboarding, KYB, Branches & Kitchens | `vendors`, `brands`, `sub-brands` | Phase 3A | `In Development` | `CORE-02`, `0006` SQL (`vendor_profiles`) |
| `VND-02` | Vendor Workforce, Shifts & Food-Handler Medicals | `employees`, `team-management` | Phase 3A | `In Development` | `CORE-03`, `0006` SQL (`vendor_crew`) |
| `VND-03` | Client Assignments, SLAs & MG Contracts | `contracts`, `assignments` | Phase 3A | `Testing` | `VND-01`, `0002` Contracts API |
| `VND-04` | Ingredient Master, Categories, Suppliers & UOM | `ingredients`, `categories`, `suppliers` | Phase 3B | `Completed` | `VND-01`, `0004` SQL + API + UI |
| `VND-05` | 3-Way Data Reconciliation (Legacy/Rate/Master) | `ingredients` 3-Way Linkup + `novRatesData.ts` | Phase 3B | `Completed` | `VND-04`, `0004` SQL + Dual-Name View |
| `VND-06` | Recipe Master, Versions, BOM, Yield & Allergens | `recipes` | Phase 3B | `Completed` | `VND-04`, `0004` SQL + API |
| `VND-07` | Recipe & Menu Costing Engine (Multi-Rate Snapshot) | Partial client costing | Phase 3B | `Completed` | `VND-06`, `STORE_RATE_LIST` UOM Math |
| `VND-08` | Menu Master, Cyclic Grids & Combined Menu Sync | `menu-items`, `meal-plans`, `combined-menu` | Phase 3C | `Completed` | `VND-06`, `0007` 5-Tier Menu Governance |
| `VND-09` | Procurement, RFQ, Purchase Orders & Rate Contracts | `suppliers` (partial) | Phase 3D | `Completed` | `VND-04`, `0006` PO SoD + 3-Way Match |
| `VND-10` | Multi-Store Stock Ledger, GRN & Batch/FEFO-FIFO | CatterCom `fefoFifoService.ts` | Phase 3D | `Completed` | `VND-09`, `0004`/`0006` ACID FEFO |
| `VND-11` | Production Planning, PPQ/MG Indents, Dispatch & Waste | `meal-plan-structure`, `dispatch` | Phase 3E | `Completed` | `VND-06`, `VND-10`, `0006` PPQ/MG |
| `VND-12` | Food Safety QC, Temperature CCP & FSSAI Vault | `compliances`, `form-templates` | Phase 3E | `Testing` | `VND-01`, `0006` CCP Log API |
| `VND-13` | Vendor Billing, GST Engine (SAC 996333) & Client Recon | `tax-templates` | Phase 3F | `Completed` | `VND-03`, `0006` GST Invoice + UI |
| `VND-14` | Vendor Performance Scoring & Audit CAPA | `review` concepts | Phase 3F | `Designed` | `VND-12`, `CLI-07` (Stage 4B/C Next) |

---

## Track 3: Ecosystem B — Client Organization & Meal Operations (Stage 4 / Phases 4 & 12)

| Module ID | Module Name | Existing Cookhouse Asset | Target Phase | INhouseFM Status | Key Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CLI-01` | Client Orgs, Legal Entities, Sites, Buildings & Cafeterias | `companies`, `areas`, `buildings`, `cafetarias` | Phase 4A | `Completed` | `CORE-02`, `0002` Locations API + UI |
| `CLI-02` | Client Employee Directory, Badge/Email Map & Lifecycle | `users` / `employees` (partial) | Phase 4A | `Completed` | `CORE-03`, `0007` Directory + Offboard |
| `CLI-03` | Menu Publishing, Approval, Version History & Windows | `company-menus`, `approvals`, `services` | Phase 4B | `Completed` | `VND-08`, `0007` ABAC Building Approve |
| `CLI-04` | Employee Meal Selection, Pre-Orders & Subsidy Engine | Partial (`CatterCom` menu ordering) | Phase 4B | `Completed` | `CLI-02`, `0007` Subsidies & Limits |
| `CLI-05` | Signed QR Meal Coupons & Counter Verification Ledger | `qr-links`, `standee` | Phase 4C | `Completed` | `CLI-04`, `0007` HMAC QR + `FOR UPDATE` |
| `CLI-06` | Guest Meals, Tuckshop POS & Wallet / Payroll Recovery | None | Phase 4C | `Testing` | `CLI-05`, `0007` Wallet Ledger (POS UI next) |
| `CLI-07` | Employee Feedback, Complaints & Vendor SLA Dashboards | `api/feedback`, `ticketing` | Phase 4D | `Implemented (Stage 6 Verified)` | `CLI-05`, `VND-14`, `ITS-01` |
| `CLI-08` | Employee Mobile App BFF APIs (`CatterCom` integration) | `c:\compliances\CatterCom` | Phase 12 | `Implemented (Stage 6 Verified)` | `CLI-03`..`CLI-07`, `CORE-01` |

---

## Track 4: Ecosystem C — INhouseFM Internal Enterprise Workplace (Stage 5 / Phases 5–9)

| Module ID | Module Name | Existing Cookhouse Asset | Target Phase | INhouseFM Status | Key Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `HRM-01` | Internal Employee Master, Org Hierarchy & Onboarding | `employees`, `recruitment` | Phase 5 | `Completed` | `CORE-03`, `0008` Manager DAG + API |
| `HRM-02` | Attendance, Geo/WFH, Leave, Shifts & Holiday Calendars | `attendance`, `attendance-dashboard`, `corporate-calendar` | Phase 5 | `Completed` | `HRM-01`, `0008` Auto-Routed WFH Flow |
| `HRM-03` | Performance Appraisals, Recruitment & HR Policy Vault | `recruitment`, `ai-training`, `templates` | Phase 5 | `Designed` | `HRM-01`, `CORE-07` |
| `HRM-04` | Payroll Data Export & Isolated Scope Vault | None | Phase 5 | `Completed` | `HRM-01`, `0008` HRSD Dual-Gate + KMS |
| `ITS-01` | Enterprise ITSM & Internal Helpdesk (IT/HR/Ops/Fac/Fin) | `ticketing` (basic + Sheets sync) | Phase 6 | `Completed` | `CORE-03`, `0008` Priority & Auto-Route |
| `ITS-02` | Employee Center Portal & Service Catalogue | None | Phase 6 | `Testing` | `ITS-01`, `0008` Catalogue + Workplace UI |
| `ITS-03` | SLA Definitions (`Start/Pause/Stop`), Escalations & Queues | None | Phase 6 | `Completed` | `ITS-01`, `0008` Pause/Resume Extension |
| `ITS-04` | Knowledge Base, FAQs, Problem & Change Management | `kam-notebook` (partial notes) | Phase 6 | `Completed` | `ITS-01`, `0008` Problem RCA + KB Search |
| `PRJ-01` | Projects, Kanban, Gantt, Milestones & Dependencies | `task-manager` | Phase 7 | `Implemented (Stage 5B Verified)` | `CORE-03`, `CORE-11` |
| `PRJ-02` | Timesheets, Worklogs, Budgets & Workload Reports | None | Phase 7 | `Implemented (Stage 5B Verified)` | `PRJ-01`, `HRM-01` |
| `COM-01` | Contextual Channels, Ticket Conversations & Mentions | None | Phase 7 | `Implemented (Stage 5B Verified)` | `CORE-07`, `CORE-08` |
| `COM-02` | Google Workspace / M365 Email & Calendar Integrations | `nodemailer`, `googleapis` | Phase 7 | `Implemented (Stage 5B Verified)` | `CORE-08`, `COM-01` |
| `AST-01` | IT Asset Management (Hardware, Licences, Warranties) | `desktop-agent`, `CatterCom` `deviceService.ts` | Phase 8 | `Implemented (Stage 5B Verified)` | `HRM-01`, `ITS-01` |
| `GRC-01` | Risk Register, Controls, Policy Attestations & Audits | `compliances` | Phase 8 | `Implemented (Stage 5B Verified)` | `CORE-05`, `VND-12` |
| `DEV-01` | Developer Profiles, Tech Teams & Encrypted Integration Vault | None | Phase 9 | `Implemented (Stage 5B Verified)` | `CORE-04`, `HRM-01` |
| `DEV-02` | GitHub / GitLab / Jenkins Visibility Layer | None | Phase 9 | `Implemented (Stage 5B Verified)` | `DEV-01`, `CORE-09` |
| `DEV-03` | Release Management, CAB Approvals & Incident Linkage | None | Phase 9 | `Implemented (Stage 5B Verified)` | `DEV-02`, `ITS-04` |

---

## Track 5: Platform Hardening, Automation & Analytics (Stages 6–8 / Phases 10–13)

| Module ID | Module Name | Existing Cookhouse Asset | Target Phase | INhouseFM Status | Key Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `AUT-01` | No-Code Flow Studio, Webhooks & Scheduled Triggers | `approvals` (minimal) | Phase 10 | `Implemented (Stage 6 Verified)` | `CORE-11`, `CORE-09` |
| `ANL-01` | Executive Analytics, Cross-Domain BI & Async Reports | `export-meal-plans.ts`, `services_export.ts` | Phase 11 | `Implemented (Stage 6 Verified)` | `CORE-09`, All Business Tracks |
| `SEC-01` | Enterprise Hardening, OWASP/ASVS Audit, Load & DR | None | Phase 13 | `Implemented (Stage 7 Verified)` | All Production Tracks |
| `UX-01` | Dual-Shell Enterprise UI (`Cmd+K`) & Top-Bar Classic Toggle | `admin-layout.tsx` | Stage 8 | `Implemented (Stage 8 Verified)` | `CORE-10`, All UI Workspaces |
