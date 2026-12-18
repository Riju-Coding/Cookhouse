import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SendMailOptions } from "nodemailer";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { ensureSystemRolesSeeded, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import { createUserAccount, grantOrgMembership } from "@/src/core/iam/auth.service";
import { SYSTEM_PERMISSION_SETS } from "@/src/core/iam/permission-catalog";
import { setMailTransportForTest } from "@/src/core/notify/mail.service";
import {
  addLegacyIssuesBatch,
  addLegacyPurchasesBatch,
  deleteLegacyIssue,
  updateLegacyIssue,
  updateLegacyOpeningSnapshot,
  updateLegacyPurchase,
  upsertLegacyOpeningSnapshots,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";
import {
  approveStockChangeRequest,
  cancelStockChangeRequest,
  getStockReviewSummary,
  listStockChangeRequests,
  listStockChangesForIngredient,
  listStockChangesForReview,
  listStockEntryHistory,
  markStockChangesReviewed,
  rejectStockChangeRequest,
  setStockClockForTest,
  stockApprovalCutoff,
  stockApproverEmails,
} from "@/src/modules/vendor-erp/stock-change-audit.service";
import { buildItemTrail, classifyIssue } from "@/lib/stock-trail";
import { computeStockLedger, type StockIssueEntry } from "@/lib/stock-management";

const TODAY = "2026-12-18";
const YESTERDAY = "2026-12-17";
const OLD = "2026-12-10";

function caller(email: string, permissions: string[], extra: Partial<LegacyCallerContext> = {}): LegacyCallerContext {
  return {
    coreUserId: null,
    legacyUserId: `fs_${email}`,
    email,
    userType: "vendor_staff",
    isSuperAdmin: false,
    isAdminManager: false,
    vendorId: "vnd_1",
    companyIds: [],
    permissions: new Set(permissions),
    ...extra,
  };
}

// Ranjeet's role: full stock control, but no stock.change:approve.
const ranjeet = caller("ranjeet@audit.test", SYSTEM_PERMISSION_SETS.stock_controller.permissions);
const superAdmin = caller("it-team@audit.test", [], { isSuperAdmin: true, userType: "super_admin" });
const viewer = caller("viewer@audit.test", SYSTEM_PERMISSION_SETS.stock_viewer.permissions);

const issue = (id: string, date: string, qty: number, extra: Partial<StockIssueEntry> = {}) => ({
  id,
  date,
  ingredientId: "ing_paneer",
  ingredientName: "Paneer",
  unit: "Kg",
  qty,
  rate: 320,
  amount: qty * 320,
  targetType: "vendor_department",
  issueCategory: "Ad-hoc Kitchen",
  departmentName: "Bakery Kitchen",
  issuedTo: "Bakery Kitchen",
  reason: "Daily issue",
  ...extra,
});

const purchase = (id: string, date: string, qty: number) => ({
  id,
  date,
  ingredientId: "ing_paneer",
  ingredientName: "Paneer",
  unit: "Kg",
  qty,
  rate: 320,
  amount: qty * 320,
  supplierName: "Amul Dairy",
});

type Sent = SendMailOptions;
const sent: Sent[] = [];

async function changesOf(kind: string, id: string) {
  return listStockEntryHistory(superAdmin, kind, id);
}

describe("Stock change audit: change log, back-date approval, alerts (ENG-0022)", () => {
  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    process.env.INHOUSE_SMTP_HOST = "smtp.audit.test";
    process.env.INHOUSE_SMTP_PORT = "587";
    process.env.INHOUSE_SMTP_FROM = "Cookhouse <no-reply@audit.test>";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();
    setStockClockForTest(TODAY);
    setMailTransportForTest(async (_server, msg) => {
      sent.push(msg);
      return { messageId: `<${sent.length}@audit.test>` };
    });
  });

  beforeEach(() => {
    sent.length = 0;
  });

  afterAll(async () => {
    setStockClockForTest(null);
    setMailTransportForTest(null);
    for (const k of ["INHOUSE_SMTP_HOST", "INHOUSE_SMTP_PORT", "INHOUSE_SMTP_FROM"]) delete process.env[k];
    resetEnvCacheForTest();
    await closeDbPools();
  });

  it("today and yesterday stay open; anything older needs an approver", () => {
    expect(stockApprovalCutoff(TODAY)).toBe(YESTERDAY);
  });

  it("records every add, edit and delete of today's entries with who did it; identical rewrites leave no row", async () => {
    await addLegacyIssuesBatch(ranjeet, [issue("iss_today", TODAY, 5)]);
    await updateLegacyIssue(ranjeet, "iss_today", { qty: 4, amount: 1280 });
    // Re-importing the same row changes nothing and records nothing.
    await updateLegacyIssue(ranjeet, "iss_today", { qty: 4, amount: 1280 });
    await deleteLegacyIssue(ranjeet, "iss_today");

    const log = await changesOf("issue", "iss_today");
    expect(log.map((c) => c.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    expect(log.every((c) => c.changedByLabel === "ranjeet@audit.test" && c.source === "screen")).toBe(true);
    expect(log.every((c) => c.reviewStatus === "NOT_NEEDED")).toBe(true);
    expect(log[1]).toMatchObject({ qtyBefore: 5, qtyAfter: 4, backdated: false });
    expect(log[1].changedFields).toEqual(expect.arrayContaining(["qty", "amount"]));
    expect(log[2].before).toMatchObject({ qty: 4, department_name: "Bakery Kitchen" });
    expect(log[2].after).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("editing yesterday's entry needs a reason, is applied, flagged for review and emailed to approvers", async () => {
    await addLegacyIssuesBatch(ranjeet, [issue("iss_yday", YESTERDAY, 6)]);
    expect(sent).toHaveLength(0); // a new entry dated yesterday is normal work

    await expect(updateLegacyIssue(ranjeet, "iss_yday", { qty: 2 })).rejects.toMatchObject({ code: "REASON_REQUIRED" });

    const res = await updateLegacyIssue(ranjeet, "iss_yday", { qty: 2, amount: 640 }, { reason: "Slip said 2 kg" });
    expect(res).toMatchObject({ applied: true, flaggedForReview: 1 });

    const [, edit] = await changesOf("issue", "iss_yday");
    expect(edit).toMatchObject({ action: "UPDATE", reviewStatus: "PENDING", backdated: true, reason: "Slip said 2 kg", qtyBefore: 6, qtyAfter: 2 });

    expect(sent).toHaveLength(1);
    expect(String(sent[0].subject)).toContain("ranjeet@audit.test");
    expect(sent[0].to).toEqual(expect.arrayContaining(["it-team@cookhouse.in"]));
    expect(String(sent[0].html)).toContain("Slip said 2 kg");

    const delivery = await withSystemTx((tx) =>
      tx.query("SELECT purpose, status FROM core_platform.mail_deliveries ORDER BY created_at DESC LIMIT 1")
    );
    expect(delivery.rows[0]).toEqual({ purpose: "stock_change_alert", status: "SENT" });
  });

  it("a change older than yesterday is not applied: it becomes a change request until approved", async () => {
    // Seed an old entry as the super admin (approvers may change old dates directly).
    await addLegacyIssuesBatch(superAdmin, [issue("iss_old", OLD, 3)]);
    sent.length = 0;

    await expect(updateLegacyIssue(ranjeet, "iss_old", { qty: 1 })).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    const res = await updateLegacyIssue(ranjeet, "iss_old", { qty: 1, amount: 320 }, { reason: "Bakery returned 2 kg" });
    expect(res.applied).toBe(false);
    expect(res.pendingRequest?.requestNo).toMatch(/^SCR-\d{4}$/);
    expect(res.pendingRequest?.summary).toContain("qty 3 → 1");

    // Nothing changed yet.
    const row = await withSystemTx((tx) => tx.query("SELECT qty FROM erp_supply.legacy_stock_issues WHERE legacy_fs_id = 'iss_old'"));
    expect(Number(row.rows[0].qty)).toBe(3);
    expect(sent).toHaveLength(1);
    expect(String(sent[0].subject)).toContain("Approval needed");

    // Ranjeet sees his own request; a viewer sees none of his.
    const mine = await listStockChangeRequests(ranjeet);
    expect(mine.find((r) => r.id === res.pendingRequest!.id)).toMatchObject({ status: "PENDING", mine: true });
    expect(await listStockChangeRequests(viewer)).toHaveLength(0);

    // Ranjeet cannot approve his own request.
    await expect(approveStockChangeRequest(ranjeet, res.pendingRequest!.id)).rejects.toThrow("stock.change:approve");

    sent.length = 0;
    const approved = await approveStockChangeRequest(superAdmin, res.pendingRequest!.id, "OK, slip checked");
    expect(approved.status).toBe("APPROVED");
    const after = await withSystemTx((tx) => tx.query("SELECT qty FROM erp_supply.legacy_stock_issues WHERE legacy_fs_id = 'iss_old'"));
    expect(Number(after.rows[0].qty)).toBe(1);

    const log = await changesOf("issue", "iss_old");
    const applied = log[log.length - 1];
    expect(applied).toMatchObject({
      action: "UPDATE",
      source: "approval",
      reviewStatus: "NOT_NEEDED",
      changeRequestId: res.pendingRequest!.id,
      changedByLabel: "it-team@audit.test",
    });
    expect(applied.reason).toContain("Bakery returned 2 kg");
    // The requester is told.
    expect(sent.some((m) => JSON.stringify(m.to).includes("ranjeet@audit.test") && String(m.subject).includes("approved"))).toBe(true);

    await expect(approveStockChangeRequest(superAdmin, res.pendingRequest!.id)).rejects.toThrow(/already approved/);
  });

  it("a whole import with an old date is held as one request; new entries dated yesterday go straight in", async () => {
    const ok = await addLegacyPurchasesBatch(ranjeet, [purchase("pur_y1", YESTERDAY, 10)]);
    expect(ok).toMatchObject({ applied: true, count: 1 });

    await expect(
      addLegacyPurchasesBatch(ranjeet, [purchase("pur_mix1", YESTERDAY, 4), purchase("pur_mix2", OLD, 8)], { source: "import" })
    ).rejects.toMatchObject({ code: "REASON_REQUIRED" });

    const held = await addLegacyPurchasesBatch(
      ranjeet,
      [purchase("pur_mix1", YESTERDAY, 4), purchase("pur_mix2", OLD, 8)],
      { source: "import", reason: "Missed bills from 10 Dec" }
    );
    expect(held.applied).toBe(false);
    const rows = await withSystemTx((tx) =>
      tx.query("SELECT legacy_fs_id FROM erp_supply.legacy_stock_purchases WHERE legacy_fs_id LIKE 'pur_mix%'")
    );
    expect(rows.rows).toHaveLength(0);

    await rejectStockChangeRequest(superAdmin, held.pendingRequest!.id, "Send the bills first").then((r) =>
      expect(r).toMatchObject({ status: "REJECTED", decisionNote: "Send the bills first" })
    );
    await expect(rejectStockChangeRequest(superAdmin, held.pendingRequest!.id, "again")).rejects.toThrow();
  });

  it("rejecting needs a note; the requester can withdraw a pending request", async () => {
    const res = await upsertLegacyOpeningSnapshots(
      ranjeet,
      [{ effectiveDate: OLD, ingredientId: "ing_paneer", ingredientName: "Paneer", openingQty: 50, unit: "Kg", rate: 320 }],
      { reason: "Opening was missed" }
    );
    expect(res.applied).toBe(false);
    await expect(rejectStockChangeRequest(superAdmin, res.pendingRequest!.id, " ")).rejects.toThrow(/why/);
    await expect(cancelStockChangeRequest(viewer, res.pendingRequest!.id)).rejects.toThrow();
    const withdrawn = await cancelStockChangeRequest(ranjeet, res.pendingRequest!.id);
    expect(withdrawn.status).toBe("CANCELLED");
  });

  it("refuses to approve a request whose entry changed after it was filed", async () => {
    await addLegacyIssuesBatch(superAdmin, [issue("iss_stale", OLD, 9)]);
    const res = await updateLegacyIssue(ranjeet, "iss_stale", { qty: 7 }, { reason: "Wrong slip" });
    await updateLegacyIssue(superAdmin, "iss_stale", { qty: 8 });
    await expect(approveStockChangeRequest(superAdmin, res.pendingRequest!.id)).rejects.toMatchObject({ code: "REQUEST_STALE" });
    const row = await withSystemTx((tx) => tx.query("SELECT qty FROM erp_supply.legacy_stock_issues WHERE legacy_fs_id = 'iss_stale'"));
    expect(Number(row.rows[0].qty)).toBe(8);
  });

  it("approvers change old entries directly; their changes are logged but not flagged", async () => {
    await upsertLegacyOpeningSnapshots(superAdmin, [
      { effectiveDate: "2026-12-01", ingredientId: "ing_paneer", ingredientName: "Paneer", openingQty: 40, unit: "Kg", rate: 320 },
    ]);
    const res = await updateLegacyOpeningSnapshot(superAdmin, "2026-12-01__ing_paneer", { openingQty: 42 });
    expect(res).toMatchObject({ applied: true, flaggedForReview: 0 });
    const log = await changesOf("opening", "2026-12-01__ing_paneer");
    expect(log.map((c) => [c.action, c.reviewStatus])).toEqual([
      ["INSERT", "NOT_NEEDED"],
      ["UPDATE", "NOT_NEEDED"],
    ]);
    expect(log[1]).toMatchObject({ qtyBefore: 40, qtyAfter: 42 });
  });

  it("changes made outside the app are still recorded and flagged when back-dated", async () => {
    await withSystemTx((tx) =>
      tx.query("UPDATE erp_supply.legacy_stock_purchases SET qty = 99 WHERE legacy_fs_id = 'pur_y1'")
    );
    const log = await changesOf("purchase", "pur_y1");
    expect(log[log.length - 1]).toMatchObject({
      action: "UPDATE",
      source: "outside_app",
      changedByLabel: null,
      reviewStatus: "PENDING",
      qtyBefore: 10,
      qtyAfter: 99,
    });
  });

  it("the change log cannot be deleted or rewritten, only reviewed", async () => {
    await expect(withSystemTx((tx) => tx.query("DELETE FROM erp_supply.stock_entry_changes"))).rejects.toThrow(/cannot be deleted/);
    await expect(withSystemTx((tx) => tx.query("TRUNCATE erp_supply.stock_entry_changes"))).rejects.toThrow(/cannot be deleted/);
    await expect(
      withSystemTx((tx) => tx.query("UPDATE erp_supply.stock_entry_changes SET qty_after = 0, reason = 'hidden'"))
    ).rejects.toThrow(/Only the review/);
  });

  it("approvers review flagged changes; others cannot open the review list", async () => {
    await expect(listStockChangesForReview(ranjeet)).rejects.toThrow("stock.change:approve");
    const queue = await listStockChangesForReview(superAdmin);
    expect(queue.length).toBeGreaterThanOrEqual(2);
    expect(queue.every((c) => c.reviewStatus === "PENDING")).toBe(true);

    const summaryBefore = await getStockReviewSummary(superAdmin);
    expect(summaryBefore).toMatchObject({ isApprover: true, today: TODAY, cutoff: YESTERDAY });
    expect(summaryBefore.pendingReview).toBe(queue.length);
    expect(await getStockReviewSummary(ranjeet)).toMatchObject({ isApprover: false, pendingReview: 0 });

    await expect(markStockChangesReviewed(ranjeet, [queue[0].id])).rejects.toThrow("stock.change:approve");
    const done = await markStockChangesReviewed(superAdmin, queue.map((c) => c.id), "Checked with Ranjeet");
    expect(done.reviewed).toBe(queue.length);
    const reviewed = await listStockChangesForReview(superAdmin, { status: "REVIEWED" });
    expect(reviewed[0]).toMatchObject({ reviewStatus: "REVIEWED", reviewedBy: "it-team@audit.test", reviewNote: "Checked with Ranjeet" });
  });

  it("an item's changes can be listed for a date range, including moved dates", async () => {
    await addLegacyIssuesBatch(ranjeet, [issue("iss_move", TODAY, 2)]);
    await updateLegacyIssue(ranjeet, "iss_move", { date: YESTERDAY }, { reason: "Entered on the wrong day" });
    const changes = await listStockChangesForIngredient(viewer, "ing_paneer", { from: TODAY, to: TODAY });
    const moved = changes.find((c) => c.entryId === "iss_move" && c.action === "UPDATE");
    expect(moved).toMatchObject({ oldEntryDate: TODAY, entryDate: YESTERDAY, reviewStatus: "PENDING" });
  });

  it("stock.change:approve holders (vendor owner) get the alerts; store roles do not", async () => {
    const vendor = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Cookhouse",
      displayName: "Cookhouse",
      slug: "audit-cookhouse",
    });
    const owner = await createUserAccount({ email: "owner@audit.test", fullName: "Owner", password: "Saffron-Kitchen-48-Store" });
    const controller = await createUserAccount({ email: "controller@audit.test", fullName: "Controller", password: "Saffron-Kitchen-48-Store" });
    await grantOrgMembership(null, { userId: owner.id, tenantId: vendor.id, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: controller.id, tenantId: vendor.id, roleSlugs: ["vendor_stock_controller"] });

    const emails = await withSystemTx((tx) => stockApproverEmails(tx));
    expect(emails).toContain("owner@audit.test");
    expect(emails).toContain("it-team@cookhouse.in");
    expect(emails).not.toContain("controller@audit.test");
  });
});

describe("Item trail: opening → purchases → issues by source → closing", () => {
  const snapshots = [
    { id: "2026-12-01__ing_paneer", effectiveDate: "2026-12-01", ingredientId: "ing_paneer", ingredientName: "Paneer", openingQty: 20, unit: "Kg", rate: 300, openingAmount: 6000, source: "manual" as const },
    { id: "2026-12-15__ing_paneer", effectiveDate: "2026-12-15", ingredientId: "ing_paneer", ingredientName: "Paneer", openingQty: 7, unit: "Kg", rate: 300, openingAmount: 2100, source: "manual" as const },
  ];
  const purchases = [
    { id: "p1", date: "2026-12-03", ingredientId: "ing_paneer", ingredientName: "Paneer", unit: "Kg", qty: 10, rate: 300, amount: 3000, supplierName: "Amul Dairy", source: "manual" },
    { id: "p2", date: "2026-12-10", ingredientId: "ing_paneer", ingredientName: "Paneer", unit: "Kg", qty: 5, rate: 300, amount: 1500, supplierName: "Amul Dairy", source: "manual" },
  ] as any[];
  const base = { ingredientId: "ing_paneer", ingredientName: "Paneer", unit: "Kg", rate: 300, reason: "" };
  const issues = [
    { ...base, id: "i1", date: "2026-12-02", qty: 3, amount: 900, targetType: "meal_service", issueCategory: "Ad-hoc Kitchen", serviceName: "Lunch", issuedTo: "Lunch" },
    { ...base, id: "i2", date: "2026-12-10", qty: 2, amount: 600, targetType: "vendor_department", issueCategory: "Ad-hoc Kitchen", departmentName: "Bakery Kitchen", issuedTo: "Bakery Kitchen" },
    { ...base, id: "i3", date: "2026-12-10", qty: 1, amount: 300, targetType: "vendor_department", issueCategory: "Ad-hoc Kitchen", departmentName: "Sweet Kitchen", issuedTo: "Sweet Kitchen" },
    { ...base, id: "i4", date: "2026-12-11", qty: 4, amount: 1200, targetType: "client_site", issueCategory: "Transfer Out", companyName: "Food Sauda", issuedTo: "Food Sauda" },
    { ...base, id: "i5", date: "2026-12-11", qty: 1.5, amount: 450, targetType: "client_site", issueCategory: "Transfer Out", companyName: "SBI", issuedTo: "SBI" },
    { ...base, id: "i6", date: "2026-12-12", qty: 0.5, amount: 150, targetType: "vendor_department", issueCategory: "Staff / Internal", departmentName: "Anita mam", issuedTo: "Anita mam" },
    { ...base, id: "i7", date: "2026-12-12", qty: 0.25, amount: 75, targetType: "vendor_department", issueCategory: "Wastage / Spoilage", departmentName: "Main Kitchen", issuedTo: "Main Kitchen" },
  ] as StockIssueEntry[];

  it("classifies issues into kitchen meals, departments, personal, sister concerns/companies and wastage", () => {
    expect(issues.map((i) => classifyIssue(i).group)).toEqual([
      "kitchen_meals",
      "department",
      "department",
      "client",
      "client",
      "personal",
      "wastage",
    ]);
  });

  it("its closing equals the ledger closing for the same period", () => {
    for (const [fromDate, toDate] of [
      ["2026-12-01", "2026-12-10"],
      ["2026-12-05", "2026-12-12"],
      ["2026-12-10", "2026-12-10"],
      ["2026-12-01", "2026-12-31"],
    ]) {
      const trail = buildItemTrail({ ingredientId: "ing_paneer", fromDate, toDate, snapshots, purchases, consumptions: [], issues });
      const ledger = computeStockLedger({
        ingredients: [{ id: "ing_paneer", name: "Paneer", u1: "Kg" } as any],
        templates: [],
        suppliers: [],
        storeAliasesByMaster: {},
        sqlAliasesByMaster: {},
        snapshots,
        purchases,
        consumptions: [],
        issues,
        fromDate,
        toDate,
      });
      const row = ledger.rows.find((r) => r.ingredientId === "ing_paneer")!;
      expect(trail.closingQty, `${fromDate}..${toDate}`).toBeCloseTo(row.closingQty, 3);
      expect(trail.periodOpeningQty, `${fromDate}..${toDate}`).toBeCloseTo(row.openingQty, 3);
    }
  });

  it("shows the days before the period that make its opening, and openings it does not use", () => {
    const trail = buildItemTrail({ ingredientId: "ing_paneer", fromDate: "2026-12-10", toDate: "2026-12-31", snapshots, purchases, consumptions: [], issues });
    expect(trail.anchor?.effectiveDate).toBe("2026-12-01");
    expect(trail.days.filter((d) => d.beforePeriod).map((d) => d.date)).toEqual(["2026-12-02", "2026-12-03"]);
    expect(trail.periodOpeningQty).toBe(27); // 20 - 3 + 10
    expect(trail.unusedOpenings.map((s) => s.effectiveDate)).toEqual(["2026-12-15"]);
    const tenth = trail.days.find((d) => d.date === "2026-12-10")!;
    expect(tenth).toMatchObject({ inQty: 5, outQty: 3, closingQty: 29 });
    const labels = trail.sources.map((s) => `${s.group}:${s.label}`);
    expect(labels).toEqual(expect.arrayContaining(["client:Food Sauda", "client:SBI", "personal:Anita mam", "department:Bakery Kitchen"]));
    expect(trail.sources[0].group).toBe("purchase");
  });
});
