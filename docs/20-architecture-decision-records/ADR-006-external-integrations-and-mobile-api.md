# ADR-006: External Integrations Control Plane & Future Mobile App BFF

**Status:** Proposed (Awaiting Gate 1 / Gate 2 Approval)  
**Date:** 2026-12-03

## Context
INhouseFM must support internal email/calendar workflows, GitHub/GitLab/Jenkins DevOps tracking, online payments, and a future corporate employee mobile app (with `c:\compliances\CatterCom` serving as functional reference, untouched during Stage 1).

## Decision
1. **Integrate Rather Than Rebuild Commodity Infrastructure:** Connect via typed IntegrationHub-style adapters using **Cloud KMS envelope-encrypted OAuth/App credentials** to Google Workspace / Microsoft 365 (Email & Calendar), GitHub/GitLab/Jenkins (Repos, PRs, CI/CD, CAB Releases), and Razorpay/Cashfree (UPI/Wallet). Enforce SSRF IP-blocklists and HMAC webhook signature verification on every connector.
2. **Dedicated Mobile BFF (`/api/v1/mobile/*`):** Isolate mobile ordering, rotating signed QR coupons, ETag-cached 5-tier menus, wallet top-ups, and push notifications behind versioned OpenAPI Mobile endpoints using OAuth2/PKCE + device binding—decoupled cleanly from admin web cookies and preserving future integration freedom for `CatterCom`.
