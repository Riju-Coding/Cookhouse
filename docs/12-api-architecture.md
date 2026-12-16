# 12 — API Architecture, Versioning & External Integration Map

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\12-api-architecture.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Goal:** Establish strict, versioned, server-authoritative API contracts replacing ad-hoc client Firestore calls (`COOKHOUSEADMIN-MAIN`) while cleanly powering Web Workspaces, External Integrations, and the future Employee Mobile App (`CatterCom` functional reference).

---

## 1. API Design Style & Gateway Topology

- **Primary Protocol:** **RESTful JSON over HTTPS + OpenAPI 3.1** (`Zod`-validated request/response schemas compiled directly into typed client hooks and OpenAPI docs). GraphQL is **not** introduced initially to avoid N+1 query amplification and complex field-level authorization bypass risks (`API3:2023`).
- **Versioning Strategy:** Explicit URI major versioning `/api/v1/...` (plus `Sunset` / `Deprecation` HTTP headers and `>= 90` days notice for mobile breaking changes).
- **BFF (Backend-for-Frontend) Segmentation:**
  - `/api/v1/workspace/*` — Web application workspaces (`HttpOnly` session cookies + CSRF validation).
  - `/api/v1/mobile/*` — Dedicated Mobile BFF (`CLI-08`) with payload minimization, compact 5-tier menu trees, signed rotating QR coupons, offline sync watermarks, and OAuth2/PKCE Bearer JWTs.
  - `/api/v1/integrations/*` — Inbound verified webhooks (`GitHub`, `GitLab`, `Jenkins`, `Razorpay`, `Google/M365`) secured via HMAC signature verification + replay timestamp tolerance (`<= 5 min`).
  - `/api/v1/internal/*` — Scheduled/cron & private health endpoints restricted to internal network / signed OIDC tokens.

---

## 2. Mandatory Cross-Cutting API Contracts

1. **Standard Envelope & Error Schema (RFC 9457 Problem Details):**
   Every error returns `{ type, title, status, detail, code, traceId }` without leaking SQL stack traces, internal hostnames, or table names.
2. **Idempotency Keys (`Idempotency-Key: <uuid>`):**
   Mandatory on all financial, stock movement, meal ordering, QR coupon redemption, and PO creation `POST` endpoints—stored in Redis/PostgreSQL for 24h to guarantee retries never double-charge or double-deduct stock.
3. **Pagination & Filtering Standard:**
   Large tables (audit logs, stock moves, meal orders, tickets) enforce **cursor pagination** (`cursor`, `limit <= 100`) alongside saved-view query DSLs.
4. **DTO Output Allowlisting (Anti-API3 Mass Assignment / Excessive Data Exposure):**
   Every response uses an explicit `Zod` output serializer—ensuring internal database columns (`password_hash`, vendor raw-material margin on client endpoints, internal work notes on client ticket views) are never accidentally serialized.

---

## 3. External Integration Map (IntegrationHub Pattern)

```mermaid
flowchart LR
    CORE["INhouseFM Integration Engine<br/>(Typed Connectors + KMS Vault + BullMQ Retry)"]

    CORE <-->|"OAuth 2.0 / GitHub App / HMAC Webhooks"| GIT["GitHub & GitLab<br/>(Repos, PRs, Commits, Actions)"]
    CORE <-->|"Scoped API Token + Build Webhooks"| CI["Jenkins / CI Runners<br/>(Build, Test, Deploy Status)"]
    CORE <-->|"OAuth 2.0 / Graph / Gmail / Calendar API"| MAIL["Google Workspace & Microsoft 365<br/>(Email Threading, Invites, SSO)"]
    CORE <-->|"HTTPS Webhook + Idempotent Capture"| PAY["Payment Gateway (Razorpay / Cashfree UPI)<br/>(Employee Wallet & Full-Charge Orders)"]
    CORE <-->|"FCM / APNs + SMTP / SES"| MSG["Notification Delivery<br/>(Mobile Push, Transactional Email, SMS OTP)"]
    CORE -.->|"Stage 4 Transition Sync Only"| FS["Legacy Firebase / Firestore<br/>(COOKHOUSEADMIN & CatterCom Transition)"]
```

---

## 4. Future Mobile Application BFF Surface (`CLI-08`)

Supports the complete employee mobile journey without modifying `c:\compliances\CatterCom` during Stage 1–3:

| Endpoint Group | Capabilities | Security / Resilience Control |
| :--- | :--- | :--- |
| `POST /api/v1/mobile/auth/*` | Corporate SSO exchange, Email/Phone OTP verify, refresh rotation, device fingerprint register | Rate-limited OTP (`3` attempts), device binding (`device_registry` pattern) |
| `GET /api/v1/mobile/profile` | Bound Company, Site, Building, Cafeterias, Dietary preferences, Active Subsidies | Read strictly from verified membership |
| `GET /api/v1/mobile/menus` | Lightweight building/date 5-tier menu (`ETag` + `If-None-Match` cache-friendly for cellular networks) | Excludes vendor internal cost/recipes |
| `POST /api/v1/mobile/orders` | Meal pre-order, instant counter order, guest request, subsidy + co-pay split calculation | `Idempotency-Key` + atomic cutoff & slot quota transaction |
| `GET /api/v1/mobile/coupons/active` | Issues short-lived EdDSA/HMAC signed dynamic QR payload (`order_id + exp + nonce`) | Counter scanner verifies signature & redeems atomically |
| `POST /api/v1/mobile/wallet/*` | Top-up intent, payment webhook reconciliation, immutable meal & transaction history | Double-entry wallet ledger; server webhook confirms settlement |
| `POST /api/v1/mobile/feedback` | Meal rating + issue escalation auto-creating vendor/client ticket (`work_item`) | Strict validation + attachment presigned S3 upload |
