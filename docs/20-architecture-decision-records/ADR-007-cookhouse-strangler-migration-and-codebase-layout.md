# ADR-007: Cookhouse Admin Strangler-Fig Migration & Repository Target Layout

**Status:** Finalized for Gate 2 Sign-Off  
**Date:** 2026-12-03

## Context
Inspecting `C:\COOKHOUSEADMIN-MAIN` revealed 55 existing `app/admin/*` route modules, 24 `app/api/*` routes, accumulated root utility scripts (`patch_*.py`, `fix_*.py`), client-side Firestore calls, and `next.config.mjs` settings ignoring `eslint` and `typescript` build errors. Rewriting from scratch wastes working business logic; leaving flat pages unguarded violates enterprise security & maintainability.

## Decision
1. **Preserve Working Routes (`LIVE_NO_DISRUPT` Zone):** Existing live routes (`ingredients`, `recipes`, `company-menus`, `combined-menu`, `meal-plan-structure`, `attendance`, `compliances`) stay operational on their Firestore adapters during Stages 3–4 until their PostgreSQL replacements pass data-parity verification.
2. **Introduce Clean Target Architecture Inside `C:\COOKHOUSEADMIN-MAIN` (Stage 3):**
   ```text
   C:\COOKHOUSEADMIN-MAIN\
     db\migrations\           # Immutable PostgreSQL 16 migrations + RLS policies
     docs\                    # Stage 1-8 governance, ADRs, trackers
     src\
       core\                  # IAM/Firebase Bridge, RLS withTenantTx, RBAC/ABAC, Audit, Outbox, KMS, Docs
       modules\               # Strict boundary-enforced business domains (vendor-erp, client-meal, hrms, itsm, projects, itam, devops)
       workers\               # Standalone BullMQ async worker entrypoint (Reports, Excel/AI, Mail, SLA, Sync)
     app\                     # Next.js App Router pages + /api/v1/* REST/BFF endpoints
     tests\                   # Vitest unit/integration, RLS cross-tenant penetration tests, Playwright E2E
   ```
3. **ESLint Module Boundary & Progressive Strict Build:** Enforce strict `0` TypeScript/lint errors on `src/**/*`, `tests/**/*`, and `app/api/v1/**/*` immediately in CI while isolating/archiving loose root scripts into `scripts/archive/` in Phase 1.

## Consequences
- Guarantees smooth day-to-day continuity while enforcing enterprise engineering rigor on every new INhouseFM line of code.
