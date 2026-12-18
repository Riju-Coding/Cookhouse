# Stock change audit (ENG-0022)

This feature records every change to stock entries, holds back-dated changes for approval, and alerts approvers.

## What is recorded

Database triggers (migration `0031_stock_change_audit.sql`) write a row to `erp_supply.stock_entry_changes` for every insert, edit and delete on these four tables:

- opening snapshots;
- purchases;
- consumptions;
- issues.

Each row keeps:

- the before and after values, and the fields that changed;
- who made the change, the reason, and the source: the stock screen, an Excel import, an approved request, or outside the app;
- whether the change was back-dated, and its review status.

Writing an identical row again records nothing. The log is append-only: the triggers refuse deletes, truncates and edits, except to the review columns.

Changes made directly in SQL are still recorded, with source `outside_app` and no user.

## Back-date rules (Asia/Kolkata dates)

| Change | Without `stock.change:approve` (for example the Stock Controller) | With `stock.change:approve` |
|---|---|---|
| New entry dated today or yesterday | Applied | Applied |
| Edit or delete of an entry dated today | Applied | Applied |
| Edit or delete of an entry dated yesterday | Applied. A reason is required. The change is flagged for review and emailed to the approvers. | Applied, not flagged |
| Any change that touches a date before yesterday | Not applied. A reason is required, and the whole write becomes one change request (SCR-0001, ...) that is emailed to the approvers. | Applied, not flagged |

An approved request is applied as the approver, with source `approval`. The requester gets an email when the request is approved or rejected.

An approver cannot approve a request if any of its entries changed after the request was filed. The error code is `REQUEST_STALE`; reject the request and file a new one.

## Who approves

- Super admins.
- Holders of `stock.change:approve`. The vendor owner role gets it through the permission set "Stock: Change Approver" (`stock_approver`). The set can also be granted to a person from the access screens.

Alert emails go to every approver. They are sent through the Mail Servers setup and logged with these purposes:

- `stock_change_alert`;
- `stock_change_request`;
- `stock_change_decision`.

## Screens

- **Closing Stock → click an item: item trail.** It shows:
  - the opening entry the period starts from;
  - the days between that entry and the period start;
  - each day's purchases and issues, grouped by source (kitchen meals, departments, personal/staff, sister concerns and companies, wastage), with a running closing;
  - totals for the period by source;
  - opening entries in the period that are not used.

  From the trail you can edit or delete any entry (a reason is required for dates before today) and see each entry's change history. The trail's closing always matches the ledger.
- **Changes to review tab:**
  - Change requests: approvers approve or reject them (rejecting needs a note), and requesters can withdraw their own.
  - Back-dated changes (approvers only): changes that were applied but flagged. Approvers mark them as reviewed, optionally with a note.

## API

- `GET /api/v1/stock/changes?view=summary|entry|ingredient|review|requests`
- `POST /api/v1/stock/changes` with one of these actions: `REVIEW`, `APPROVE`, `REJECT`, `CANCEL`.
- `POST`, `PATCH` and `DELETE` on `/api/v1/stock/legacy` accept `reason` and `source` in the JSON body. When the write is held for approval, the response is `202` with `applied: false` and `pendingRequest`. A missing reason gives `400` with code `REASON_REQUIRED`.
