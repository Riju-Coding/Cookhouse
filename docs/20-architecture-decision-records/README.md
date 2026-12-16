# 20 — Architecture Decision Records (ADR Registry)

**Location:** `C:\COOKHOUSEADMIN-MAIN\docs\20-architecture-decision-records\`  
**Governance Rule:** Every significant technical or security decision must be documented with context, evaluated alternatives, justification, consequences, and explicit approval status. Approved ADRs cannot be silently reversed.

---

## ADR Index

| ADR ID | Title | Status | Gate | Link |
| :--- | :--- | :--- | :---: | :--- |
| **ADR-001** | Adopt Clean Domain Modular Monolith Over Early Microservices | `Proposed (Awaiting Gate 1/2)` | Gate 1 / 2 | [ADR-001](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-001-modular-monolith-vs-microservices.md) |
| **ADR-002** | Finalized Stack (Next.js + PostgreSQL 16 + Hybrid Firebase Auth Bridge + Redis/BullMQ) | `Finalized (Gate 2 Pending)` | Gate 2 | [ADR-002](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-002-technology-stack.md) |
| **ADR-003** | Shared PostgreSQL + Server AuthZ + `FORCE ROW LEVEL SECURITY` (`SET LOCAL`) Multi-Tenancy | `Finalized (Gate 2 Pending)` | Gate 2 | [ADR-003](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-003-multi-tenancy-rls-and-app-authz.md) |
| **ADR-004** | Multi-Context IAM (`Argon2id`/`OIDC`/`MFA`) + Scoped RBAC+ABAC Engine | `Finalized (Gate 2 Pending)` | Gate 2 | [ADR-004](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-004-iam-auth-rbac-abac.md) |
| **ADR-005** | Transactional Outbox + Declarative Workflow DAG + BullMQ Background Workers | `Finalized (Gate 2 Pending)` | Gate 2 | [ADR-005](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-005-workflow-and-background-jobs.md) |
| **ADR-006** | Integration Control Plane (GitHub/GitLab/Jenkins, M365/Google) & Mobile BFF Boundary | `Finalized (Gate 2 Pending)` | Gate 2 | [ADR-006](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-006-external-integrations-and-mobile-api.md) |
| **ADR-007** | Cookhouse Admin Strangler-Fig Migration & Target Modular Monolith Codebase Layout | `Finalized (Gate 2 Pending)` | Gate 2 | [ADR-007](file:///C:/COOKHOUSEADMIN-MAIN/docs/20-architecture-decision-records/ADR-007-cookhouse-strangler-migration-and-codebase-layout.md) |
