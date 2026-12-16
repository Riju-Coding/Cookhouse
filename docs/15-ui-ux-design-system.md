# 15 — INhouseFM UI/UX & Enterprise Design System

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\15-ui-ux-design-system.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Technical Continuity:** Builds cleanly atop `C:\COOKHOUSEADMIN-MAIN`'s existing Tailwind CSS v4 + Radix UI + `lucide-react` + `cmdk` + `recharts` stack while replacing 2,500+ line monolithic pages with a composable workspace architecture.

---

## 1. Original Visual Identity & Design Principles

Inspired by the operational rigor of ServiceNow Workspaces, speed of Linear, and clarity of Jira/Workday—with **100% original INhouseFM design tokens & layouts**:
- **Color Palette & Surface Hierarchy:** High-contrast Slate/Neutral canvas (`#F8FAFC` light / `#0B1120` optional dark command view), Deep Indigo/Cobalt primary action accent, Semantic Status Pills (Emerald = Approved/Safe, Amber = Near-Expiry/SLA Warning, Rose = Breached/Critical/Expired), strict WCAG 2.1 AA contrast (`>= 4.5:1` text).
- **Typography:** Clean geometric sans (`Geist` / `Inter` already in dependencies) + `tabular-nums` monospace numeric alignment on every currency ₹, GST slab, PPQ gram weight, SLA timer, and stock quantity column.
- **No Overloaded Mega-Menus:** Never dump 55 flat admin links into one sidebar for every user. Navigation dynamically renders strictly from `(active_workspace + verified_permissions)`.

---

## 2. Eight Stakeholder-Dedicated Workspaces

Every user lands directly in a tailored workspace matching their active organization & role context (with an audited Context Switcher if they hold multi-org memberships):

| # | Workspace | Primary Audience | Home Widgets & Modules Exposed | Hidden / Excluded Noise |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **Platform Control Tower** | Platform Super Admins | Tenant provisioning queue, active contracts health, system queues/DLQ monitor, global audit stream, feature flags | Hides confidential HR PII/salaries & customer employee meal details |
| **2** | **Vendor Catering Command** | Vendor Owners, Chefs, Kitchen Mgrs | Daily MG vs Production KOT, FEFO critical-expiry warnings, 3-Way Ingredient Reconciliation Hub, Menu Grids, Recipes, FSSAI compliance status | Hides internal INhouseFM HRMS/DevOps & other vendors |
| **3** | **Vendor Store & Finance** | Procurement, Storekeepers, Accounts | PO approvals, GRN dock queue, 3-way invoice match exceptions, GST (`SAC 996333`) billing drafts, client recon disputes | Hides internal HR/ITSM |
| **4** | **Corporate Client Admin** | Client Org/Site/Building Admins | Building cafeteria readiness, pending Menu Revision Approvals, MG vs Actual consumption, vendor SLA & FSSAI compliance scorecards, billing approvals | Blind to vendor's private raw-material supplier costs |
| **5** | **Client Employee Portal** | Corporate Employees (Web + Mobile Ref) | Building today's menu (Veg/Allergen filters), pre-order calendar, active dynamic QR meal coupon, guest request, subsidy wallet, meal complaint button | Zero admin tables or billing screens |
| **6** | **Internal HR & People Desk** | INhouseFM HR & Payroll | Org directory/chart, Leave/WFH approval inbox, attendance dashboard, onboarding/offboarding checklists, isolated compensation vault, recruitment ATS | Separated strictly via `HRSD`-style scope |
| **7** | **ITSM, Ops & Delivery Hub** | Internal Support, PMs, Staff | Employee Center (`IT/HR/Ops/Fin` intake), SLA queue with pause/breach badges, Problem RCA, Kanban/Gantt Projects, Timesheets, IT Asset Registry | Isolates vendor food production ERP unless linked to client escalation |
| **8** | **Engineering & Release Hub** | Developers, DevOps, CAB | GitHub/GitLab PR/commit streams, CI build & CVE health, Environment map (`dev/stg/prod`), CAB Change Approval queue, Incident-to-Deploy timeline | Zero salary/HR PII or client employee tables |

---

## 3. Core Reusable UI Patterns (Mandatory Standards)

1. **Global Command Palette (`Cmd/Ctrl + K` using `cmdk`):** Instant permission-filtered jump across ticket numbers (`INC-1042`), recipes, client buildings, employees, KB articles, and quick actions (`Create Incident`, `Switch Org`).
2. **Enterprise Data Grid Component (`<EnterpriseDataTable />`):** Server-side pagination/sorting, multi-facet filters, column visibility persistence, **Saved Views** (`My Open P1s`, `Unmapped Store Items`), inline batch selection with safe confirmation dialogs, CSV/Async Excel export trigger.
3. **Unified Approval & Activity Timeline Rail:** Right-hand drawer/panel displaying multi-step approval status, Separation-of-Duties lock badges, SLA countdown clock, and clean split between **Public Comments** vs. **Internal Work Notes** (`ITS-01` & `CLI-03`).
4. **Accessibility & Responsive Layouts:** Full keyboard tab navigation, `aria-live` toast alerts, responsive breakpoint rules ensuring kitchen supervisors on tablets and mobile admins can log GRN/temps smoothly without horizontal overflow.
