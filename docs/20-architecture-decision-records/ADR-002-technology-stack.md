# ADR-002: Finalized Technology Stack (Hybrid Auth Bridge -> PostgreSQL Core)

**Status:** Finalized for Gate 2 Sign-Off (Updated per Gate 1 Approval: "Option B -> Option A")  
**Date:** 2026-12-03

## Context
At Gate 1, we approved transforming `C:\COOKHOUSEADMIN-MAIN` (currently Next.js 14.2.16 + React 18 + Tailwind v4 + Radix UI + `firebase`/`firebase-admin`) into **INhouseFM** via a **risk-free Hybrid Auth Bridge -> Gradual PostgreSQL Core** strategy.

## Finalized Stack Decision
| Layer | Finalized Selection | Rationale & Risk-Free Continuity |
| :--- | :--- | :--- |
| **Web UI & BFF** | **Next.js App Router (evolving `C:\COOKHOUSEADMIN-MAIN`) + TypeScript `strict: true` + Tailwind v4 + Radix UI + `cmdk`** | Reuses existing UI components and routes; upgrades CI/CD build config (`next.config.mjs`) progressively so new `src/*` modules enforce `0` lint/TS errors. |
| **Domain Backend Layer** | **Strict Modular Monolith under `src/core/*` & `src/modules/*` (`Fastify`/`Next` Server Controllers + `Zod`)** | Type-safe contracts shared between UI, API handlers, Mobile BFF (`/api/v1/mobile/*`), and BullMQ workers; supports clean API extraction later if burst load requires. |
| **Primary Transactional DB** | **PostgreSQL 16 + `PgBouncer` (Transaction Pooling) + Raw Versioned SQL / `Drizzle ORM` Migrations** | ACID double-entry stock/invoice ledgers, composite keys, `FORCE ROW LEVEL SECURITY`, native partitioning, `tsvector` search. |
| **Transition Auth & Push Bridge** | **`firebase-admin` Server Token Verification + Firebase Cloud Messaging (FCM)** | Existing admin users and `CatterCom` app keep seamless login & push alerts with zero password resets; browsers **never** read/write enterprise tables directly. |
| **Cache & Async Processing** | **Redis 7 + BullMQ + Transactional Outbox** | Rate limits, refresh-token families, short-TTL published menus, priority background jobs, DLQs, and async Read-Replica Excel/PDF reports. |
| **Object Storage & Security** | **Private S3 (`ap-south-1`, SSE-KMS) + ClamAV Worker + Cloud KMS** | Presigned short-TTL docs, envelope encryption for PAN/Bank/Git/OAuth tokens. |

## Consequences
- Preserves live Cookhouse Firebase operations during Stages 3–4 while routing all new modules directly to PostgreSQL 16.
- Enables seamless future addition of Enterprise SAML/OIDC SSO (`Google` / `Microsoft Entra`) inside `CORE-01` alongside Firebase Auth Bridge.
