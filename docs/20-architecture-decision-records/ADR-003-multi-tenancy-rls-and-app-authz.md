# ADR-003: Multi-Tenancy Strategy — Server AuthZ + PostgreSQL `FORCE ROW LEVEL SECURITY` (`SET LOCAL`)

**Status:** Proposed (Awaiting Gate 1 / Gate 2 Approval)  
**Date:** 2026-12-03

## Context
INhouseFM hosts Vendors, Corporate Clients, and Internal Operator workspaces on shared infrastructure, including tri-party B2B relationships (`Vendor Kitchen <-> Contract <-> Client Building`). Relying solely on ORM `WHERE` filters risks catastrophic OWASP API1 BOLA leakage; DB-per-tenant breaks cross-tenant B2B workflows and ops at 300+ orgs.

## Decision
Implement **Two-Layer Defense-in-Depth**:
1. **Server Policy Layer:** Resolve active `tenant_id` solely from verified server sessions + `core_iam.org_memberships`, rejecting untrusted client headers/params, and enforcing RBAC + ABAC (assigned buildings/kitchens, active contract checks, DTO output allowlisting).
2. **Database Engine Layer (PostgreSQL RLS):**
   - Enable `ENABLE ROW LEVEL SECURITY` AND `FORCE ROW LEVEL SECURITY` on all tenant-owned tables.
   - Connect runtime app/workers via constrained role `inhousefm_app` (`NOSUPERUSER NOBYPASSRLS`).
   - Wrap every DB operation inside `withTenantTx()` executing `BEGIN; SELECT set_config('app.current_tenant_id', $1, true); ... COMMIT;` so state automatically wipes on transaction end (safe with **PgBouncer transaction pooling**).
   - Fail-closed `NULLIF(current_setting('app.current_tenant_id', true), '')::uuid` returns `0` rows if unset.

## Consequences
- Guarantees database-level isolation even if an application endpoint forgets a `WHERE tenant_id = ...` predicate.
- Prohibits raw untransacted queries in application code and mandates an automated CI **RLS Cross-Tenant Penetration Suite**.
