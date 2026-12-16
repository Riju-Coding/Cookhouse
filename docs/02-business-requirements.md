# 02 — Business Requirements & Three-Ecosystem Architecture

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\02-business-requirements.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Codebase Context:** Evolves existing `C:\COOKHOUSEADMIN-MAIN` modules and preserves future integration parity with `c:\compliances\CatterCom`

---

## 1. Three-Ecosystem Business Architecture

```mermaid
flowchart TB
    subgraph PlatformCore["INhouseFM Unified Platform Core"]
        IAM["Identity, Multi-Org Context & RBAC/ABAC"]
        WORK["Unified Work Item, Approval & SLA Engine"]
        LEDGER["Audit, Document Vault, Notifications & Async Jobs"]
    end

    subgraph VendorEco["Ecosystem A: Vendor & Catering Operations ERP"]
        V1["Onboarding (KYB), Legal Entities & Kitchens"]
        V2["3-Way Ingredient Map, Recipes, BOM & Costing"]
        V3["5-Tier Menu Engineering & Combined Demand"]
        V4["Procurement (PO), GRN & FEFO Batch Stock"]
        V5["Kitchen Production, Dispatch, FSSAI & GST Billing"]
    end

    subgraph ClientEco["Ecosystem B: Corporate Client & Employee Dining"]
        C1["Tenant Org -> Sites -> Buildings -> Cafeterias"]
        C2["Employee Directory, Badge Map & Subsidies"]
        C3["Menu Publishing, Approval & Revision History"]
        C4["Pre-Orders, QR Coupons, Guest Meals & Tuckshop"]
        C5["Feedback, Complaints, Vendor SLA & Mobile BFF"]
    end

    subgraph InternalEco["Ecosystem C: INhouseFM Internal Organization"]
        I1["HRMS: Master, Attendance, Leave, WFH, Appraisals"]
        I2["Enterprise ITSM: IT/HR/Ops/Facilities/Finance Desk"]
        I3["Projects, Kanban/Gantt, Timesheets & Budgets"]
        I4["Collaboration, Email & Calendar Bridges"]
        I5["ITAM, GRC & DevOps (Git/CI/CD/Release) Control Plane"]
    end

    PlatformCore --> VendorEco
    PlatformCore --> ClientEco
    PlatformCore --> InternalEco

    V3 <-->|Menu Submit / Client Approval| C3
    C4 -->|Verified Redemptions & MG Rules| V5
    C5 -->|Escalated Client Tickets| I2
    I5 -->|Release Governance & Incident Links| PlatformCore
```

---

## 2. Ecosystem A — Vendor / Service Provider ERP

### End-to-End Operational Lifecycle
`Vendor Onboarding (KYB)` -> `Kitchen & Client Contract Setup` -> `Ingredient Standardization & 3-Way Linkup (Legacy/Rate/Master)` -> `Recipe BOM & Yield Costing` -> `5-Tier Client Menu Grid` -> `Combined Demand & MRP Indent` -> `Supplier RFQ & PO` -> `GRN & FEFO/FIFO Putaway` -> `Production KOT (PPQ x MG) & FSSAI CCP Checks` -> `Dispatch & Counter Handover` -> `Consumption & Wastage Capture` -> `GST Invoicing (SAC 996333) & Client Reconciliation` -> `Vendor Scorecard & Audits`.

### Complete Functional Scope (30 Mandatory Capabilities + Domain Extensions)
1. **Vendor Registration & Onboarding (`VND-01`):** Invite/self-registration portal, KYB document verification (PAN, GSTIN, FSSAI State/Central License, MSME Udyam, bank cancelled cheque), compliance review workflow.
2. **Vendor Company Profiles (`VND-01`):** Multi-GSTIN legal entities, trade brands/sub-brands (extending existing `brands` / `sub-brands`), insurance policies, escalation matrix.
3. **Vendor Contracts & Service Agreements (`VND-03`):** Rate cards per client/building, Minimum Guarantee (MG) slabs vs. actual per-plate pricing, event catering schedules, penalty clauses, renewal alerts.
4. **Branches, Central Kitchens & Commissaries (`VND-01`):** Hierarchy of `Vendor HQ -> Regional Hubs -> Central Kitchens -> Client Site Kitchens / Pantries`, production capacities, FSSAI unit-level license numbers.
5. **Client Assignments (`VND-03`):** Effective-dated mappings linking `Vendor Kitchen -> Client Org -> Site -> Building -> Cafeteria -> Service`.
6. **Vendor Workforce Management (`VND-02`):** Kitchen chefs, stewards, delivery drivers, site supervisors; mandatory FSSAI medical fitness certificates (yearly/semi-annual renewal tracking), police verification, shift rosters.
7. **Vendor Departments & Hierarchies (`VND-02`):** Operations, Culinary, Procurement, Store, QA/Food Safety, Dispatch, Billing.
8. **Menu Master Management (`VND-08`):** 5-tier structure (`Service -> Sub-Service -> Meal Plan -> Sub-Meal Plan -> Menu Item`) already established across Cookhouse & CatterCom (`menuManagementService.ts`), enhanced with standardized nutritional/allergen tags.
9. **Menu Engineering & Cyclic Grids (`VND-08`):** Weekly/monthly rotation calendars, popularity vs. margin classification (Star/Plowhorse/Puzzle/Dog), AI/Excel menu ingestion (`parse-company-menu-excel` evolved into schema-validated job pipeline).
10. **Ingredient Master & Categories (`VND-04`, `VND-05`):** Canonical ERP item catalog with HSN code, tax slab, purchase/base/recipe UOM conversions (`kg -> g`, `ltr -> ml`, `case -> pcs`), perishable flags, storage temperature class.
    - **Dual-Name & 3-Way Data Reconciliation (`VND-05`):** First-class mapping ledger preserving immutable Master Ingredient names while mapping **Old SQL Billing Names** (`recipeMaster`) and **Store Rate-Sheet Names** (`novRatesData`-class rate feeds), supporting authorized toggled billing/average reports cleanly.
11. **Recipe Master & Versions (`VND-06`):** Version-controlled standard recipes (`v1`, `v2`), yield %, cooking shrinkage, SOP instructions, equipment needed, effective date ranges.
12. **Bill of Materials (`VND-06`):** Single-portion BOM + automated batch explosion by planned plate count and **Per-Person Quantity (PPQ) by Minimum Guarantee (MG)**.
13. **Recipe & Food Costing (`VND-07`):** Live theoretical food cost using weighted-average stock cost, latest PO cost, or store rate-card snapshot, plus gross margin variance alerts against contract selling rates.
14. **Nutrition & Allergen Rollup (`VND-06`):** Auto-calculated macros (`kcal`, protein, carbs, fat, sodium) and FSSAI/global major allergen propagation from ingredients -> recipes -> published menus.
15. **Substitutions & Recipe Revisions (`VND-06`):** Controlled temporary ingredient substitution workflow enforcing allergen safety checks and client sign-off when dish profile alters.
16. **Procurement & Purchase Orders (`VND-09`):** Consolidated daily/weekly indent ("Combined Menu MRP Explosion" minus free usable FEFO stock), RFQ comparison, approval workflow, PDF/email PO dispatch.
17. **Supplier Management (`VND-04` / `VND-09`):** Supplier KYB, item-supplier rate cards, MOQs, lead times, FSSAI validity, OTIF (On-Time In-Full) quality scorecards.
18. **Inventory & Double-Entry Stock Ledger (`VND-10`):** Multi-location stock ledger (Main Store, Cold Room, Satellite Kitchen), atomic debit/credit stock movements, min/max par levels, physical stock-take adjustments with variance approval.
19. **GRN & Goods Receiving (`VND-10`):** Receipt against PO, tare/net weight entry, visual/temp QA acceptance, partial/excess tolerances, automatic 3-way match lock (`PO = GRN = Vendor Bill`) before AP payout.
20. **Batch & Expiry Tracking — FEFO/FIFO (`VND-10`):** Lot/batch code tracking, manufacturing/expiry dates, automated expiry buckets (`safe`, `near_expiry`, `critical`, `expired` mirroring `fefoFifoService.ts`), mandatory quarantine blocking expired stock from production issues.
21. **Production Planning (`VND-11`):** Daily kitchen indent consolidation across client pre-orders, historical walk-in curves, and contracted MG commitments.
22. **Kitchen Operations & Dispatch (`VND-11`):** Prep status boards, vessel/crate dispatch manifest generation (`dispatch` module), sealed tamper-tag IDs, dispatch vehicle temperature capture, site receiving signature.
23. **Wastage Management (`VND-11`):** Separate tracking of prep trim, kitchen overproduction, transit spoilage, expired batch write-off, and plate waste with Rupee cost attribution.
24. **Food Safety & Quality Control (`VND-12`):** Digital Schedule 4 / HACCP checklists, chiller/freezer/bain-marie temperature logs, food-sample retention register, photo-verified hygiene audits.
25. **FSSAI & Regulatory Documents (`VND-12`):** Document vault for central/state licenses, water test reports, NABL food testing, pest control logs with automated T-30/T-15/T-7 expiry escalation tickets.
26. **Vendor Billing & Invoicing (`VND-13`):** Consolidated monthly/fortnightly client invoices driven by verified consumption + MG shortfall/excess rules + tuckshop + special events, credit/debit notes.
27. **Client-Wise Financial Reconciliation (`VND-13`):** Interactive line-by-line dispute/clarification workbench between vendor finance and corporate admin, locking approved billing periods.
28. **Taxes, GST & Financial Reporting (`VND-13`):** Automated CGST+SGST vs. IGST tax engine, SAC `996333` (canteen/catering) vs. HSN retail items, 5% without ITC vs. 18% with ITC configuration per contract, GSTR-1/tally-ready exports.
29. **Vendor Performance Evaluation (`VND-14`):** Automated monthly KPIs (on-time setup, temperature pass rate, complaint ratio, audit score, wastage %) feeding renewal decisions.
30. **Vendor Compliance & Audit Management (`VND-14`):** Scheduled audit calendar, finding severity grading, time-bound CAPA remediation tasks tracked in the unified Work Engine.

---

## 3. Ecosystem B — Client Organization Ecosystem

### Corporate Organizational Hierarchy
`Client Tenant (Enterprise Group)` -> `Legal Entities (GSTIN)` -> `Campuses / Sites` -> `Buildings / Towers` -> `Cafeterias / Food Counters` -> `Meal Service Windows`.

### Functional Scope (30 Mandatory Capabilities + Mobile Readiness)
1. **Organization Onboarding (`CLI-01`):** Verified enterprise account creation, domain binding, contract linkage, privacy notice configuration (DPDP Act 2023).
2. **Profile & Policies (`CLI-01`):** Billing entities, fiscal rules, meal cancellation cutoffs, guest quota rules, subsidy policy templates.
3. **Buildings, Branches & Locations (`CLI-01`):** Multi-city campuses, buildings, floor/wing zoning, turnstile/cafeteria capacities.
4. **Departments & Business Units (`CLI-01`):** Cost-center hierarchy for headcount reporting and departmental meal/guest chargebacks.
5. **Employee Directory & Onboarding (`CLI-02`):** CSV/Excel bulk import job (background processed with validation preview), SCIM/SSO sync hooks.
6. **Employee ID & Email Mapping (`CLI-02`):** Unified mapping of `employee_code`, `corporate_email`, `badge_rfid`, `phone_e164` scoped strictly per client tenant.
7. **Employee Lifecycle (`CLI-02`):** `Invited -> Active -> Leave -> Suspended -> Offboarded`; offboarding immediately invalidates subsidized ordering & active QR meal tokens.
8. **Organization Administrators (`CLI-01`):** Tenant-wide governance, contracts, billing reconciliation, all-site analytics.
9. **Site Administrators (`CLI-01`):** Campus-wide oversight of buildings, vendor rosters, compliance dashboards, and escalated tickets.
10. **Building & Cafeteria Administrators (`CLI-01`/`CLI-03`):** Floor-level meal supervision, live counter monitoring, menu approvals, guest approvals.
11. **Vendor Assignment (`CLI-01`/`VND-03`):** Assigning one or multiple vendors to specific buildings/counters within the same campus.
12. **Menu Display & Publishing (`CLI-03`):** Date-scoped building menu matrix with calorie/allergen/veg markers and multi-language labels where enabled.
13. **Menu Approval & Revision Workflows (`CLI-03`):** Formal state machine: `Draft -> Submitted by Vendor -> Client Review -> Changes Requested / Approved -> Published`.
14. **Menu Version History (`CLI-03`):** Immutable snapshot of every approved/published menu revision with timestamp, actor, and diff.
15. **Meal Schedules & Service Windows (`CLI-03`):** Configurable order start/cutoff times, cancellation cutoff, counter service hours, holiday exclusions.
16. **Meal Categories & Food Options (`CLI-03`/`CLI-04`):** Standardized categories, add-ons, portion variants, dietary flags.
17. **Employee Meal Selection (`CLI-04`):** Advance weekly/daily meal booking to help vendors size kitchen indents accurately.
18. **Employee Food Ordering (`CLI-04`):** Real-time counter ordering with live stock/cap decrements (atomic database reservations to prevent overselling).
19. **QR-Based Meal Coupons (`CLI-05`):** Cryptographically signed dynamic tokens (HMAC/JWT short TTL or rotating nonce) verified by vendor counter scanner devices with offline-tolerant replay ledger.
20. **Meal Subsidies & Eligibility (`CLI-04`):** Evaluates employee grade/department/shift/building to compute `Employer Subsidy ₹` vs. `Employee Co-pay ₹` vs. `Full Charge ₹`.
21. **Employee-Wise Consumption (`CLI-05`):** Self-service meal history for employees; aggregated cost-center reports for admins (with role-gated PII protection).
22. **Guest Meal Management (`CLI-06`):** Visitor/client guest meal requests with manager/admin approval and sponsor cost-center chargeback.
23. **Full-Charge & Subsidized Transactions (`CLI-06`):** Double-entry sub-ledger cleanly tracking subsidized entitlement use, co-pay settlements, wallet top-ups, and full-charge purchases.
24. **Cafeteria Operations (`CLI-05`):** Live counter queue status, served vs. MG progress bar, item sold-out overrides.
25. **Tuckshop Management (`CLI-06`):** Packaged snacks/beverages POS, barcode SKU scan, MRP billing, FEFO shelf checks.
26. **Employee Feedback (`CLI-07`):** Post-consumption rating triggers, item-level scoring, structured tag feedback.
27. **Complaints & Service Requests (`CLI-07`):** Automatically creates linked `work_items` assigned to Vendor Site Lead + Client Building Admin with SLA timers.
28. **Compliance Dashboards (`CLI-07`):** Building-level view of vendor FSSAI status, daily temp logs, medical certs, hygiene scores.
29. **Vendor Performance Dashboards (`CLI-07`):** Monthly vendor KPIs, SLA attainment, meal variance, feedback trends.
30. **Consumption, Wastage & Financial Reports (`CLI-07`/`ANL-01`):** Asynchronous downloadable Excel/PDF packs scoped to authorized client/building permissions.

### Future Employee Mobile Application Readiness (`CLI-08`)
- Dedicated mobile API boundary (`/api/v1/mobile/*`) supporting all 11 mobile journeys listed in Part 1B without sharing admin web session cookies (`OAuth2/OIDC PKCE` + OTP + refresh-token rotation + device binding).
- **Existing Codebase Isolation Rule:** `c:\compliances\CatterCom` will remain untouched during initial INhouseFM research and core phases, functioning as a behavioral/domain reference for menu hierarchies, attendance, FEFO, and mobile UX.

---

## 4. Ecosystem C — INhouseFM Internal Organization

INhouseFM operates its own internal company inside its own isolated internal tenant (`org_type = 'PLATFORM_OPERATOR'`) using the exact same platform engines:

1. **HRMS (`HRM-01`..`HRM-04`):** Employee master, org hierarchy (`reporting_manager_id` DAG), automated onboarding/offboarding checklists (spawning IT/Facilities/HR tasks), geofenced/shift attendance, leave & WFH requests with multi-tier approvals, holiday calendars, shift scheduling, confidential HR document vault, policies, appraisals, ATS recruitment pipeline, and isolated payroll export module.
2. **Enterprise ITSM / Helpdesk (`ITS-01`..`ITS-04`):** Unified Employee Center supporting IT, HR, Operations, Facilities, and Finance tickets; Incidents, Service Requests, Problems + RCA, and Changes + CAB approvals; Priority matrices, multi-stage SLAs, auto-routing, assignment groups, public vs. internal comments, attachments, and versioned Knowledge Base.
3. **Project & Task Management (`PRJ-01`..`PRJ-02`):** Projects, milestones, tasks/subtasks, dependencies, Kanban/Calendar/Gantt views, timesheets & worklogs, budgets, approvals, workload capacity, and portfolio health reporting.
4. **Communication & Collaboration (`COM-01`..`COM-02`):** Direct messages, group/department/project channels, embedded work-item threads, file sharing, `@mentions`, unified search, plus **secure OAuth/API integrations** with Google Workspace / Microsoft 365 for email threading and meeting/calendar sync (avoiding rebuilding an SMTP mail server or live video SFU unnecessarily).
5. **IT Asset Management (`AST-01`):** Hardware & software licence registry linked to CMDB-lite asset graph, employee device allocation & offboarding return tracking (`desktop-agent` inventory telemetry integration candidate), warranty alerts, maintenance tickets, and IT procurement tie-ins.
6. **Developer & DevOps Workspace (`DEV-01`..`DEV-03`):** Developer profiles, engineering squads, encrypted integration layer over **GitHub, GitLab, and Jenkins** (GitHub App / OAuth tokens encrypted via KMS envelope encryption — never plaintext), repository/branch/PR/commit/review visibility, CI/CD build & test history, environment registry (`dev/staging/prod`), release approvals (CAB Change Request bridge), production incident-to-deploy linking, rollback history, and engineering velocity dashboards.
