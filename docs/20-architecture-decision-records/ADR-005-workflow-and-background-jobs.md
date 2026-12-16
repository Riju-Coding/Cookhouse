# ADR-005: Transactional Outbox, Declarative Workflow DAG & BullMQ Workers

**Status:** Proposed (Awaiting Gate 1 / Gate 2 Approval)  
**Date:** 2026-12-03

## Context
INhouseFM requires configurable approvals (WFH, Leave, Menu Revisions, POs, Prod Releases), SLA timers, asynchronous Excel/PDF reports, and reliable emails without blocking web API threads or suffering lost events between DB commits and background queues.

## Decision
1. **Declarative Safe DAG Engine:** Workflows (`automation.workflow_definitions`) are modeled as validated JSON state/node graphs (`TRIGGER`, `CONDITION`, `APPROVER_RESOLVER`, `WAIT_APPROVAL`, `WAIT_TIMER`, `NOTIFY`, `HTTP_WEBHOOK`). Dynamic user `eval()` / arbitrary server scripting is strictly forbidden; loops/recursion are bounded (`max_depth = 5`, `max_steps = 100`).
2. **Transactional Outbox + BullMQ:** Domain mutations insert into `core_platform.outbox_events` in the same ACID PostgreSQL transaction; a lightweight relayer pushes idempotent jobs into prioritized **BullMQ** queues backed by Redis, with exponential backoff and Dead-Letter Queue (DLQ) replay tooling.
3. **Async Report Factory:** Heavy financial/consumption/SQL-toggled exports run against the PostgreSQL Read Replica and stream encrypted artifacts to private S3 with 60s presigned downloads.
