# 07 — Workflow & Automation Engine Specifications

**Document:** `C:\COOKHOUSEADMIN-MAIN\docs\07-workflow-specifications.md`  
**Stage:** Stage 1 — Deep Research Mode  
**Inspiration:** ServiceNow Flow Designer (`Trigger -> Condition -> Approval -> Action -> Timer`) + IntegrationHub Spoke Pattern

---

## 1. Workflow Engine Design Principles

Admins and authorized Process Owners must be able to define and modify approval chains, routing rules, SLA escalations, and notifications via structured declarative definitions (**without altering core TypeScript business logic for every new workflow**), while respecting strict multi-tenant security and execution safety boundaries:

1. **Declarative JSON DAG Definition (`automation.workflow_definitions`):** Versioned, tenant-scoped graph of nodes (`TRIGGER`, `CONDITION`, `APPROVER_RESOLVER`, `WAIT_APPROVAL`, `WAIT_TIMER`, `UPDATE_WORK_ITEM`, `SEND_NOTIFICATION`, `HTTP_WEBHOOK`, `SUBFLOW`). No arbitrary user-submitted `eval()` JavaScript execution on the server.
2. **Event + Outbox Triggering:** Business state mutations write domain events into `core_jobs.outbox_events` inside the exact same ACID PostgreSQL transaction, guaranteeing the workflow engine never drops triggers or acts on uncommitted data.
3. **Strict Execution Guardrails:**
   - **Maximum Depth / Cycle Detection:** Recursion depth capped at `5` nested sub-workflows; cyclic state transitions blocked by cycle ID tracking (`correlation_id`).
   - **Per-Tenant Step & Rate Quota:** Max `100` execution steps per workflow instance; bounded outbound webhook timeouts (`5s` connect/read) with SSRF blocklist validation.
   - **Principal & Privilege Constraint:** A tenant admin's workflow runs strictly under that tenant's authorized privilege envelope (never escalates into cross-tenant tables or platform secrets).
   - **Separation of Duties:** Engine automatically rejects self-approval (`requester_id == resolved_approver_id`), escalating to the requester's manager's manager or designated fallback group.

---

## 2. Core End-to-End Business Workflows

### Workflow 1 — Internal Work-From-Home (WFH) / Leave Approval (`HRM-02`)

```mermaid
flowchart LR
    S(["Employee Submits WFH / Leave"]) --> R["Record Request in hrms.leave_wfh_requests + core_work.work_items"]
    R --> M["Resolve Reporting Manager via hrms.employees.reporting_manager_id"]
    M --> C{"Manager Found & Active?"}
    C -- No --> F["Escalate to HR Operations Queue"]
    C -- Yes --> A["Assign Wait-Approval Task + Notify Manager (In-App + Email)"]
    F --> A
    A --> T{"SLA 24h Timer Breached?"}
    T -- Yes --> E["Auto-Notify Dept Head / Skip-Level Escalation"]
    T -- No --> D{"Manager Decision"}
    D -- Approved --> U1["Set Status = APPROVED; Sync Attendance Policy & Calendar"]
    D -- Rejected --> U2["Set Status = REJECTED with Mandatory Reason"]
    U1 --> N["Notify Employee + Write Immutable Audit Log"]
    U2 --> N
```

### Workflow 2 — Client Menu Revision, Client Approval & Versioned Publish (`VND-08` <-> `CLI-03`)

```mermaid
sequenceDiagram
    actor CA as Client Building Admin
    participant WF as INhouseFM Workflow Engine
    actor VK as Vendor Kitchen Manager
    participant DB as PostgreSQL (client_meal + audit)

    CA->>WF: Request Menu Change (Building, Date, Service, Reason)
    WF->>DB: Create work_item (MENU_REVISION) + Snapshot Current Version vN
    WF->>VK: Assign Task + Email/In-App Alert (SLA 4h)
    VK->>WF: Propose Replacement Dish (validates Allergens, Veg/Non-Veg & Cost Delta)
    WF->>CA: Route Proposed vN+1 to Client Building Admin Approval Gate
    alt Approved by Client Admin
        CA->>WF: Approve Revision vN+1
        WF->>DB: Persist Immutable menu_version vN+1 (Effective Now) + Publish to Menus & Mobile BFF
        WF->>DB: Trigger Kitchen KOT Delta & Notify Vendor Dispatch
        WF->>DB: Append Audit Trail Entry
    else Rejected / Rework
        CA->>WF: Reject with Notes
        WF->>VK: Re-open Revision Task (SLA Continues)
    end
```

### Workflow 3 — Enterprise ITSM Incident Lifecycle & SLA State Machine (`ITS-01` + `ITS-03`)

```mermaid
stateDiagram-v2
    [*] --> New: Portal / Email / Escalated Food Complaint
    New --> Assigned: Auto-Route by Category + Location + Assignment Group
    Assigned --> InProgress: Support Engineer Accepts
    InProgress --> OnHold_Customer: Awaiting Requester Info (SLA Paused)
    OnHold_Customer --> InProgress: Requester Replies (SLA Resumed)
    InProgress --> OnHold_Vendor: Awaiting External Vendor / Third-Party (SLA Paused)
    OnHold_Vendor --> InProgress: Vendor Update Received
    InProgress --> Resolved: Fix Applied + Resolution Notes Logged (SLA Stopped)
    Resolved --> InProgress: Reopened Within 72h by Requester
    Resolved --> Closed: Auto-Close After 72h or User Confirmed
    Closed --> [*]
```

**Priority & SLA Matrix (Default Configurable Policy):**

| Impact \ Urgency | Critical (1) | High (2) | Medium (3) | Low (4) |
| :--- | :--- | :--- | :--- | :--- |
| **Enterprise / Multi-Building Outage (1)** | **P1:** Resp 15m / Res 4h (24×7) | **P2:** Resp 30m / Res 8h | **P3:** Resp 2h / Res 24h | **P4:** Resp 4h / Res 48h |
| **Department / Single Cafeteria (2)** | **P2:** Resp 30m / Res 8h | **P2:** Resp 1h / Res 12h | **P3:** Resp 4h / Res 36h | **P4:** Resp 8h / Res 72h |
| **Individual User (3)** | **P3:** Resp 2h / Res 24h | **P3:** Resp 4h / Res 36h | **P4:** Resp 8h / Res 5d | **P4:** Resp 12h / Res 7d |

### Workflow 4 — Vendor KYB Onboarding & Procure-to-Pay 3-Way Match (`VND-01`, `VND-09`, `VND-10`, `VND-13`)

1. **Vendor KYB Onboarding:** `Draft` -> `Submitted Docs (PAN, GSTIN, FSSAI, Bank)` -> `Parallel Verification (Ops Site Audit + Legal/Compliance FSSAI Check + Finance Tax/Bank Verify)` -> `Approved Vendor Entity` -> `Contract Assignment Enabled`.
2. **Procurement 3-Way Match:**
   - Approved Combined Menu generates `Material Indent` -> `Purchase Order (PO)` approved via tier threshold (`< ₹25k Ops Mgr`, `₹25k–₹2L Procurement Head`, `> ₹2L Director`).
   - Delivery arrives at kitchen dock -> Storekeeper records `GRN` (accepted qty, damaged/rejected qty, chiller arrival temp, batch/expiry date).
   - Vendor Finance attaches Supplier Tax Invoice -> Automated 3-Way Match checks `Invoice.Qty <= GRN.Accepted_Qty` and `|Invoice.Unit_Price - PO.Unit_Price| <= contract_tolerance` -> Only matched bills enter AP Payment Queue; mismatches auto-raise `Dispute Work Item`.

### Workflow 5 — Production Release & Deployment CAB Governance (`DEV-02` <-> `ITS-04` <-> `DEV-03`)

1. Developer merges PR to `main` on GitHub/GitLab -> Webhook triggers CI build, unit tests, SAST, dependency/SBOM scan (`DEV-02`).
2. Staging deploy succeeds and automated E2E + RLS tests pass.
3. Promoting to `Production` creates a `Change Request (NORMAL)` in `ITS-04` automatically populated with PR list, commit SHAs, test/scan summary, and impacted services.
4. Separation-of-duties check blocks the PR author from self-approving Prod CAB; Engineering Lead / Release Manager approves inside INhouseFM.
5. Approval fires signed webhook / manual release token to GitHub Actions deployment gate; completion/failure webhook updates Deployment Audit Log (`DEV-03`) and binds production incidents within the release window directly to that deploy SHA for instant rollback context.
