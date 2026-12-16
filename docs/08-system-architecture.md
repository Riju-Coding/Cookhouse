# 08 — System Architecture & Platform Foundation

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\08-system-architecture.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Target Evolution:** Evolving `C:\COOKHOUSEADMIN-MAIN` cleanly into INhouseFM

---

## 1. Architectural Strategy: Modular Monolith + Strangler-Fig Evolution

To serve hundreds of B2B organizations, thousands of physical locations, and hundreds of thousands of users reliably **without over-engineering microservices or breaking live Cookhouse operations**:

1. **Structural Topology — Clean Domain Modular Monolith:**
   - Inside one versioned TypeScript monorepo/application (`src/core/*`, `src/modules/*`, `src/workers/*`, `app/*`), every business domain (`tenancy`, `iam`, `work_engine`, `vendor_erp`, `client_meal`, `hrms`, `itsm`, `projects`, `itam`, `devops`) enforces strict module boundaries:
     - Modules interact **only via typed public Service APIs or Domain Outbox Events**—never by joining directly across private internal tables.
     - Each module owns its database schema namespace (e.g., `erp_inventory.*`, `hrms.*`, `itsm.*`) inside a unified PostgreSQL 16 cluster.
   - **Independent Worker Process:** CPU/time-heavy tasks (Excel parsing, AI menu inference, PDF invoicing, monthly GST/MG exports, webhook delivery, SLA escalation sweeps, email dispatch) execute in dedicated horizontal **BullMQ Worker containers**, keeping web/API latency low (`p95 < 180ms`).
2. **Evolving `C:\COOKHOUSEADMIN-MAIN` (Strangler-Fig Path):**
   - Preserve the Next.js App Router + Tailwind + Radix UI component system (`components/ui/*`, `app/admin/*`) as the **Presentation Tier**.
   - Refactor client-side Firestore calls incrementally behind server-side BFF Route Handlers / API Controllers backed by **PostgreSQL + RLS + Redis**.
   - During Stage 4 cutover, a **Firestore Legacy Adapter** maintains selective backward sync where required for live menus/attendance or `CatterCom` transitions until full PostgreSQL cutover completes.

---

## 2. System Architecture Topology Diagram

```mermaid
flowchart TB
    subgraph Clients["Client Channels (Zero Direct DB Access)"]
        WEB["INhouseFM Web Workspaces (Next.js App Router / Radix UI)"]
        MOB["Future Employee Mobile App (CatterCom Ref / OAuth2 PKCE)"]
        EXT["External Webhooks (GitHub, GitLab, Jenkins, Payment GW, Google/M365)"]
    end

    subgraph Edge["Edge & Security Perimeter"]
        CDN["CDN + WAF + DDoS Protection"]
        GW["API Gateway / Next Middleware (TLS 1.3, Rate Limit, Request ID)"]
    end

    subgraph AppTier["Stateless Application Tier (Horizontally Scaled)"]
        AUTH["IAM & Session Verifier (Argon2id / OIDC / MFA / Cookie+JWT)"]
        POL["Policy Guard (RBAC + ABAC + Tenant Resolver)"]
        subgraph ModMono["Domain Modules (Typed Service Layer)"]
            M_CORE["Core: Orgs, Work Items, Flow Engine, Audit, Docs"]
            M_ERP["Vendor ERP: 3-Way Map, Recipes, PO/GRN/FEFO, FSSAI, GST"]
            M_CLI["Client Ops: Menus, Subsidies, QR Coupons, Guest, Tuckshop"]
            M_INT["Internal: HRMS, ITSM/SLAs, Projects, ITAM, DevOps"]
        end
    end

    subgraph AsyncTier["Background & Scheduled Tier"]
        QUEUE["Redis + BullMQ (Queues + DLQ + Rate Limiter + Short Cache)"]
        WORKERS["Dedicated Worker Nodes (Reports, Excel/AI, Mail, SLA Tick, Sync)"]
    end

    subgraph DataTier["Persistent Storage Tier"]
        PG["PostgreSQL 16 + PgBouncer (FORCE RLS, Multi-Schema ACID + Read Replica)"]
        S3["Private Object Storage (S3 + SSE-KMS + Presigned URLs + AV Scan)"]
        KMS["Cloud KMS / Secrets Manager (Token Envelope Encryption)"]
        BRIDGE["Temporary Strangler Bridge -> Existing Firebase Firestore (Stage 4)"]
    end

    WEB & MOB & EXT --> CDN --> GW
    GW --> AUTH --> POL --> ModMono
    ModMono -->|SET LOCAL org_id| PG
    ModMono --> S3 & KMS
    ModMono -->|Transactional Outbox| QUEUE --> WORKERS
    WORKERS --> PG & S3 & EXT
    ModMono -.->|Controlled Sync Only| BRIDGE
```

---

## 3. Core Platform Shared Services (Unified Foundation)

Every business module consumes the exact same shared infrastructure from `src/core/`:
1. **IAM & Session Verification (`CORE-01`):** Dual support for secure browser sessions (`HttpOnly; Secure; SameSite=Lax` backed by Redis session store) and stateless short-lived RS256/EdDSA JWTs + rotating opaque Refresh Tokens for the Mobile BFF (`CLI-08`).
2. **Tenant & B2B Context Resolver (`CORE-02`):** Validates membership + active B2B contract state server-side and wraps every DB unit of work in `withTenantTx(ctx, async (tx) => ...)`, executing `SET LOCAL` inside PgBouncer transaction boundaries.
3. **RBAC + ABAC Policy Decision Point (`CORE-04`):** Central `authorize(ctx, 'menu:approve', resource)` middleware used identically across API handlers, server actions, workflow steps, and search indices.
4. **Unified Work, Approval & SLA Kernel (`CORE-11`):** Provides shared ticket numbering (`INC-000124`, `MCR-00089`, `CHG-00042`), status transitions, comments vs. internal work notes, SLA pause/resume clocks, and approval routing.
5. **Document & Virus-Scanned Vault (`CORE-07`):** Generates tenant-prefixed presigned PUT URLs (`<org_id>/<module>/<doc_id>`), verifies file magic bytes, triggers asynchronous malware scan (`pending_scan -> clean | quarantined`), and never exposes permanent public S3 URLs for PII/compliance docs.
6. **Transactional Outbox & BullMQ Scheduler (`CORE-09`):** Ensures emails, push notifications, webhooks, and SLA timers never fire if a DB transaction rolls back, and never drop if Redis blips temporarily.
7. **Immutable Audit Stream (`CORE-05`):** Captures `actor_user_id`, `effective_org_id`, `impersonator_id`, `action`, `resource_type/id`, `before_hash`/`after_diff`, `ip`, `user_agent` into append-only monthly partitioned audit tables.

---

## 4. Architecture Alternatives Evaluated (See Full ADRs in `docs/20`)

| Option | Description | Pros | Cons | Decision |
| :--- | :--- | :--- | :--- | :--- |
| **Alt 1 (Selected): TypeScript Modular Monolith + PostgreSQL RLS + BullMQ** | Evolve `C:\COOKHOUSEADMIN-MAIN` (`Next.js`) UI cleanly paired with structured TypeScript domain backend (`Fastify`/`NestJS` modules or strict `src/` domain packages), PostgreSQL 16 RLS, Redis/BullMQ, S3 | Zero language split across frontend/backend; shares `zod` schemas & TypeScript contracts; directly reuses Cookhouse's existing React/Radix/TS team velocity; ACID ERP integrity; simple CI/CD & extraction path | Must strictly enforce lint/module boundaries so code doesn't devolve into a "big ball of mud" (solved with ESLint `boundaries` + clean architecture folders) | **RECOMMENDED** (`ADR-001`, `ADR-002`) |
| **Alt 2: Python (Django + FastAPI + Celery) + Next.js Frontend** | Rewrite backend entirely in Python Django/FastAPI while keeping Next.js purely as UI | Strong Django ORM/admin ecosystem, strong Excel/data libraries (`pandas`/`openpyxl`) | Dual language stack (`TypeScript` + `Python`), duplicate validation schemas (`Zod` + `Pydantic`), double hiring/CI surface, rewrites existing TS integrations in `COOKHOUSEADMIN-MAIN` | **Alternative Candidate** (Viable if team prefers Python backend; rejected as primary due to existing TS codebase) |
| **Alt 3: Microservices on Kubernetes + Kafka From Day 1** | Separate services for Auth, Vendor, Client, HRMS, ITSM, Billing from Phase 1 | Independent deployability per service | Extreme operational overhead (Istio/k8s/Kafka/distributed tracing/cross-service Sagas for ACID PO-GRN-Billing), kills delivery velocity for an initial team | **REJECTED for Phases 1–9** (Re-evaluate individual high-load services post-100k DAU) |
