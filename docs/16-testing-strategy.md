# 16 — Automated Testing, Security Verification & Quality Strategy

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\16-testing-strategy.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Baseline Gap:** `C:\COOKHOUSEADMIN-MAIN` currently lacks automated unit, integration, RLS, and E2E test suites (`tsconfig`/TS scripts only). INhouseFM enforces zero-tolerance automated quality gates from Phase 1.

---

## 1. Enterprise Test Pyramid

| Layer | Tooling | Execution Trigger | Mandatory Coverage Bar |
| :--- | :--- | :--- | :--- |
| **1. Static Analysis & Type Safety** | TypeScript `strict: true`, ESLint module-boundary rules, `Semgrep` SAST, `Gitleaks` | Every commit & PR | `0` TS errors, `0` boundary violations, `0` leaked secrets |
| **2. Domain Unit Tests** | `Vitest` (fast TS native) | Every PR (`< 30s`) | `>= 90%` coverage on financial costing, GST calculation, MG slabs, FEFO sorting, UOM conversion, subsidy math, SLA business-hours clock |
| **3. API & Workflow Integration** | `Vitest` + `Supertest` against Ephemeral Docker PostgreSQL 16 + Redis | Every PR (`< 3 min`) | Every endpoint tested for `200/201`, `400` Zod rejection, `401` unauthenticated, `403` wrong role/scope, idempotency replay, and workflow DAG execution |
| **4. Multi-Tenant & PostgreSQL RLS Penetration Suite** *(CRITICAL)* | Dedicated Jest/Vitest Harness via **PgBouncer Transaction Pool** | Every PR touching DB/API | Proves cross-tenant isolation under concurrency: Tenant A cannot read/write/update Tenant B rows via API, forged headers, OR raw `inhousefm_app` SQL, and PgBouncer connections never bleed `SET LOCAL` state |
| **5. End-to-End (E2E) User Journeys** | `Playwright` (Chromium headless) | Staging deploy & Nightly | Full UI-to-DB journeys: Vendor Menu Submit -> Client Approve -> Employee QR Redeem; WFH Submit -> Manager Approve; Prod CAB Change Approve |
| **6. Performance, Burst & Chaos Tests** | `k6` Load Generator | Pre-Release / Stage 7 | Simulates peak 12:30 PM lunch burst (`500+ RPS` QR coupon generation/scans, `50` concurrent async reports, connection pool saturation recovery) |

---

## 2. Mandatory Automated Security & Migration Checks

1. **Migration Up/Down & Expand-Contract Safety Check:** CI boots a seeded PostgreSQL snapshot of N-1 release, applies new migrations, runs N-1 smoke queries alongside N queries to verify zero downtime compatibility.
2. **Broken Object & Function Level Auth Matrix (`OWASP API1/API5`):** Parameterized test matrix automatically runs every protected endpoint across all 12 roles + cross-tenant tokens confirming exact `403` / `404` enforcement.
3. **Workflow Safety Tests:** Verify cyclic workflow definitions reject cleanly, depth `> 5` aborts gracefully, and outbound webhooks block SSRF loopback/metadata IPs (`127.0.0.1`, `169.254.169.254`).
4. **Backup Restore Verification:** Automated monthly staging job restores latest encrypted PostgreSQL snapshot from S3 and executes checksum/row-count integrity tests (`Stage 7` requirement).
