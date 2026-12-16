# ADR-001: Adopt Clean Domain Modular Monolith Over Early Microservices

**Status:** Proposed (Awaiting Gate 1 / Gate 2 Approval)  
**Date:** 2026-12-03

## Context
INhouseFM spans 3 ecosystems (Vendor ERP, Corporate Client Meal Ops, Internal HRMS/ITSM/DevOps) with dense cross-domain transactions (e.g., PO -> GRN -> FEFO Inventory -> Production -> Billing; Client Complaint -> Vendor Ticket -> SLA; PR Merge -> Prod CAB Change). Meanwhile, `C:\COOKHOUSEADMIN-MAIN` currently runs as a single Next.js project.

## Alternatives Considered
1. **Modular Monolith (Selected):** Single deployable API/Web unit + dedicated Worker process, strictly partitioned internally into domain modules (`src/core/*`, `src/modules/vendor-erp/*`, `src/modules/client-meal/*`, `src/modules/workplace/*`) with PostgreSQL schema namespaces and ESLint import boundary enforcement.
2. **Microservices + Kubernetes + Kafka From Day 1 (Rejected):** 10+ independent services communicating via async sagas/gRPC.
3. **Unstructured Monolith / Keeping Flat Next.js Pages (Rejected):** Current `COOKHOUSEADMIN-MAIN` trajectory where 2,500-line pages directly call database drivers.

## Justification
- Enables **ACID multi-module database transactions** (e.g., approving a GRN atomically updates PO fulfillment, creates FEFO inventory batches, writes double-entry ledger moves, and emits an outbox notification).
- Eliminates Kubernetes/service-mesh/distributed-saga tax during early stages while preserving clean extraction interfaces if a domain (e.g., high-burst QR coupon scanner or async report factory) later warrants dedicated horizontal service extraction.

## Consequences
- **Positive:** Fast end-to-end refactors, single CI migration stream, simple local Docker dev, zero distributed transaction bugs.
- **Negative / Control Required:** Requires strict PR & ESLint `boundaries` discipline so modules only talk through exported service contracts or outbox events rather than cross-schema SQL joins.
