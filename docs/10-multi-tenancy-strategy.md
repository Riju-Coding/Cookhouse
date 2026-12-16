# 10 — Multi-Tenancy Strategy, PostgreSQL RLS & Threat Model

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\10-multi-tenancy-strategy.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Core Mandate:** Never trust a `tenant_id` supplied by the browser/mobile client. Resolve identity and authorized organization scope strictly on the server, and enforce defense-in-depth inside PostgreSQL using `FORCE ROW LEVEL SECURITY`.

---

## 1. Multi-Tenancy Model Comparison

| Strategy | Description | Isolation Strength | Operational & Cost Profile | Verdict for INhouseFM |
| :--- | :--- | :--- | :--- | :--- |
| **DB-Per-Tenant** | Separate PostgreSQL database instance/DB per client or vendor | Physical separation | Unmanageable migration fan-out across 300+ orgs; breaks shared B2B queries (`Vendor <-> Contract <-> Client`) | **Rejected** as default (Reserved only as optional paid Dedicated Cloud tier for Fortune-500 clients) |
| **Schema-Per-Tenant** | Shared DB, separate SQL schema per tenant (`tenant_a.orders`) | Moderate logical separation | Slows connection pooling (`pg_catalog` bloat), breaks B2B cross-tenant joins cleanly | **Rejected** |
| **Shared Tables + App AuthZ Only** | Shared tables with `WHERE tenant_id = ?` in application ORM queries | Fragile (single forgotten `WHERE` leaks cross-tenant data) | Lowest infra cost; highest human-bug risk (OWASP API1 BOLA) | **Insufficient Alone** |
| **Shared Tables + App AuthZ + PostgreSQL RLS (`Selected`)** | Shared relational schema partitioned by `tenant_id` + B2B `counterparty_org_id` + Server Policy + DB Engine `FORCE ROW LEVEL SECURITY` (`SET LOCAL`) | **Defense-in-Depth:** Both API layer AND PostgreSQL engine block cross-tenant reads/writes | Single schema migration stream; clean B2B contract visibility via explicit contract-policy predicates; low infra overhead | **SELECTED (`ADR-003`)** |

---

## 2. Tri-Party B2B Tenant Isolation Architecture

INhouseFM must model **three distinct isolation patterns**:
1. **Strict Single-Tenant Data** (e.g., Vendor internal recipes, raw PO prices, supplier ledgers; Client employee directory, subsidy rules, payroll exports; Internal HR & DevOps):
   - Accessible **only** when `session.active_org_id == row.tenant_id`.
2. **Contracted Shared B2B Data** (e.g., Published Client Menus, Daily Headcount/MG Summaries, Vendor-Client Reconciliation Invoices, Menu Revision Work Items):
   - Accessible to `vendor_org_id` OR `client_org_id` **if and only if** an active `core_tenancy.vendor_client_contracts` relationship exists and building/location ABAC scope matches—and sensitive internal fields (like Vendor raw-material ingredient cost) are column-projected out for Client roles!
3. **Platform Operator Telemetry (`PLATFORM_OPERATOR`):**
   - Can administer tenant provisioning and aggregate billing, but is **blocked by RLS/ABAC** from reading `hrms_restricted` salaries or unconsented customer HR records unless a time-boxed audited Support Break-Glass grant exists.

```mermaid
flowchart LR
    REQ["Incoming Request (Cookie / Bearer JWT)"] --> MW["1. Auth & Signature Verify (Server)"]
    MW --> CTX["2. Lookup org_memberships in DB/Redis<br/>(Reject untrusted header tenant spoofing)"]
    CTX --> ABAC["3. Policy Guard: RBAC + Building Scope + Contract Check"]
    ABAC --> TX["4. BEGIN TRANSACTION<br/>SET LOCAL app.current_tenant_id = '<uuid>'<br/>SET LOCAL app.current_user_id = '<uuid>'"]
    TX --> PG["5. PostgreSQL Engine Evaluates FORCE RLS<br/>(Fail-Closed if session variable NULL)"]
    PG --> RES["6. COMMIT (Local vars auto-wiped before PgBouncer reuse)"]
```

---

## 3. PostgreSQL RLS + PgBouncer Transaction Pooling Blueprint

Verified directly against official PostgreSQL Row Security Policies (`postgresql.org/docs/current/ddl-rowsecurity.html`) and PgBouncer transaction-pooling constraints:

### Critical Rules Implemented in Every DB Session Helper
1. **Default-Deny & Fail-Closed Predicate:**
   ```sql
   ALTER TABLE erp_catalog.ingredients ENABLE ROW LEVEL SECURITY;
   ALTER TABLE erp_catalog.ingredients FORCE ROW LEVEL SECURITY;

   CREATE POLICY p_tenant_iso ON erp_catalog.ingredients
     FOR ALL TO inhousefm_app
     USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
     WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
   ```
   If any developer forgets `withTenantTx()`, `current_setting(..., true)` evaluates to `NULL` -> `0` rows returned and `INSERT/UPDATE` rejected cleanly!
2. **`SET LOCAL` Inside Explicit Transaction (`BEGIN ... COMMIT`):**
   PgBouncer transaction pooling multiplexes pooled DB connections across requests. Using plain `SET app.current_tenant_id` leaks tenant state onto the next request! INhouseFM **forbids** raw queries outside `withTenantTx()` and exclusively sets `SELECT set_config('app.current_tenant_id', $1, true);` inside the transaction so state resets atomically on `COMMIT`/`ROLLBACK`.
3. **Non-Owner, Non-Superuser App Role (`inhousefm_app`):**
   Schema migrations run via a separate privileged `inhousefm_migrator` role. Runtime API & worker pools connect exclusively as `inhousefm_app` (`NOSUPERUSER NOBYPASSRLS`), combined with `FORCE ROW LEVEL SECURITY` on all tenant tables.
4. **Indexing Discipline:** Every tenant-scoped table creates composite leading indexes `(tenant_id, ...)` so RLS predicates push cleanly into fast index scans.

---

## 4. Threat Model for Cross-Tenant Data Leakage (STRIDE)

| Threat ID | Vector / Attack Scenario | Target Asset | Severity | Mandatory Countermeasures |
| :--- | :--- | :--- | :---: | :--- |
| **T-01** | **Frontend Tenant Header / Body Spoofing (`BOLA`)**: Attacker sends `tenantId=victim_uuid` or `/api/v1/menus?companyId=victim` | Client menus, invoices, employee lists | **Critical** | Ignore client `tenant_id` inputs; resolve active org from verified server session `org_memberships`; cross-check resource ownership + RLS `FORCE ROW LEVEL SECURITY`. |
| **T-02** | **PgBouncer Connection Pool Contamination**: Request A leaves `SET app.current_tenant_id` active on connection reused by Request B | Any tenant table | **Critical** | Ban session-level `SET`; enforce `withTenantTx()` wrapper calling `set_config(..., true)` inside explicit `BEGIN/COMMIT`; assert reset in automated concurrency tests. |
| **T-03** | **Background Job / Report Export Confusion**: Worker processes Report Job without tenant context or saves file to predictable URL | Salary sheets, client billing PDFs | **High** | Every BullMQ job payload includes `(tenant_id, actor_user_id)` validated against DB; worker runs inside `withTenantTx()`; S3 objects use non-enumerable UUID keys + short 60s presigned download URLs re-checking authorization. |
| **T-04** | **Search & Cache Key Collision**: Redis key `dashboard:kpis` lacks `tenant_id` prefix, or search index leaks snippets across orgs | Analytics KPIs, KB/ticket search results | **High** | Enforce strict key builder `cacheKey(tenantId, domain, id)` + lint rule; PostgreSQL RLS protects `tsvector` search queries natively; tenant-filtered token injected into any external search engine. |
| **T-05** | **Insecure B2B Graph Leakage**: Client Admin accesses vendor's internal supplier PO rates or vendor sees another vendor's prices in the same building | Margin data, supplier rates | **High** | Separate Vendor-private tables (`erp_supply`, `erp_catalog` internal rates) from B2B Shared Contract projections (`client_meal.menu_versions`, `erp_ops_fin.client_invoices`) using DTO mappers + separate RLS policies checking `vendor_client_contracts.status = 'ACTIVE'`. |
| **T-06** | **Broken Employee Offboarding / Stale Refresh Token**: Fired Client Admin or Vendor Manager retains access to menus/QR subsidies | Corporate meals, portals | **High** | Immediate membership status revocation (`OFFBOARDED`) triggers Redis session blacklist + refresh-token family revocation (`< 60s` propagation); QR validation checks live employment status. |
| **T-07** | **Privilege Escalation by Internal IT / Super Admin**: Platform ops/support queries `hrms_restricted` salaries or employee medical certificates | Internal PII / Payroll | **High** | Dedicated restricted schema (`hrms_restricted`) with strict ABAC scope + column-level KMS encryption for PAN/Bank; optional tenant-audited Break-Glass flow. |
