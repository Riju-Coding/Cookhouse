# 06 — User Personas, Multi-Context Identity & Permission Matrix

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\06-user-personas-and-roles.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Security Rule:** Every user identity (`core_iam.users`) can hold **zero, one, or many Organization Memberships** across Vendor, Client, and Internal organizations, with distinct roles and fine-grained ABAC scopes per membership.

---

## 1. Multi-Context Identity Principle

In B2B operations, a real person frequently wears different hats across organizational boundaries:
- An **INhouseFM Account Manager (KAM)** manages operational readiness for 5 Corporate Clients and coordinates with 3 Catering Vendors, while simultaneously acting as a standard **Employee** inside INhouseFM's own HRMS & Helpdesk (submitting leave, viewing their own payslips/IT tickets).
- A **Vendor Site Manager** manages Kitchen Operations for Vendor X specifically inside Client Corp A's Building 3—and must **never** see Vendor Y's recipes or Client Corp B's consumption numbers!
- A **Corporate Client Admin** manages employees and menus across Client Corp A's 4 campuses, but cannot see INhouseFM's internal HR records or vendor raw-material purchase costs unless contractually open-book.

### How Active Context Works at Runtime
1. User authenticates once into their global `UserIdentity`.
2. Their active session carries the list of valid `(membership_id, org_id, org_type, role_ids[], scope_bindings)` granted in the database.
3. For every request, the server resolves the target `organization_context` from the signed session (or validates an explicit workspace switcher selection against server-stored memberships—**never trusting arbitrary `X-Tenant-Id` headers**).
4. Both **RBAC** (`permission_key`, e.g., `menu:approve`) and **ABAC** (attribute conditions: `building_id IN assigned_buildings`, `sensitivity <= allowed_tier`) evaluate server-side before PostgreSQL RLS sets `SET LOCAL app.current_org_id`.

---

## 2. Primary Stakeholder Personas

| # | Persona | Ecosystem | Typical Responsibilities | Key Workspace | Strict Data Boundaries |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P1** | **Platform Super Admin** | Platform Operator | Provision vendor/client tenants, configure global feature flags, manage SSO/integrations, audit platform health | Platform Control Tower | **Blocked** from confidential HR PII/medical/payroll content (`HRSD` scope) and unconsented client employee PII |
| **P2** | **Vendor Owner / Director** | Vendor | Multi-kitchen P&L, rate contracts, GST billing, client reconciliation, executive wastage/margin analytics | Vendor ERP Command Center | Only their own Vendor Org + contracted Client summary metrics |
| **P3** | **Vendor Ops / Kitchen Manager** | Vendor | Menu planning, PPQ/MG production KOTs, GRN, FEFO batches, FSSAI CCP temp logs, site dispatch | Vendor Kitchen & Ops Workspace | Assigned Vendor branches/kitchens + assigned Client building service windows only |
| **P4** | **Vendor Storekeeper / Procurement** | Vendor | 3-Way ingredient linkup, supplier RFQs, POs, GRN receiving, physical stock adjustments | Vendor Store & Procurement | Own Vendor warehouses; no visibility into client employee PII |
| **P5** | **Vendor Finance Executive** | Vendor | Rate costing, client MG vs actual reconciliation, GST invoices, credit/debit notes, AP 3-way match | Vendor Finance & Billing | Financial tables for own Vendor Org; no HR payroll access |
| **P6** | **Corporate Client Admin** | Client | Client onboarding, legal entities, site/building setup, employee directory, vendor SLA & billing recon | Client Corporate Admin Workspace | Own Client Org only; **never** sees vendor's internal raw-material margins/supplier PO costs |
| **P7** | **Client Site / Building Admin** | Client | Cafeteria counter setup, menu revision approvals, daily headcount/MG tracking, guest meal approvals | Client Site & Cafeteria Ops | Assigned Site/Buildings only |
| **P8** | **Corporate Employee** | Client | Browse menus, pre-order meals, redeem dynamic QR coupons, track meal history, request guest meals, raise food feedback/tickets | Client Employee Portal / Future Mobile App | Own employee profile, own orders/coupons/wallet & public building menus only |
| **P9** | **INhouseFM HR Executive / Payroll** | Internal | Employee master, onboarding/exit workflows, leave/WFH policy, appraisals, payroll exports | Internal HR & People Workspace | Sole authorized reader of `hrms_restricted` payroll/ID/medical PII (strictly audited) |
| **P10** | **INhouseFM IT / Ops Support Engineer** | Internal | Resolve IT/HR/Ops/Facilities/Client escalated tickets within SLA, manage KB, track IT assets | Support & ITSM Queue Workspace | Ticket content in assigned queues; **blocked** from salary/HR confidential fields |
| **P11** | **INhouseFM Project / Account Manager** | Internal | Manage delivery projects, Gantt/Kanban tasks, vendor audits, timesheets, cross-org escalations | Delivery & PMO Workspace | Assigned projects & assigned client/vendor operational metrics |
| **P12** | **INhouseFM Developer / DevOps Lead** | Internal | Monitor GitHub/GitLab PRs, CI pipelines, submit production Change Requests, review incidents & rollbacks | Engineering & Release Workspace | Internal repos/deployments/incidents; **zero** access to HR salaries or raw corporate customer PII |

---

## 3. Role & Permission Matrix (RBAC + ABAC)

Legend: **C** = Create, **R** = Read, **U** = Update, **D** = Delete/Archive, **A** = Approve, **O** = Own/Assigned Scope Only, **T** = Tenant Scope Only, **B** = Assigned Building/Kitchen Scope Only, **—** = Strictly Denied (Server + RLS).

| Capability Domain | Platform Admin (P1) | Vendor Owner (P2) | Vendor Kitchen Mgr (P3) | Vendor Finance (P5) | Client Corp Admin (P6) | Client Bldg Admin (P7) | Client Employee (P8) | Internal HR Exec (P9) | Internal IT Support (P10) | Internal Dev/DevOps (P12) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Tenant Provisioning & Licensing** | **CRUDA** | R (Self) | — | R (Self) | R (Self) | — | — | — | — | — |
| **Vendor Kitchens, Recipes & Costing** | R (Meta) | **CRUD** (T) | **CRU** (B) | R (T) | — (Blind to Cost) | — | — | — | — | — |
| **3-Way Ingredient Map & PO / GRN** | — | **CRUDA** (T) | **CRU** (B) | **RU** (T) | — | — | — | — | — | — |
| **FEFO Batches & FSSAI Logs** | R (Audit) | **CRU** (T) | **CRU** (B) | R (T) | R (Compliance Summary T) | R (Compliance Summary B) | — | — | — | — |
| **5-Tier Menu Draft & Submit** | — | **CRU** (T) | **CRU** (B) | — | R (Contracted T) | R (Contracted B) | R (Published B) | — | — | — |
| **Client Menu Approve & Publish** | — | R (Status) | R (Status) | — | **RA** (T) | **RA** (B) | — | — | — | — |
| **Client Employee Directory & Subsidies** | — (Masked) | — | — | — | **CRUD** (T) | R (B) | R (Own Only) | — | — | — |
| **Meal Ordering & QR Coupons** | — | R (Agg Counts) | **Scan/Redeem** (B) | — | R (T) | R (B) | **CR** (Own) | — | — | — |
| **Vendor Invoices & GST Reconciliation** | R (Platform Fee) | **CRU** (T) | — | **CRUDA** (T) | **RA / Dispute** (T) | R (B Summary) | — | — | — | — |
| **Internal HRMS Profiles & Attendance** | — (Blocked PII) | — | — | — | — | — | — | **CRUDA** (Internal) | — | O (Self Attendance/WFH) |
| **Internal Payroll & Compensation** | **— (Hard Deny)** | — | — | — | — | — | — | **RA (Payroll Role Only)** | **—** | **—** |
| **Internal & Client ITSM Tickets** | R (Meta) | R (Vendor Cases) | **CU** (Assigned) | — | **CR** (Client Cases T) | **CR** (Client Cases B) | **CR** (Own Food Complaints) | **CRU** (HR Queue Only) | **CRU** (IT/Ops Queue) | **CRU** (Eng Bugs) |
| **Projects, Tasks & Timesheets** | R | — | — | — | — | — | — | **CRU** (Internal) | **CRU** (Internal) | **CRU** (Internal) |
| **IT Assets (ITAM)** | R | — | — | — | — | — | — | R (Join/Exit Checklist) | **CRUD** (Internal) | R (Own Devices) |
| **DevOps Repos, CI/CD & Prod Releases** | **A** (Policy) | — | — | — | — | — | — | — | R (Incident Link) | **CRU + CAB A** (Maintainer) |
| **Immutable Security & Audit Logs** | **R** (Tenant-Scoped / System) | R (Vendor Events) | — | R (Billing Events) | R (Client Events) | — | — | R (HR Access Audits) | — | R (Deploy Audits) |

---

## 4. ABAC (Attribute-Based Access Control) Policy Rules

Beyond static Role names, INhouseFM evaluates runtime ABAC predicates before executing service methods:
1. **Geographical / Hierarchy Scope Binding:** `record.building_id IN session.assigned_building_ids` (for Building Admins & Kitchen Supervisors) and `record.kitchen_id IN session.assigned_kitchen_ids`.
2. **Data Sensitivity Classification (`PUBLIC`, `INTERNAL`, `CONFIDENTIAL_FINANCE`, `RESTRICTED_HR_PII`, `SECRET_CREDENTIAL`):** Even Super Admin sessions require break-glass temporary elevation with mandatory justification ticket ID + dual approval to view `RESTRICTED` records, and `SECRET_CREDENTIAL` (KMS-wrapped tokens) is **never readable in plaintext by any human UI**.
3. **Working Relationship Check (B2B Contract Gate):** A Vendor user querying Client menus or meal counts MUST pass an active `erp_vendor.client_vendor_contracts` check (`status = 'active' AND effective_from <= CURRENT_DATE <= effective_to`).
4. **Separation of Duties (SoD):** The user who submits a **Purchase Order**, **Expense Claim**, **Menu Revision**, or **Production Change Request** can **never approve their own submission** (`requester_id != approver_id`).
5. **Time/Status State Locks:** Closed accounting months (`billing_period.status = 'LOCKED'`) deny `UPDATE`/`DELETE` to all roles except generating formal `credit_note` / `debit_note` adjustment records.
