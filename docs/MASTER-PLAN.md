# INhouseFM master plan

A living plan. Update the status column whenever a step moves, and add each new decision to the decision log with its date. Each step gets an ENG ticket and moves Dev → Testing → Live.

Last updated: 2026-12-23

## 1. Where we are going

INhouseFM becomes **the operating system for corporate catering and facility services in India**: one platform where the operator (us), catering vendors and their corporate clients each work in their own environment, on shared data, with every module configurable.

The goal is a product worth a crore rupees a year. It reaches that through three things a spreadsheet and a generic ERP cannot give:
1. **The three-sided network.** The vendor, the client and the operator see the same records (menus, stock, dispatch, compliance, invoices), each with the right slice. Every new client a vendor brings is a new paying seat.
2. **Configuration instead of custom code.** A new vendor's own checklist, audit, request or log is a Module Studio app built in an afternoon, not a development project.
3. **Depth in catering operations.** Stock ledgers, 3-way ingredient matching, recipe costing, FEFO, GST and FSSAI are built in, and generic tools do not have them.

## 2. Principles

- **UI is slick, calm and the same everywhere.** Follow `.claude/skills/ui-designer`. One page recipe, one tone system, and loading, empty, error and no-permission states on every screen.
- **The backend is light and boring.** Postgres does the hard work (RLS, constraints, JSONB with indexes). Services are small and pure where possible, and every rule is tested. Thinking is careful; the code stays simple.
- **Hybrid platform** (decided 2026-12-23). Heavy, high-volume modules stay hand-built: stock, dispatch, menus, mail, billing. Everything lighter is built on the Module Studio engine. Hand-built modules still plug into the engine's shared services: access, audit, forms, mail, approvals.
- **Each tenant sees only its own data.** Isolation is enforced by Postgres RLS, not only by the UI.
- **Indian defaults are fixed.** IN, INR, Asia/Kolkata and GST. Daily Dispatch workflow and UX are frozen unless the owner asks.

## 3. Status board

Status: `done` · `in progress` · `next` · `planned` · `waiting on owner`

| # | Step | Ticket | Status |
|---|---|---|---|
| 0.1 | UI designer skill (project) + frontend-design skill (anthropics/skills, Apache-2.0) | ENG-0026 | done |
| 0.2 | Master plan (this file) | ENG-0026 | done |
| 0.3 | Shared browser API helper (`lib/platform-fetch.ts`): one fetch with session + CSRF for every new page | ENG-0027 | in progress |
| 0.4 | Backend module skill: route → service → migration → test recipe | — | planned |
| 1.1 | Sample accounts on Testing: platform admin, Cookhouse vendor manager, Demo Client admin; Demo Client linked to Cookhouse | ENG-0026 | in progress |
| 1.2 | Separate home per environment: platform, vendor, client. Each has its own landing page, menu and environment badge | ENG-0026 | next |
| 2.1 | People 360: one page per person with profile, organisation, roles, effective permissions, access scope, mail settings and activity | ENG-0027 | in progress |
| 2.2 | People 360 pay section, shown only to HR roles of that organisation and to super admin | ENG-0027 | next |
| 2.3 | People directory scoped by environment: platform sees everyone; a vendor sees its employees; a client sees its employees | ENG-0027 | in progress |
| 3.1 | Mail Center + page mail module to Live: migrations 0032/0033 on live, CRON_SECRET, mail server on Testing | ENG-0024/25 | waiting on owner |
| 3.2 | Release ticket stays at GOING_LIVE after GitHub sync | — | waiting on owner |
| 4.1 | Module Studio v1: tables and fields, auto forms and lists, role access per table, audit | — | planned |
| 4.2 | Module Studio v2: approvals and flows (on `automation.flows`), business rules, mail via the page mail module | — | planned |
| 4.3 | Module Studio v3: reports and dashboards per table, import/export, app packages copied between tenants | — | planned |
| 5.1 | Move the remaining Firestore pages onto Postgres, then retire the legacy IAM bridge | — | planned |
| 5.2 | Type errors to zero (baseline 102), drop `ignoreBuildErrors`, Playwright smoke per environment | — | planned |
| 5.3 | Security hardening: password and key rotation (ENG-0018), RLS tests per table, MFA for admins | ENG-0018 | planned |
| 6.1 | Product: vendor self-onboarding wizard, plans and billing on `plan_tier`, usage metering | — | planned |
| 6.2 | Product: white-label (logo, colours, domain per vendor), mobile PWA for site staff | — | planned |

## 4. The three environments

| | Platform (operator) | Vendor (corporate catering) | Company (client) |
|---|---|---|---|
| orgType | `PLATFORM_OPERATOR` | `VENDOR` | `CLIENT` |
| Today | INhouseFM | Cookhouse (55 members) | 35 clients, 4 with logins |
| Home | `/admin/inhouse-core` | `/admin/inhouse-vendor-erp` | `/admin/inhouse-client-portal` |
| Sees people | everyone | its own employees | its own employees |
| Sample login (Testing) | `sample.platform@inhousefm.test` | `sample.vendor@inhousefm.test` | `sample.client@inhousefm.test` |

The sample passwords are in `%USERPROFILE%\inhousefm-sample-accounts.txt` on the IT machine. They are never in git.

## 5. Module Studio design (hybrid engine)

ServiceNow's core idea is that everything is a table described by metadata. Forms, lists, access rules, business rules and flows are records about those tables. We copy the idea, not the size.

**Metadata (new schema `studio`)**
- `studio.apps`: a named group of tables (for example, "Kitchen hygiene audit"), owned by a tenant or shared as a template.
- `studio.tables`: name, label, icon, owning app, numbering prefix (for example, `AUD-0001`).
- `studio.fields`: type (text, number, money, date, choice, reference to another table or to a person or location, file, checkbox), required, default, help text, order.
- `studio.layouts`: form sections and list columns for each table, with one default per environment.
- `studio.access`: which roles can read, create, update or delete, row filters (own records, my location, my organisation), and field-level hide/read-only.

**Data**
- `studio.records`: one row per record, with tenant_id, table_id, number, `data jsonb`, created/updated by and at, and status. RLS by tenant. A GIN index on `data`, plus expression indexes created on demand for fields marked "searchable".
- `studio.record_history`: field-level change log (who, when, old, new), like the stock change audit.

**Runtime**
- One generic API (`/api/v1/studio/{table}`): list with filters, get, create, update, delete. It is validated by a Zod schema built from `studio.fields`.
- One generic UI: the list page and form page are generated from the layout using the workspace kit, so every Studio app looks like a hand-built page.
- Hooks into existing services: approvals and flows (`automation.flows`), the page mail button, audit logs and work items.

**Why not full metadata for everything:** stock, dispatch and menus need joins, ledgers and speed that a JSONB table cannot give cheaply, and they already work. They expose their records to Studio as read-only reference tables instead.

## 6. Decision log

| Date | Decision |
|---|---|
| 2026-12-23 | Hybrid platform: core modules hand-built, Module Studio for configurable apps. |
| 2026-12-23 | Sample accounts on the Testing DB only, with a new "Demo Client" linked to Cookhouse. |
| 2026-12-23 | Pay in People 360 is visible only to HR roles of the same organisation and to super admin. |
| 2026-12-23 | Environment checks = a separate home, menu and badge per environment. Automated isolation tests and "view as" are not in scope for now. |
| 2026-12-22 | Mail: automations need approval before auto-send; admins and managers can send. |
| 2026-12-16 | Build on the existing enterprise shell and nav registry; keep the classic UI fallback. |

## 7. Open questions for the owner

1. Pricing model to aim for: per vendor per month, per client site, or per meal served?
2. Should vendors be able to build Module Studio apps themselves, or only the operator (with vendors using them)?
3. White-label: do vendors present INhouseFM to their clients under their own brand?
