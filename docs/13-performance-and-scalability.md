# 13 — Performance, Scalability, Queues & Reliability Architecture

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\13-performance-and-scalability.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Design Horizon:** Scale cleanly from current baseline to **300+ enterprise organizations, 2,500+ kitchens/buildings, and 250,000+ users** with burst meal-window concurrency (11:30–14:30 IST).

---

## 1. Application Tier Scalability

- **Stateless Web & API Nodes:** Zero in-memory user sessions or local filesystem uploads on app containers (`COOKHOUSEADMIN-MAIN` files/uploads move to S3). Horizontal scaling via container auto-scaling triggered by CPU (>65%) and event-loop latency.
- **Load Balancing & Health Probes:** Layer-7 ALB/Nginx terminating TLS 1.3; dedicated `/health/live` (process alive) and `/health/ready` (PostgreSQL + Redis reachable) checks.
- **Timeouts & Graceful Shutdown:** Request timeout `15s` on standard APIs (`30s` max on AI/import trigger submission); `SIGTERM` drains active requests cleanly for up to `20s` before closing PostgreSQL/Redis pools.

---

## 2. Database Scalability Architecture (PostgreSQL 16 + PgBouncer)

- **Connection Pooling (`PgBouncer`):** Transaction pooling mode multiplexes hundreds of concurrent stateless Node workers onto an optimal PostgreSQL core pool (`max_client_conn = 1000 -> default_pool_size = 50–100`), strictly honoring `SET LOCAL` transaction boundaries (`docs/10`).
- **Indexing & Query Hygiene:** Composite tenant-first B-tree indexes `(tenant_id, status, created_at DESC)`, partial indexes for active FEFO batches & open tickets, `pg_stat_statements` slow-query tracking (`> 100ms` alerts).
- **Read Replica Strategy (Scale Tier 2):** Route heavy BI dashboards, `ANL-01` exports, and historical reporting queries (`READ ONLY`) to an asynchronous Streaming Read Replica while keeping all operational writes, QR redemptions, stock moves, and auth on the Primary writer.
- **Partitioning Strategy:** Monthly range partitioning on `audit_logs`, `meal_orders`, `stock_ledger_moves`, and `notifications` once volume grows, allowing instant old-partition cold archival to S3 Parquet.

---

## 3. Caching Strategy & Strict Safety Boundaries (Redis)

| Workload | Cache Allowed? | TTL & Invalidation Policy | Safety Rule |
| :--- | :---: | :--- | :--- |
| Session Refresh Families & Rate Counters | **Yes (Authoritative Transient)** | TTL aligned to token expiry; atomic Lua/INCR scripts | Revocation deletes key immediately across nodes |
| Tenant Feature Flags, Published Day Menus, Locations | **Yes** | `5–15 min` TTL + explicit write-through invalidation on Menu Publish/Edit | Key MUST start with `tenant:{org_id}:` |
| Dashboard Summaries & KPI Cards | **Yes** | `1–5 min` TTL | Display "Updated Xm ago" timestamp |
| **Financial Balances, Stock Quantities, Permissions, Wallet, Tax Rates** | **NEVER Authoritative** | Always read inside PostgreSQL ACID transaction | **Zero stale-cache tolerance on financial/inventory/authz decisions** |

---

## 4. Reliable Background Job Processing (BullMQ + PostgreSQL Outbox)

Heavy workflows **never** block HTTP request threads:
- **Workloads Offloaded:** Bulk Employee CSV imports, Excel Company Menu AI Parsing (`parse-company-menu-excel` evolved), Combined Menu MRP explosion, GST Invoice PDF generation, Monthly Reconciliation Excel Packs (`meal-plan-structure` trained reports), Transactional Emails, Webhook retries, SLA breach scanners.
- **Reliability Patterns:**
  1. **Transactional Outbox:** API commits DB state + `outbox_events` row atomically; relayer enqueues to BullMQ, preventing "DB saved but job lost" bugs.
  2. **Idempotency & Deduplication:** Every job carries `jobId = <domain>:<entity_id>:<version>`; duplicate submissions coalesce safely.
  3. **Queue Isolation & Concurrency Caps:** Separate priority queues (`critical-notifications`, `menu-ai`, `bulk-imports`, `heavy-reports`) so a 50,000-row Excel report never delays password-reset OTP emails or SLA alerts.
  4. **Retries & Dead-Letter Queue (DLQ):** Exponential backoff (`30s -> 2m -> 10m -> 30m`, max `5` attempts) before moving failed jobs to DLQ with Admin Inspector UI & alert notification.

---

## 5. Asynchronous Large-Scale Reporting Pipeline
1. User requests report (`GET/POST /api/v1/reports/export` with filters).
2. Server checks RBAC+ABAC, inserts `analytics.report_jobs (status='QUEUED')`, returns `202 Accepted` + `jobId`.
3. Worker executes query on **Read Replica** (inside `withTenantTx` RLS!), streams Excel/PDF directly to **Private S3 Bucket** with SSE-KMS encryption, marks `READY` with SHA-256 checksum and `expires_at = now() + 7 days`.
4. User receives in-app notification & downloads via **60-second authorized presigned URL**.

---

## 6. Measurable Availability Targets & Infrastructure Cost Tiers (Estimated, Assumed Traffic)

*Note: Targets below are engineering design goals, not SLA guarantees until Stage 7 load testing verifies production hardware.*

| Growth Tier | Active Users / Orgs | Availability Target | RPO / RTO | Recommended Topology (`ap-south-1` India) | Est. Monthly Infra Cost (USD) |
| :--- | :--- | :---: | :---: | :--- | :---: |
| **Tier 1 — Launch / Pilot** | Up to 15k users, 30 orgs | **99.5%** | `RPO <= 1h`, `RTO <= 4h` | 2× App containers, 1× Worker, Managed Postgres Single-AZ + Automated PITR, Single Redis, S3 | **\$220 – \$380 / mo** |
| **Tier 2 — Growth B2B** | 15k–100k users, 150 orgs | **99.9%** | `RPO <= 15m`, `RTO <= 1h` | 3–6× Auto-scaled App + 2–4× Workers, Postgres **Multi-AZ + 1 Read Replica**, HA Redis, WAF/CDN | **\$850 – \$1,500 / mo** |
| **Tier 3 — Enterprise Scale** | 100k–300k+ users, 300+ orgs | **99.95%** | `RPO <= 5m`, `RTO <= 30m` | Multi-AZ ECS/Container cluster, Dedicated Report Replicas, PgBouncer Fleet, Clustered Redis, SIEM | **\$2,500 – \$4,800+ / mo** |
