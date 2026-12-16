# 11 — Enterprise Security, Privacy & Regulatory Architecture

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\11-security-architecture.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Standards Used as Design References:** OWASP Top 10, OWASP API Security Top 10 (2023), OWASP ASVS v4/v5, NIST CSF 2.0, ISO/IEC 27001:2022, SOC 2 Trust Services Criteria, India Digital Personal Data Protection (DPDP) Act 2023, GST & FSSAI Regulations.  
*(Note: Architectural controls establish readiness; formal certification or legal compliance is never claimed solely by feature implementation.)*

---

## 1. Remediation of Observed Baseline Risks (`COOKHOUSEADMIN-MAIN` & `CatterCom`)

| Observed Baseline Risk | INhouseFM Target Security Control |
| :--- | :--- |
| Client-only `lib/auth-guard.ts` checking browser `auth.currentUser` | Zero reliance on frontend auth checks; server-authoritative API middleware validates session signature, active membership, RBAC+ABAC policy, and PostgreSQL RLS `FORCE ROW LEVEL SECURITY` on every query. |
| Permissive `firestore.rules` (`allow read: if isAuthed();`) | Migrate all multi-tenant ERP/HR/Client records to PostgreSQL with default-deny fail-closed RLS; tighten legacy Firebase rules during Stage 4 dual-run. |
| Plaintext/shared operational integrations | Cloud KMS envelope encryption (`AES-256-GCM`) for GitHub/GitLab/Jenkins/Google/M365/SMTP tokens; zero secrets in code or logs. |

---

## 2. Authentication & Refresh-Token Rotation Flow

```mermaid
sequenceDiagram
    actor U as User (Web / Mobile)
    participant edge as Edge WAF / Rate Limiter
    participant iam as IAM Service (CORE-01)
    participant redis as Redis Session / Token Family Store
    participant db as PostgreSQL (core_iam)

    U->>edge: POST /api/v1/auth/login (Email/Phone + Password or OIDC Callback)
    edge->>iam: Rate Limit Check (IP + Account Lockout)
    iam->>db: Verify Argon2id Hash / OIDC Assertion + Account Status
    alt MFA Required (Admins, Finance, HR, DevOps)
        iam-->>U: 202 MFA_CHALLENGE (mfa_session_token, short TTL 5m)
        U->>iam: POST /api/v1/auth/mfa/verify (TOTP / WebAuthn Passkey)
    end
    iam->>db: Load Authorized Memberships & Scopes (Operator / Vendor / Client)
    iam->>redis: Create Refresh Token Family (rt_family_id, hash, device_fp)
    iam-->>U: Set HttpOnly; Secure; SameSite=Lax Cookies (Web)<br/>OR Short-Lived Access JWT (15m) + Opaque Refresh Token (Mobile)

    Note over U,redis: Refresh Token Rotation & Reuse Detection
    U->>iam: POST /api/v1/auth/refresh
    iam->>redis: Atomic Consume Current Refresh Token
    alt Token Already Rotated (Reuse / Theft Detected!)
        iam->>redis: REVOKE Entire Token Family + All Active Sessions
        iam->>db: Write CRITICAL Security Audit Event
        iam-->>U: 401 SESSION_COMPROMISED_REVOKED
    else Valid Unspent Token
        iam-->>U: Issue New Access Token + New Rotated Refresh Token
    end
```

---

## 3. All 30 Mandatory Security & Privacy Controls Matrix

| # | Control Area | INhouseFM Implementation Specification | Standard Alignment |
| :--- | :--- | :--- | :--- |
| **1** | **Secure Authentication** | Argon2id password verification (`memory >= 64MiB`), Enterprise SAML 2.0 / OIDC SSO (`Google`, `Microsoft Entra`), verified phone/email OTP for frontline staff | OWASP ASVS V2, API2:2023 |
| **2** | **MFA Enforcement** | Mandatory TOTP / WebAuthn Passkeys for Platform Admins, Vendor Owners/Finance, Client Corp Admins, HR/Payroll, IT Support & DevOps | ISO 27001 A.5.17, SOC 2 CC6.1 |
| **3** | **RBAC + ABAC** | Scoped roles + location/department/contract/confidentiality predicates (`authorize()`) evaluated server-side per endpoint | ASVS V4, API1 & API5:2023 |
| **4** | **Tenant Isolation** | Server-resolved tenant memberships + PostgreSQL `FORCE ROW LEVEL SECURITY` (`SET LOCAL`) — zero trust in frontend tenant parameters | OWASP API1:2023 (BOLA) |
| **5** | **Database Authorization** | Least-privilege DB roles: `inhousefm_app` (`NOSUPERUSER NOBYPASSRLS`) for runtime; separate `inhousefm_migrator` ONLY for CI migrations | CIS PostgreSQL Benchmark |
| **6** | **Encryption at Rest** | Cloud KMS disk encryption on PostgreSQL, Redis, Backups & S3 (`AES-256`) + **Application-Layer Envelope Encryption** for PAN, Bank Accounts, Salary & Git/OAuth tokens | ISO 27001 A.8.24, DPDP Act |
| **7** | **TLS in Transit** | TLS 1.3 enforced at Edge/LB with HSTS; internal service-to-DB/Redis connections require TLS `verify-full` | ASVS V9, SOC 2 CC6.7 |
| **8** | **Secrets Management** | AWS Secrets Manager / Vault + OIDC workload identity for runtime secrets; Gitleaks + TruffleHog pre-commit & CI gating | ISO 27001 A.8.28 |
| **9** | **Password Hashing** | Argon2id (`t=3, m=65536, p=1`) with unique CSPRNG salt; breached password rejection (k-Anonymity HIBP check option) | OWASP Password Storage Cheat Sheet |
| **10** | **Session Management** | Web: `HttpOnly`, `Secure`, `SameSite=Lax`, idle timeout (30m–8h by role), absolute expiry (24h), per-device revoke UI | ASVS V3 |
| **11** | **Refresh-Token Rotation** | Opaque cryptographic tokens stored hashed (`SHA-256`) in Redis/DB with automatic reuse-detection family revocation | OAuth 2.1 Best Practices |
| **12** | **Login Rate Limiting** | Sliding window IP + account exponential backoff + CAPTCHA/step-up challenge after threshold (`5` failures -> progressive delay) | ASVS V2.2, API4:2023 |
| **13** | **API Rate Limiting** | Per-IP, per-user, and per-tenant token buckets in Redis (`X-RateLimit-*` headers) protecting AI/PDF/Search/OTP routes | OWASP API4:2023 |
| **14** | **Brute-Force Protection** | OTP attempt caps (`3` tries per OTP, `3` sends/15m), anomaly alerting on impossible travel/credential stuffing | NIST CSF PR.AA |
| **15** | **CSRF Protection** | `SameSite=Lax` cookies + double-submit/custom CSRF token on state-changing cookie-authenticated web requests | ASVS V4.2 |
| **16** | **XSS Prevention** | Strict Content Security Policy (`script-src 'self'`), React JSX auto-escaping, DOMPurify sanitization for KB/rich HTML, zero `dangerouslySetInnerHTML` on untrusted text | OWASP ASVS V5.3 |
| **17** | **SQL Injection Prevention** | 100% parameterized queries (Prisma/Drizzle query builders); raw SQL banned unless tagged parameterized helper audited in PR review | ASVS V5.3 |
| **18** | **SSRF Protection** | Outbound webhooks & external URL fetchers (`DEV-02`, `AUT-01`) use DNS-pinning URL allowlists blocking RFC1918/link-local (`169.254.169.254`), disabling redirects | OWASP API7:2023 |
| **19** | **File Upload Security** | Direct-to-private-S3 presigned uploads (`<5-25MB` limits), extension + magic-byte validation, random UUID object keys, `Content-Disposition: attachment` | ASVS V12 |
| **20** | **Malware Scanning** | Asynchronous S3 upload quarantine -> ClamAV worker scan -> only `CLEAN` objects become downloadable by authorized users | ISO 27001 A.8.7 |
| **21** | **Immutable Audit Logging** | Partitioned append-only `core_platform.audit_logs` (`DELETE/UPDATE` revoked from `inhousefm_app`), cryptographic hash chaining optional for tamper detection | SOC 2 CC7.2, ISO A.8.15 |
| **22** | **Admin Activity Tracking** | Break-glass access, permission edits, tenant suspensions, manual stock/invoice overrides trigger immediate audit logs & real-time alerts | ISO A.8.15 |
| **23** | **Sensitive Data Masking** | Dynamic API DTO masking: PAN (`ABCDE****F`), Bank Acct (`******4321`), Aadhaar **never stored** (only masked last-4 if legally needed), log scrubbing filter | OWASP API3:2023 |
| **24** | **PII Protection & DPDP Act** | Consent notices before collection, purpose tags, self-service grievance/erasure request workflow, anonymization pipeline preserving financial ledger integrity upon erasure | India DPDP Act 2023 |
| **25** | **Backup Encryption** | KMS-encrypted PostgreSQL PITR + daily snapshots with cross-AZ replication; restricted restore IAM permissions | ISO 27001 A.8.13 |
| **26** | **Disaster Recovery** | Automated monthly staging restore drills validating `RPO <= 15m`, `RTO <= 2h` (`docs/17`) | NIST CSF RC.RP |
| **27** | **Dependency Scanning** | Automated `npm audit` / Trivy / Dependabot PR checks + SBOM generation (`CycloneDX`) on every release | OWASP API9:2023, ISO A.8.8 |
| **28** | **Security Testing** | CI SAST (`Semgrep` / ESLint security), secret scanning (`Gitleaks`), and automated cross-tenant RLS penetration integration suite | OWASP ASVS V1 / CI |
| **29** | **Pentest Readiness** | Clean OpenAPI v3 contracts, dedicated non-production staging environment mimicking Prod WAF/RLS rules for annual third-party VAPT | SOC 2 / Enterprise Client Audits |
| **30** | **Incident Response** | Dedicated SecOps Runbook inside `ITS-01`/`GRC-01`: severity classification, token/session kill switches, 72h CERT-In / DPDP breach notification readiness | NIST CSF RS.MA |

---

## 4. Indian Regulatory Compliance Alignment (No Overclaiming)

1. **India DPDP Act 2023:** Supports Data Fiduciary notices, granular purpose consent for biometric/geo attendance and meal analytics, Data Principal erasure/correction workflows (`work_items`), and vendor DPA/SLA tracking.
2. **GST Compliance (`SAC 996333` & Goods HSN):** Supports intra/inter-state split (`CGST+SGST` vs `IGST`), 5% (without ITC) vs 18% (with ITC) contract templates, credit/debit notes, and structured JSON/Excel export aligned with GST Portal / IRP e-Invoicing schemas.
3. **FSSAI (Schedule 4 Hygiene & Traceability):** Supports unit-level license expiry tracking, FEFO/FIFO batch recall traceability from supplier GRN -> kitchen production -> client building served, staff medical certificates, and daily chiller/cooking temperature logs.
