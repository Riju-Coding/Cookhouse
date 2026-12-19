import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  buildStockCardModel,
  buildStockCardWorkbook,
  stockCardDestinationFor,
  stockCardFileName,
  stockCardRate,
  stockCardTitle,
  stockCardTotals,
} from "@/src/modules/vendor-erp/stock-daily-card";
import { parseRecipients, parseStockCardRequest } from "@/src/modules/vendor-erp/stock-daily-card.service";

const dal: any = {
  id: "dal",
  name: "Arhar Dal-Serve-30kg-bag",
  templateId: "t_pulses",
  u1: "Kg",
  priceUnit: "Kg",
  priceHistory: [
    { id: "a", effectiveDate: "2026-11-01", price: 4200, unit: "bag", packNetQty: 30, packNetUnit: "Kg", updatedAt: "2026-11-02T10:00:00Z" },
    { id: "b", effectiveDate: "2026-12-15", price: 4500, unit: "bag", packNetQty: 30, packNetUnit: "Kg", updatedAt: "2026-12-14T10:00:00Z" },
  ],
};
const paneer: any = { id: "paneer", name: "Paneer-Fresh", templateId: "t_dairy", u1: "Kg", priceUnit: "Kg", price: 380, updatedAt: "2026-12-01T05:00:00Z" };
const salt: any = { id: "salt", name: "Salt-1kg-pkt", templateId: "t_dry", u1: "Kg" };

const base = {
  ingredients: [dal, paneer, salt],
  templates: [
    { id: "t_pulses", name: "Pulses" },
    { id: "t_dairy", name: "Dairy" },
    { id: "t_dry", name: "Dry store" },
  ] as any[],
  suppliers: [] as any[],
  departments: [{ id: "d1", name: "Sweet Kitchen", sortOrder: 2 }, { id: "d2", name: "Bakery Kitchen", sortOrder: 3 }] as any[],
  snapshots: [
    { effectiveDate: "2026-12-10", ingredientId: "dal", ingredientName: "Arhar Dal", unit: "Kg", openingQty: 100, rate: 140, openingAmount: 14000 },
    { effectiveDate: "2026-12-10", ingredientId: "salt", ingredientName: "Salt", unit: "Kg", openingQty: 20, rate: 22, openingAmount: 440 },
  ] as any[],
  purchases: [
    { id: "p1", date: "2026-12-10", ingredientId: "paneer", ingredientName: "Paneer", unit: "Kg", qty: 40, rate: 370, amount: 14800 },
  ] as any[],
  consumptions: [] as any[],
  issues: [
    { id: "i1", date: "2026-12-10", ingredientId: "dal", unit: "Kg", qty: 10, rate: 0, amount: 0, targetType: "meal_service", serviceName: "Lunch", issueCategory: "Ad-hoc Kitchen", issuedTo: "Lunch", reason: "" },
    { id: "i2", date: "2026-12-10", ingredientId: "dal", unit: "Kg", qty: 4, rate: 0, amount: 0, targetType: "meal_service", serviceName: "Breakfast", issueCategory: "Ad-hoc Kitchen", issuedTo: "Breakfast", reason: "" },
    { id: "i3", date: "2026-12-10", ingredientId: "dal", unit: "Kg", qty: 6, rate: 0, amount: 0, targetType: "client_site", companyName: "Food Sauda", issueCategory: "Transfer Out", issuedTo: "Food Sauda · Main", reason: "" },
    { id: "i4", date: "2026-12-10", ingredientId: "paneer", unit: "Kg", qty: 12, rate: 0, amount: 0, targetType: "vendor_department", departmentName: "Sweet Kitchen", issueCategory: "Department", issuedTo: "Sweet Kitchen", reason: "" },
    { id: "i5", date: "2026-12-11", ingredientId: "paneer", unit: "Kg", qty: 5, rate: 0, amount: 0, targetType: "client_site", companyName: "SBI", issueCategory: "Transfer Out", issuedTo: "SBI · Main", reason: "" },
  ] as any[],
};

describe("stock daily card: rates", () => {
  it("uses the date-wise rate in force, per stock unit, with its period and last change", () => {
    const r = stockCardRate(dal, "2026-12-10");
    expect(r.rate).toBe(140);
    expect(r.warning).toBe(false);
    expect(r.source).toContain("01 Nov 2026 – 14 Dec 2026");
    expect(r.source).toContain("last changed 02 Nov 2026");
    expect(r.source).toContain("per bag");
  });

  it("says 'till now' for the latest rate", () => {
    const r = stockCardRate(dal, "2026-12-16");
    expect(r.rate).toBe(150);
    expect(r.source).toContain("15 Dec 2026 – till now");
  });

  it("falls back to the base rate, then bill / opening rates, and flags them", () => {
    expect(stockCardRate(paneer, "2026-12-10")).toMatchObject({ rate: 380, warning: false });
    expect(stockCardRate(paneer, "2026-12-10").source).toContain("Base rate");
    const fb = stockCardRate(salt, "2026-12-10", { openingRate: 22, openingDate: "2026-12-10" });
    expect(fb).toMatchObject({ rate: 22, warning: true });
    expect(fb.source).toContain("opening stock rate");
    expect(stockCardRate(salt, "2026-12-10")).toMatchObject({ rate: 0, warning: true });
  });

  it("divides a per-pack software rate when bills show stock is counted per litre / piece", () => {
    const oil: any = { id: "oil", name: "Soyabean Oil-15L-tin", priceUnit: "Tin", priceHistory: [{ effectiveDate: "2026-11-01", price: 2275, unit: "Tin" }] };
    const r = stockCardRate(oil, "2026-12-10", { openingRate: 148.47 });
    expect(r.rate).toBeCloseTo(151.6667, 3);
    expect(r.warning).toBe(false);
    expect(r.source).toContain("÷ 15");
    const lassi: any = { id: "l", name: "Lassi-180ml-pcs", priceUnit: "Box", priceHistory: [{ effectiveDate: "2026-11-01", price: 540, unit: "Box" }] };
    expect(stockCardRate(lassi, "2026-12-10", { purchaseRate: 18 }).rate).toBe(18);
    const odd: any = { id: "m", name: "Muffin Cup-500pcs-pkt", priceUnit: "Packet", priceHistory: [{ effectiveDate: "2026-11-01", price: 347, unit: "Packet" }] };
    const flagged = stockCardRate(odd, "2026-12-10", { openingRate: 19 });
    expect(flagged).toMatchObject({ rate: 347, warning: true });
    expect(flagged.source).toContain("check the rate unit");
  });

  it("flags a rate whose unit cannot be matched to the stock unit", () => {
    const odd: any = { id: "x", name: "Odd item", priceUnit: "Pcs", priceHistory: [{ effectiveDate: "2026-12-01", price: 90, unit: "Kg" }] };
    const r = stockCardRate(odd, "2026-12-10");
    expect(r.warning).toBe(true);
    expect(r.source).toContain("check");
  });
});

describe("stock daily card: model", () => {
  it("splits consumption by destination for the chosen day and balances the closing", () => {
    const model = buildStockCardModel({ ...base, fromDate: "2026-12-10", toDate: "2026-12-10" });
    expect(model.destinations.map((d) => d.label)).toEqual(["Breakfast", "Lunch", "Sweet Kitchen", "Food Sauda"]);
    const dalRow = model.rows.find((r) => r.ingredientId === "dal")!;
    expect(dalRow.openingQty).toBe(100);
    expect(dalRow.out["meal:lunch"]).toBe(10);
    expect(dalRow.out["client:food sauda"]).toBe(6);
    expect(dalRow.totalOutQty).toBe(20);
    expect(dalRow.closingQty).toBe(80);
    const paneerRow = model.rows.find((r) => r.ingredientId === "paneer")!;
    expect(paneerRow.closingQty).toBe(28);
    expect(paneerRow.out["client:sbi"]).toBeUndefined();
  });

  it("rolls forward over a range and totals amounts at the software rate", () => {
    const model = buildStockCardModel({ ...base, fromDate: "2026-12-10", toDate: "2026-12-11" });
    expect(model.destinations.some((d) => d.label === "SBI")).toBe(true);
    const paneerRow = model.rows.find((r) => r.ingredientId === "paneer")!;
    expect(paneerRow.closingQty).toBe(23);
    const t = stockCardTotals(model);
    expect(t.items).toBe(3);
    expect(t.closingAmount).toBeCloseTo(80 * 140 + 23 * 380 + 20 * 22, 2);
  });

  it("names columns from the issue target", () => {
    expect(stockCardDestinationFor({ targetType: "manual", issuedTo: "Anita mam · Staff" } as any)).toMatchObject({
      group: "other",
      label: "Anita mam",
    });
  });

  it("titles and file names follow the day or the range", () => {
    expect(stockCardTitle({ fromDate: "2026-12-10", toDate: "2026-12-10" })).toBe("10 Dec 2026 (Thursday)");
    expect(stockCardTitle({ fromDate: "2026-12-10", toDate: "2026-12-16" })).toBe("10 Dec 2026 to 16 Dec 2026");
    expect(stockCardFileName({ fromDate: "2026-12-10", toDate: "2026-12-16" })).toBe("Stock-Card-2026-12-10-to-2026-12-16.xlsx");
  });
});

describe("stock daily card: workbook", () => {
  const load = async (buf: Buffer) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    return wb.getWorksheet("Stock card")!;
  };

  it("both mode: merged day heading, group headers, qty/₹ pairs and rate source", async () => {
    const model = buildStockCardModel({ ...base, fromDate: "2026-12-10", toDate: "2026-12-10" });
    const ws = await load(await buildStockCardWorkbook(model, "both"));
    expect(String(ws.getCell("A1").value)).toContain("Daily Stock Card · 10 Dec 2026 (Thursday)");
    expect(ws.getCell("A1").isMerged).toBe(true);
    expect(ws.getCell(3, 5).value).toBe("Opening");
    expect(ws.getCell(5, 5).value).toBe("Qty");
    expect(ws.getCell(5, 6).value).toBe("₹");
    const header4 = ws.getRow(4).values as any[];
    expect(header4).toContain("Food Sauda");
    expect(header4).toContain("Total consumption");
    const lastCol = ws.columnCount;
    expect(ws.getCell(3, lastCol).value).toBe("Rate source");
    const dalRow = ws.getRow(6 + model.rows.findIndex((r) => r.ingredientId === "dal"));
    expect(dalRow.getCell(2).value).toBe("Arhar Dal-Serve-30kg-bag");
    expect(String(dalRow.getCell(lastCol).value)).toContain("Date-wise rate");
  });

  it("qty mode has no rate columns and no ₹ total row", async () => {
    const model = buildStockCardModel({ ...base, fromDate: "2026-12-10", toDate: "2026-12-10" });
    const ws = await load(await buildStockCardWorkbook(model, "qty"));
    const headers = [...(ws.getRow(3).values as any[]), ...(ws.getRow(4).values as any[])];
    expect(headers).not.toContain("Rate source");
    expect(ws.rowCount).toBe(4 + model.rows.length);
  });

  it("a range gets a Summary sheet plus one sheet per day in the same layout", async () => {
    const model = buildStockCardModel({ ...base, fromDate: "2026-12-10", toDate: "2026-12-11" });
    expect(model.days?.map((d) => d.fromDate)).toEqual(["2026-12-10", "2026-12-11"]);
    // Day 2 opens with day 1's closing.
    const p1 = model.days![0].rows.find((r) => r.ingredientId === "paneer")!;
    const p2 = model.days![1].rows.find((r) => r.ingredientId === "paneer")!;
    expect(p2.openingQty).toBe(p1.closingQty);
    expect(p2.out["client:sbi"]).toBe(5);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildStockCardWorkbook(model, "both")) as any);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Summary", "10 Dec Thu", "11 Dec Fri", "Notes"]);
    const summary = wb.getWorksheet("Summary")!;
    const day1 = wb.getWorksheet("10 Dec Thu")!;
    expect(String(summary.getCell("A1").value)).toContain("10 Dec 2026 to 11 Dec 2026 · Summary");
    expect(String(day1.getCell("A1").value)).toContain("10 Dec 2026 (Thursday)");
    // Same columns on every sheet, even where a destination had nothing that day.
    expect(day1.getRow(4).values).toEqual(summary.getRow(4).values);
    expect(day1.getRow(4).values as any[]).toContain("SBI");
  });

  it("a single day has no day sheets", async () => {
    const model = buildStockCardModel({ ...base, fromDate: "2026-12-10", toDate: "2026-12-10" });
    expect(model.days).toBeUndefined();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildStockCardWorkbook(model, "qty")) as any);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Stock card", "Notes"]);
  });
});

describe("stock daily card: input checks", () => {
  it("accepts a day or a range, rejects bad or long ranges", () => {
    expect(parseStockCardRequest({ fromDate: "2026-12-10", mode: "qty" })).toEqual({
      fromDate: "2026-12-10",
      toDate: "2026-12-10",
      mode: "qty",
    });
    expect(() => parseStockCardRequest({ fromDate: "2026-02-30" })).toThrow();
    expect(() => parseStockCardRequest({ fromDate: "2026-12-10", toDate: "2026-12-09" })).toThrow();
    expect(() => parseStockCardRequest({ fromDate: "2026-11-01", toDate: "2026-12-10" })).toThrow();
    expect(() => parseStockCardRequest({ fromDate: "2026-12-10", mode: "everything" })).toThrow();
  });

  it("cleans recipients and rejects invalid addresses", () => {
    expect(parseRecipients(["A@x.com", "a@x.com", " b@y.in "])).toEqual(["a@x.com", "b@y.in"]);
    expect(parseRecipients("a@x.com, b@y.in")).toEqual(["a@x.com", "b@y.in"]);
    expect(() => parseRecipients(["not-an-email"])).toThrow();
  });
});
