# 14 — DevOps, Developer Workspace & Engineering Governance

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\14-devops-and-cicd.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Dual Scope:** (A) Engineering standards governing how INhouseFM itself is built and shipped; (B) Specification of INhouseFM's internal **Developer & DevOps Workspace (`DEV-01`, `DEV-02`, `DEV-03`)**.

---

## 1. Developer & DevOps Control Plane Inside INhouseFM (`DEV-01`..`DEV-03`)

Following ServiceNow DevOps Change Velocity principles, INhouseFM acts as the **secure governance, visibility, and release-audit control layer** over external Git & CI tools—never needlessly rebuilding Git hosting or build runners:

1. **Supported External Providers:** GitHub (GitHub App + fine-grained webhooks), GitLab (OAuth2 + Project Webhooks), Jenkins (Webhook Plugin + scoped trigger token), and GitHub Actions.
2. **Zero Plaintext Secret Storage (`DEV-01`):** Private GitHub App PEM keys, OAuth refresh tokens, and Jenkins tokens are stored using **Cloud KMS Envelope Encryption** (`AES-256-GCM` with rotating data keys). UI strictly displays masked fingerprints (`ghp_...8f2a`).
3. **Developer & Repository Graph (`DEV-02`):** Syncs developer identities, tech squads, repository metadata, open Pull Requests, code review approvals, commit activity, automated test counts, SAST/CVE findings, and deployment history.
4. **Release & Change Management Linkage (`DEV-03` <-> `ITS-04`):**
   - Environments modeled explicitly: `development` -> `staging` -> `production`.
   - **Mandatory Production Gate:** Staging passes CI (`lint`, `typecheck`, `unit`, `RLS isolation`, `SAST`, `SBOM`) -> automatically creates/updates an INhouseFM `CHANGE_REQUEST` -> authorized Release Manager/CAB approves inside INhouseFM -> signed approval releases GitHub Deployment Environment -> Production deploy records SHA, artifacts, approver, and rollback target.
   - **Incident Blame & Fast Rollback:** Production `INCIDENT` tickets within 24h of a deploy link directly to the recent deployment card; one-click "Initiate Rollback Change" triggers an emergency tracked release workflow.

---

## 2. INhouseFM Software Engineering Governance Standards

| Practice | Mandatory Policy |
| :--- | :--- |
| **Git Branching Strategy** | **Trunk-Based with Short-Lived Feature Branches (`main` protected):** `feat/<ticket>-desc`, `fix/<ticket>-desc`, `docs/...`. Direct pushes to `main` blocked cleanly. |
| **Pull Request & Code Review** | Mandatory `>= 1` senior/peer approval (2 approvals for `core_iam`, RLS migrations, or financial ledger code); CI green status + PR template checklist (tenant impact, migration rollback verified). |
| **Repo Hygiene Cleanup (Phase 1 Task)** | Archive accumulated root scripts in `C:\COOKHOUSEADMIN-MAIN` (`patch_*.py`, `fix_*.py`, `scratch/*`) cleanly out of runtime deploy paths without breaking scripts intentionally kept for migration reference. |
| **Database Migration Discipline** | Every schema change uses forward SQL migrations checked into Git + pre-deploy migration check + backward-compatible expand-contract rule (avoid locking `ALTER TABLE` during business hours). |
| **Environment Configuration** | Typed `Zod` env schema validated at boot; strict isolation between `dev`, `staging`, and `prod` databases, S3 buckets, KMS keys, and Stripe/Razorpay test vs live credentials. |
| **Infrastructure as Code (IaC)** | Terraform / OpenTofu modules (`infra/terraform/`) version-controlled with PR `terraform plan` output review before production infrastructure changes. |

---

## 3. Automated Security & Supply-Chain CI/CD Pipeline

```mermaid
flowchart LR
    PR["Pull Request"] --> C1["Lint + ESLint Boundary Check + TypeScript Strict"]
    C1 --> C2["Secrets Scan (Gitleaks) + SAST (Semgrep)"]
    C2 --> C3["Unit + Integration + PostgreSQL RLS Isolation Tests"]
    C3 --> C4["Dependency Audit + Container Trivy Scan + SBOM (CycloneDX)"]
    C4 --> STG["Auto-Deploy Staging (Migrate DB + Smoke E2E)"]
    STG --> CAB{"Production CAB Change Approval<br/>(Separation of Duties: Author != Approver)"}
    CAB -- Approved --> PROD["Blue/Green or Rolling Prod Deploy"]
    PROD --> VER["Health Check + Error-Budget Watch (15m)"]
    VER -- Regression Detected --> RB["Automated Image Rollback + Post-Incident Problem Record"]
```

- **SBOM & Image Traceability:** Every production container image is tagged by immutable Git SHA + OCI digest, accompanied by a CycloneDX SBOM and deployment audit entry inside INhouseFM.
- **Rollback Strategy:** Stateless application rollbacks via previous immutable container digest; database migrations follow the **Expand-and-Contract** pattern so application vN-1 remains compatible with expanded schema during rollback windows.
