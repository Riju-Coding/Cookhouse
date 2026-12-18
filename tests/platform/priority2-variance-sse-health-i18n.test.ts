import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { setStockClockForTest } from "@/src/modules/vendor-erp/stock-change-audit.service";
import { closeDbPools, resetTestDatabase, resolvePgSslConfig } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { createPhase3Doc } from "@/src/modules/client-meal/legacy-phase3.service";
import { addLegacyIssuesBatch, createLegacyIngredient } from "@/src/modules/vendor-erp/legacy-erp-stock.service";
import { computeDispatchStockVariance } from "@/src/modules/vendor-erp/dispatch-variance.service";
import { publishLiveEvent, subscribeLiveEvents, type LiveEventPayload } from "@/src/core/realtime/event-bus";
import {
  calculateRegionTax,
  formatDateKeyInZone,
  formatMoney,
  resolveSiteLocaleConfig,
} from "@/lib/i18n/locale-config";

const vendorCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_vendor_p2b",
  email: "ops@cookhouse.in",
  userType: "vendor_staff",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: [],
  permissions: new Set([
    "stock.opening:edit",
    "stock.purchase:create",
    "stock.purchase:edit",
    "stock.purchase:delete",
    "stock.issue:create",
    "stock.issue:edit",
    "stock.issue:delete",
    "stock.ledger:view",
    "stock.department:manage",
  ]),
};

const companyCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_comp_p2b",
  email: "client@corp.in",
  userType: "company_user",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "",
  companyIds: ["comp_1"],
};

const employeeCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_emp_p2b",
  email: "staff@cookhouse.in",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: ["comp_1"],
};

describe("Priority 2 — Dispatch Stock Variance, Live SSE Bus, DB SSL & i18n Foundation", () => {
  beforeAll(async () => {
    // Fixed test dates: pin "today" so they stay inside the open (no approval needed) window.
    setStockClockForTest("2026-12-16");
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
  });

  afterAll(async () => {
    setStockClockForTest(null);
    await closeDbPools();
  });

  it("resolves Cloud SQL SSL/TLS and Unix socket rules accurately", () => {
    expect(resolvePgSslConfig("postgresql://u:p@35.1.2.3:5432/db?sslmode=require", "auto", false)).toEqual({
      rejectUnauthorized: false,
    });
    expect(resolvePgSslConfig("postgresql://u:p@35.1.2.3:5432/db?sslmode=disable", "auto", true)).toBe(false);
    expect(
      resolvePgSslConfig("postgresql://u:p@localhost/db?host=/cloudsql/proj:asia-south1:pg", "true", true)
    ).toBeUndefined();
  });

  it("explodes dailyDispatch through recipe BOM, computes kitchen variance, and commits idempotent consumptions", async () => {
    const dal = await createLegacyIngredient(vendorCaller, {
      name: "Toor Dal Unpolished",
      price: 150,
      rate: 150,
      u1: "Kg",
    });
    const ghee = await createLegacyIngredient(vendorCaller, {
      name: "Pure Desi Ghee",
      price: 600,
      rate: 600,
      u1: "Kg",
    });

    await withSystemTx(async (tx) => {
      await tx.query(
        `INSERT INTO erp_catalog.legacy_recipes (source_collection, legacy_fs_id, name, ingredients, payload)
         VALUES ('recipeMaster', 'rec_dal_var', 'Dal Tadka', $1::jsonb, $2::jsonb)`,
        [
          JSON.stringify([
            { ingredientId: dal.id, ingredientName: dal.name, quantity: 8, unit: "Kg" },
            { ingredientId: ghee.id, ingredientName: ghee.name, quantity: 2, unit: "Kg" },
          ]),
          JSON.stringify({ name: "Dal Tadka", menuItemId: "mi_dal_var" }),
        ]
      );
    });

    // Save dispatch doc for 2026-12-16: 20 kg of Dal Tadka (= 2x recipe batch => 16kg Dal, 4kg Ghee theoretical)
    await createPhase3Doc(
      vendorCaller,
      "dailyDispatch",
      {
        date: "2026-12-16",
        companies: [
          {
            companyId: "comp_1",
            companyName: "Infosys",
            items: [{ menuItemId: "mi_dal_var", recipeId: "rec_dal_var", name: "Dal Tadka", quantity: 20 }],
          },
        ],
      },
      "2026-12-16"
    );

    // Record actual store issues: 18kg Dal (over-issued +2kg), only 4kg Ghee (matched)
    await addLegacyIssuesBatch(vendorCaller, [
      {
        id: "iss_dal_1",
        date: "2026-12-16",
        ingredientId: dal.id,
        ingredientName: dal.name,
        qty: 18,
        unit: "Kg",
        rate: 150,
        amount: 2700,
        companyId: "comp_1",
        targetType: "vendor_department",
        issueCategory: "Ad-hoc Kitchen",
      },
      {
        id: "iss_ghee_1",
        date: "2026-12-16",
        ingredientId: ghee.id,
        ingredientName: ghee.name,
        qty: 4,
        unit: "Kg",
        rate: 600,
        amount: 2400,
        companyId: "comp_1",
        targetType: "vendor_department",
        issueCategory: "Ad-hoc Kitchen",
      },
    ]);

    // RBAC: callers without stock permissions are denied reads and commits
    await expect(
      computeDispatchStockVariance(employeeCaller, { fromDate: "2026-12-16" })
    ).rejects.toThrow("stock.ledger:view");

    await expect(
      computeDispatchStockVariance(companyCaller, { fromDate: "2026-12-16", commitConsumption: true })
    ).rejects.toThrow("stock.issue:create");

    const report = await computeDispatchStockVariance(vendorCaller, {
      fromDate: "2026-12-16",
      toDate: "2026-12-16",
      commitConsumption: true,
    });

    expect(report.dispatchDocsCount).toBe(1);
    const dalRow = report.rows.find((r) => r.ingredientId === dal.id)!;
    const gheeRow = report.rows.find((r) => r.ingredientId === ghee.id)!;

    expect(dalRow.theoreticalQty).toBe(16);
    expect(dalRow.actualIssuedQty).toBe(18);
    expect(dalRow.varianceQty).toBe(2);
    expect(dalRow.varianceAmount).toBe(300);
    expect(dalRow.status).toBe("over_issued");

    expect(gheeRow.theoreticalQty).toBe(4);
    expect(gheeRow.actualIssuedQty).toBe(4);
    expect(gheeRow.status).toBe("matched");

    expect(report.totals.theoreticalAmount).toBe(4800);
    expect(report.totals.actualIssuedAmount).toBe(5100);
    expect(report.totals.varianceAmount).toBe(300);
    expect(report.committedConsumptions?.count).toBe(2);

    // Re-running commitConsumption stays idempotent (upsert on deterministic ID)
    const rerun = await computeDispatchStockVariance(vendorCaller, {
      fromDate: "2026-12-16",
      commitConsumption: true,
    });
    expect(rerun.committedConsumptions?.ids).toEqual(report.committedConsumptions?.ids);
  });

  it("delivers real-time SSE bus events across subscribers cleanly", async () => {
    const received: LiveEventPayload[] = [];
    const unsub = await subscribeLiveEvents((ev) => received.push(ev));

    await publishLiveEvent({
      topic: "ticket",
      action: "created",
      entityId: "tkt_900",
      companyId: "comp_1",
      summary: "New Priority Feedback",
    });
    unsub();

    expect(received).toHaveLength(1);
    expect(received[0].topic).toBe("ticket");
    expect(received[0].entityId).toBe("tkt_900");
  });

  it("formats international currencies, timezones & regional GST/VAT taxes accurately", () => {
    const uae = resolveSiteLocaleConfig({ regionPreset: "AE" });
    expect(uae.currency).toBe("AED");
    expect(uae.timeZone).toBe("Asia/Dubai");

    const indiaTax = calculateRegionTax(1000, 5, { regionPreset: "IN" });
    expect(indiaTax.taxAmount).toBe(50);
    expect(indiaTax.components).toEqual([
      { label: "CGST", ratePct: 2.5, amount: 25 },
      { label: "SGST", ratePct: 2.5, amount: 25 },
    ]);

    const uaeTax = calculateRegionTax(1000, undefined, uae);
    expect(uaeTax.regime).toBe("VAT");
    expect(uaeTax.taxAmount).toBe(50);
    expect(uaeTax.total).toBe(1050);

    expect(formatMoney(1250.5, { regionPreset: "GB" })).toContain("1,250.50");
    expect(formatDateKeyInZone("2026-12-16T22:00:00.000Z", "Asia/Kolkata")).toBe("2026-12-17");
    expect(formatDateKeyInZone("2026-12-16T22:00:00.000Z", "America/New_York")).toBe("2026-12-16");
  });
});
