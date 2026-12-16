# 19 — Enterprise Risk Register & Open Business Questions

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\19-risk-register.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Rule:** Document architectural risks honestly and flag unanswered business rules explicitly rather than fabricating assumptions.

---

## 1. Enterprise Technical, Security & Programme Risk Register

| Risk ID | Category | Risk Description | Prob / Impact | Mitigation Strategy | Owner |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **RSK-01** | **Security / Isolation** | Cross-tenant data leak via forgotten `WHERE tenant_id` filter or PgBouncer session variable bleed (`SET` vs `SET LOCAL`) | Med / **Critical** | Enforce mandatory `withTenantTx()` transaction helper calling `set_config(..., true)`, `FORCE ROW LEVEL SECURITY` on every tenant table, `inhousefm_app` `NOBYPASSRLS` role, and CI RLS Penetration Test Suite (`docs/10`, `docs/16`). | Security / DB Arch |
| **RSK-02** | **Cookhouse Transition** | Regressing active Cookhouse operational workflows (3-Way Ingredient Mapping, SQL Menu Reports, 3 PM Attendance Email, `CatterCom`) during `COOKHOUSEADMIN-MAIN` evolution | High / High | Strangler-Fig migration (`docs/08`): migrate domain-by-domain into PostgreSQL with verification scripts comparing financial/menu outputs before retiring Firestore readers. Never modify `CatterCom` prematurely. | Lead Architect |
| **RSK-03** | **Security / Baseline** | Existing browser-side `lib/auth-guard.ts` & permissive Firestore `if isAuthed()` rules remain reachable on legacy routes during transition | High / **Critical** | Gate all new INhouseFM routes strictly behind Phase 2 Server IAM + tighten Firebase Security Rules in Phase 3/4 so client SDK cannot query cross-company docs directly. | AppSec |
| **RSK-04** | **Data / Financial** | Dual-name (`Old SQL` vs `Rate List` vs `Master`) reporting causes mismatched GST invoices or inventory valuation drift | Med / High | Keep canonical `ingredients.id` as the immutable primary key in all BOM/Stock/Billing ledgers (`VND-04`/`VND-05`); treat legacy/rate-list names strictly as presentation/import aliases in `ingredient_external_mappings`. | ERP Arch |
| **RSK-05** | **Privacy / HRSD** | Platform IT/Ops Super Admins or support engineers access internal salaries, medical records, or corporate employee PII | Med / **Critical** | Isolate `hrms_restricted` schema with column KMS encryption + strict ABAC guards + mandatory audited Break-Glass flow with ticket justification. | Security / HR |
| **RSK-06** | **Concurrency** | Peak lunch window (`12:00–13:30`) QR coupon verification or inventory stock decrement suffers double-spend or deadlocks | Med / High | Short single-row PostgreSQL `SELECT ... FOR UPDATE` inside ledger transaction + mandatory `Idempotency-Key` + Redis pre-filter rate limiting. | Backend Lead |
| **RSK-07** | **Compliance** | Misconfigured GST slabs (`5%` without ITC vs `18%` with ITC under `SAC 996333`) or missed FSSAI license expiry causes regulatory exposure | Med / High | Store effective-dated contract tax rules (`tax_mode`, `hsn/sac`) requiring Finance approval + automated T-30/T-15/T-7 FSSAI expiry escalation tickets (`VND-12`/`VND-13`). | Finance / QA |
| **RSK-08** | **Scope Creep** | Building 52 enterprise modules simultaneously stalls delivery into never-ending partial screens | High / High | Enforce strict Stage 1–8 Gates & Phase 1–13 sequencing (`docs/18`): ship Core Foundation first, then Vendor/Client Catering ERP, then Internal Workplace. | CTO / PM |

---

## 2. Unanswered Business Questions (Require Stakeholder Clarification Before Stage 3–4 Coding)

Per the directive ("Identify unanswered questions rather than inventing business rules"):

1. **Strangler-Fig Boundary & `COOKHOUSEADMIN-MAIN` Continuity:**
   - Which specific routes inside `C:\COOKHOUSEADMIN-MAIN` are **mission-critical in daily live operations today** (`ingredients`, `recipes`, `company-menus`, `attendance`, `compliances`) and must keep reading/writing Firestore uninterrupted while we build Phase 1–2 PostgreSQL core alongside them?
2. **Primary Backend Packaging Preference (`ADR-002`):**
   - Should the INhouseFM Phase 1 backend live inside `C:\COOKHOUSEADMIN-MAIN` cleanly separated under `src/server/*` (Next.js App Router + Route Handlers + separate `worker.ts` container), OR as a companion Fastify/NestJS TypeScript API service inside a workspace monorepo (`apps/web` + `apps/api` + `apps/worker`)?
3. **Cloud Provider & Budget Approval:**
   - Do you prefer AWS Mumbai (`ap-south-1`), GCP Mumbai (`asia-south1`), or Azure Central India (Pune), and is the **Tier 1 Pilot budget (~$220–$380/mo)** acceptable to start?
4. **Vendor vs. Operator Payroll Ownership (`VND-02` vs `HRM-04`):**
   - Will catering vendor kitchen crews only have attendance/medicals tracked in `VND-02` (for FSSAI/billing), or must INhouseFM also run full salary payroll calculations/exports for vendor employees?
5. **Corporate Employee Authentication Method (`CLI-02` / `CLI-08`):**
   - For client corporate employees (and future `CatterCom` app sync), which auth priority order applies: Corporate Email + OTP, Phone OTP, Microsoft Entra/Google SAML SSO, or Employee ID + PIN?
6. **Payment Gateway & Wallet Settlement Rules (`CLI-06`):**
   - Which Indian payment gateway (Razorpay, Cashfree, Paytm, or corporate UPI intent) is contracted for employee co-pay/full-charge wallet top-ups, and are client settlements netted directly against vendor monthly invoices?
7. **MG Billing & Penalty Formulas (`VND-03` / `VND-13`):**
   - Across mixed contracts (e.g., `Minimum Guarantee = 400`, `Actual Scanned = 340` vs `450`), is billing always `max(MG, Actual)` at flat slab, or tiered over-MG discounted slabs with penalty credit deductions?
8. **Git & CI/CD Providers Used Internally (`DEV-01`..`DEV-03`):**
   - Which exact developer tools are active today for INhouseFM engineering (GitHub.com, GitLab, Bitbucket, GitHub Actions, Jenkins, Vercel)?
