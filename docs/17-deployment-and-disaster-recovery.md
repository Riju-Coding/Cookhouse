# 17 — Deployment Infrastructure, Environment Isolation & Disaster Recovery

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\17-deployment-and-disaster-recovery.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Target Region:** India Data Residency (`ap-south-1` Mumbai primary, `ap-south-2` Hyderabad secondary backup replication) to satisfy corporate client data residency expectations & DPDP Act 2023 readiness.

---

## 1. Strict Environment Isolation (`dev` / `staging` / `prod`)

| Dimension | Development (`dev`) | Staging (`staging`) | Production (`prod`) |
| :--- | :--- | :--- | :--- |
| **Purpose** | Local & preview feature work | Pre-release E2E, VAPT, load tests & CAB validation | Live B2B customers, financials & internal ops |
| **Database** | Local Docker Postgres / Isolated Dev DB (Synthetic/Masked Seed Data ONLY) | Dedicated Managed Postgres matching Prod RLS/PgBouncer config (Anonymized snapshots only) | Dedicated Multi-AZ Managed Postgres + Read Replica + Encrypted PITR |
| **Credentials / Gateways** | Sandbox Razorpay/OAuth test apps; mock SMTP sink (`Mailpit`) | Sandbox keys + dedicated staging GitHub App | Production KMS-managed keys; isolated IAM roles; zero developer shell write access without Break-Glass |
| **Deploy Rule** | Continuous on branch/preview | Auto-deploy from protected `main` after CI pass | **Mandatory CAB Approval (`DEV-03` + `ITS-04`)** & green staging verification |

> **Absolute Rule:** Production PII (employee phone numbers, PAN, salaries, client databases) must **never** be copied unmasked into local developer laptops or `dev` databases.

---

## 2. Infrastructure Topology Diagram

```mermaid
flowchart TB
    USR["Enterprise Web & Mobile Traffic"] --> WAF["Cloudflare / Cloud WAF + TLS 1.3 CDN"]
    WAF --> ALB["Application Load Balancer (Multi-AZ)"]

    subgraph VPC["Private VPC (ap-south-1)"]
        subgraph PubSub["Public Subnets"]
            NAT["NAT Gateways (AZ-1 / AZ-2)"]
        end
        subgraph AppSub["Private App Subnets"]
            WEB1["Next.js Web / BFF Containers (Auto-Scale)"]
            WRK1["BullMQ Async Worker Containers (Auto-Scale)"]
            CLAM["Internal ClamAV Malware Scanner Container"]
        end
        subgraph DataSub["Isolated DB Subnets (Zero Internet Route)"]
            PGB["PgBouncer Connection Pool Fleet"]
            PGM["PostgreSQL 16 Primary (Multi-AZ Standby)"]
            PGR["PostgreSQL Streaming Read Replica (BI / Reports)"]
            RED["Managed Redis Cluster (Multi-AZ)"]
        end
    end

    S3["Private S3 Vault (SSE-KMS, Versioning, Object Lock for Audit Archive)"]
    DR["Cross-Region Encrypted Snapshot Vault (ap-south-2 Hyderabad)"]

    ALB --> WEB1
    WEB1 --> PGB --> PGM
    WEB1 -.-> PGR
    WEB1 <--> RED <--> WRK1
    WRK1 --> PGB & PGR & S3 & CLAM
    PGM -->|Continuous WAL PITR + Daily Snapshots| S3 --> DR
```

---

## 3. Backup, Recovery (RPO / RTO) & DR Runbook Summary

- **PostgreSQL Backups:** Continuous WAL archiving (Point-in-Time Recovery down to any 5-minute window, 35-day retention) + KMS-encrypted daily snapshots copied cross-region (`ap-south-2`).
- **Audit Log & Invoice Vault Immutability:** Monthly partitioned `audit_logs` & finalized PDF GST invoices archived to S3 with Object Lock (WORM governance mode) preventing ransomware deletion.
- **Disaster Recovery Scenarios:**
  1. **Single AZ / App Node Loss:** Automatic ALB health-check drain + Managed Multi-AZ Postgres synchronous standby promotion (`RPO ~ 0s`, `RTO < 2 min`).
  2. **Accidental Data Corruption / Bad Deployment:** Container image rollback (`< 3 min`) + PITR restore to isolated recovery DB for surgical replay (`RPO <= 15 min`, `RTO <= 1–2 hrs`).
  3. **Primary Region Outage:** Cross-region snapshot promotion in `ap-south-2` via Terraform IaC playbook (`RTO <= 4 hrs` on Tier 2/3 infra).
- **Monitoring & Alerting:** OpenTelemetry traces + Prometheus/CloudWatch metrics (`p95 latency`, `5xx ratio`, `PgBouncer wait queue`, `BullMQ DLQ depth`, `Postgres replication lag`, `Failed logins spike`) routed to INhouseFM `ITS-01` Major Incident alerts + Pager/Ops channel.
