# ADR-004: Multi-Context IAM, Scoped RBAC+ABAC & Confidential HR Boundary

**Status:** Proposed (Awaiting Gate 1 / Gate 2 Approval)  
**Date:** 2026-12-03

## Context
A single user may hold distinct responsibilities across Vendor, Client, and Internal Operator organizations. Simultaneously, INhouseFM's own HR/Payroll data requires strict protection even against Platform IT/Ops Super Admins (ServiceNow `HRSD` scoping principle), replacing Cookhouse's client-only `lib/auth-guard.ts`.

## Decision
1. **Identity & Memberships:** Separate global `core_iam.users` from tenant-scoped `core_iam.org_memberships` carrying `role_ids`, `scoped_loc_ids` (building/kitchen bounds), and lifecycle status.
2. **Authentication:** Argon2id password verification + Enterprise OIDC/SAML SSO + mandatory TOTP/Passkey MFA for privileged roles + Redis-backed Refresh Token Rotation with reuse-detection revocation.
3. **Authorization & HR Confidentiality:** Server-side `authorize()` checks RBAC permission keys + ABAC attributes (`location`, `active_contract`, `SoD`, `sensitivity_tier`). Internal salary/bank/PAN/medical tables reside in an isolated `hrms_restricted` schema encrypted with Cloud KMS application-layer envelope encryption, inaccessible to Platform Super Admins or IT Support roles without audited Break-Glass governance.
