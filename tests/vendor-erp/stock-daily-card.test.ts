import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import {
  buildStockCardModel,
  buildStockCardWorkbook,
  fixOutlineXml,
  normaliseStockCardColumns,
  STOCK_CARD_DEFAULT_COLUMNS,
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
const gps = [
  { id: "gp_pulses", name: "Pulses GP" },
  { id: "gp_dairy", name: "Dairy GP" },
];
dal.gpId = "gp_pulses";
const paneer: any = { id: "paneer", gpId: "gp_dairy", name: "Paneer-Fresh", templateId: "t_dairy", u1: "Kg", priceUnit: "Kg", price: 380, updatedAt: "2026-12-01T05:00:00Z" };
const salt: any = { id: "salt", name: "Salt-1kg-pkt", templateId: "t_dry", u1: "Kg" };
const curdCup: any = { id: "curd", gpId: "gp_dairy", name: "Curd Cup-100g", templateId: "t_dairy", u1: "Pcs", priceUnit: "Pcs", price: 10 };

const base = {
  ingredients: [dal, paneer, salt, curdCup],
  templates: [
    { id: "t_pulses", name: "Pulses" },
    { id: "t_dairy", name: "Dairy" },
    { id: "t_dry", name: "Dry store" },
  ] as any[],
  suppliers: [] as any[],
  departments: [{ id: "d1", name: "Sweet Kitchen", sortOrder: 2 }, { id: "d2", name: "Bakery Kitchen", sortOrder: 3 }] as any[],
  snapshots: [
    { effectiveDate: "2026-12-10", ingredientId: "dal", ingredientName: "Arhar Dal", unit: "Kg", openingQty: 100, rate: 140, openingAmount: 14000 },
    { effectiveDate: "2026-12-10", ingredientId: "curd", ingredientName: "Curd Cup", unit: "Pcs", openingQty: 0, rate: 10, openingAmount: 0 },
    { effectiveDate: "2026-12-10", ingredientId: "salt", ingredientName: "Salt", unit: "Kg", openingQty: 20, rate: 22, openingAmount: 440 },
  ] as any[],
  purchases: [
    { id: "p1", date: "2026-12-10", ingredientId: "paneer", ingredientName: "Paneer", unit: "Kg", qty: 40, rate: 370, amount: 14800 },
    { id: "p2", date: "2026-12-10", ingredientId: "curd", ingredientName: "Curd Cup", unit: "Pcs", qty: 50, rate: 10, amount: 500 },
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
    expect(t.items).toBe(4);
    expect(t.closingAmount).toBeCloseTo(80 * 140 + 23 * 380 + 20 * 22 + 50 * 10, 2);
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
  const open = async (buf: Buffer) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    return wb;
  };
  const day = () => buildStockCardModel({ ...base, gps, fromDate: "2026-12-10", toDate: "2026-12-10" });
  const findRow = (ws: ExcelJS.Worksheet, col: number, text: string) => {
    for (let r = 1; r <= ws.rowCount; r++) if (ws.getRow(r).getCell(col).value === text) return ws.getRow(r);
    throw new Error(`no row with ${text}`);
  };

  it("default: S.No, Category, Item, Rate, Unit, Opening, Purchase, Total consumption (+ breakup), Closing", async () => {
    const model = day();
    const ws = (await open(await buildStockCardWorkbook(model, "both"))).getWorksheet("Stock card")!;
    expect(String(ws.getCell("A1").value)).toContain("Daily Stock Card · 10 Dec 2026 (Thursday)");
    expect(ws.getCell("A1").isMerged).toBe(true);
    const head = [1, 2, 3, 4, 5].map((c) => ws.getCell(3, c).value);
    expect(head).toEqual(["S.No", "Category", "Item name", "Rate (₹ per unit)", "Unit"]);
    expect(ws.getCell(3, 6).value).toBe("Opening");
    expect(ws.getCell(3, 8).value).toBe("Purchase");
    expect(ws.getCell(3, 10).value).toBe("Consumption");
    expect(ws.getCell(4, 10).value).toBe("Total consumption");
    expect(ws.getCell(5, 6).value).toBe("Qty");
    expect(ws.getCell(5, 7).value).toBe("₹");
    const header4 = ws.getRow(4).values as any[];
    expect(header4).toContain("Food Sauda");
    // Breakup sits right after the total, before Closing.
    expect(header4.indexOf("Food Sauda")).toBeGreaterThan(header4.indexOf("Total consumption"));
    expect(header4.indexOf("Food Sauda")).toBeLessThan(header4.indexOf("Closing"));
    expect(ws.getCell(3, ws.columnCount - 1).value).toBe("Closing");
    expect(header4).not.toContain("Rate source");
  });

  it("rows fold under GP categories and the breakup folds under Total consumption", async () => {
    const model = day();
    const ws = (await open(await buildStockCardWorkbook(model, "both"))).getWorksheet("Stock card")!;
    // Category row: totals, open; items below it: grouped and hidden.
    const pulses = findRow(ws, 2, "Pulses GP");
    expect(pulses.getCell(1).value).toBe(3);
    expect(pulses.getCell(3).value).toBe("1 item");
    expect(pulses.hidden).toBe(false);
    const dalRow = findRow(ws, 3, "Arhar Dal-Serve-30kg-bag");
    expect(dalRow.getCell(1).value).toBe("3.1");
    expect(dalRow.outlineLevel).toBe(1);
    expect(dalRow.hidden).toBe(true);
    // Same unit in the category: qty adds up; closing 80 kg.
    expect(pulses.getCell(5).value).toBe("Kg");
    expect(pulses.getCell(ws.columnCount - 1).value).toBe(80);
    // Mixed units (Kg + Pcs) in one category: no qty total, ₹ total still there.
    const dairy = findRow(ws, 2, "Dairy GP");
    expect(dairy.getCell(5).value).toBeNull();
    expect(dairy.getCell(6).value).toBeNull();
    expect(dairy.getCell(3).value).toBe("2 items");
    expect(dairy.getCell(ws.columnCount).value).toBeCloseTo(28 * 380 + 50 * 10, 2);
    // An item with no GP falls back to its template.
    expect(findRow(ws, 2, "Dry store").getCell(1).value).toBe(2);
    // Breakup columns are grouped and hidden; the total is not.
    expect(ws.getColumn(10).hidden).toBe(false);
    expect(ws.getColumn(12).outlineLevel).toBe(1);
    expect(ws.getColumn(12).hidden).toBe(true);
    expect(ws.properties.outlineProperties).toMatchObject({ summaryBelow: false, summaryRight: false });
  });

  it("keeps only the chosen columns; no category = flat list", async () => {
    const model = day();
    const ws = (
      await open(await buildStockCardWorkbook(model, "qty", {}, ["unit", "opening", "consumption", "closing"]))
    ).getWorksheet("Stock card")!;
    const headers = [...(ws.getRow(3).values as any[]), ...(ws.getRow(4).values as any[])].filter(Boolean);
    expect(new Set(headers)).toEqual(new Set(["S.No", "Item name", "Unit", "Opening", "Consumption", "Total consumption", "Closing"]));
    expect(ws.rowCount).toBe(4 + model.rows.length);
    expect(ws.getRow(5).getCell(1).value).toBe("1");
    expect(ws.getRow(5).hidden).toBe(false);
  });

  it("qty mode never shows rates even if chosen", async () => {
    const ws = (await open(await buildStockCardWorkbook(day(), "qty", {}, ["rate", "rateSource", "closing"]))).getWorksheet(
      "Stock card"
    )!;
    const headers = [...(ws.getRow(3).values as any[]), ...(ws.getRow(4).values as any[])];
    expect(headers).not.toContain("Rate (₹ per unit)");
    expect(headers).not.toContain("Rate source");
  });

  it("rate source when chosen, with the date-wise period", async () => {
    const model = day();
    const ws = (await open(await buildStockCardWorkbook(model, "amount", {}, ["rate", "closing", "rateSource"]))).getWorksheet(
      "Stock card"
    )!;
    expect(ws.getCell(3, ws.columnCount).value).toBe("Rate source");
    expect(String(findRow(ws, 2, "Arhar Dal-Serve-30kg-bag").getCell(ws.columnCount).value)).toContain("Date-wise rate");
  });

  it("a range gets a Summary sheet plus one sheet per day in the same layout", async () => {
    const model = buildStockCardModel({ ...base, gps, fromDate: "2026-12-10", toDate: "2026-12-11" });
    expect(model.days?.map((d) => d.fromDate)).toEqual(["2026-12-10", "2026-12-11"]);
    // Day 2 opens with day 1's closing.
    const p1 = model.days![0].rows.find((r) => r.ingredientId === "paneer")!;
    const p2 = model.days![1].rows.find((r) => r.ingredientId === "paneer")!;
    expect(p2.openingQty).toBe(p1.closingQty);
    expect(p2.out["client:sbi"]).toBe(5);

    const wb = await open(await buildStockCardWorkbook(model, "both"));
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Summary", "10 Dec Thu", "11 Dec Fri", "Notes"]);
    const summary = wb.getWorksheet("Summary")!;
    const day1 = wb.getWorksheet("10 Dec Thu")!;
    expect(String(summary.getCell("A1").value)).toContain("10 Dec 2026 to 11 Dec 2026 · Summary");
    expect(String(day1.getCell("A1").value)).toContain("10 Dec 2026 (Thursday)");
    // Same columns on every sheet, even where a destination had nothing that day.
    expect(day1.getRow(4).values).toEqual(summary.getRow(4).values);
    expect(day1.getRow(4).values as any[]).toContain("SBI");
  });

  it("writes sheet XML Excel accepts: outlinePr first, collapsed on the category row and total column", async () => {
    const xml =
      '<sheetPr><pageSetUpPr fitToPage="1"/><outlinePr summaryBelow="0" summaryRight="0"/></sheetPr>' +
      '<cols><col min="5" max="6" width="11"/><col min="7" max="7" width="12"/>' +
      '<col min="8" max="9" width="11" hidden="1" outlineLevel="1" collapsed="1"/><col min="10" max="10" width="11"/></cols>' +
      '<row r="6" spans="1:9"><c/></row><row r="7" hidden="1" outlineLevel="1" collapsed="1"><c/></row>' +
      '<row r="8" hidden="1" outlineLevel="1" collapsed="1"><c/></row><row r="9"><c/></row>';
    const out = fixOutlineXml(xml);
    expect(out).toContain('<sheetPr><outlinePr summaryBelow="0" summaryRight="0"/><pageSetUpPr fitToPage="1"/></sheetPr>');
    expect(out).toContain('<row r="6" spans="1:9" collapsed="1">');
    expect(out).toContain('<row r="7" hidden="1" outlineLevel="1">');
    expect(out).toContain('<row r="9">');
    expect(out).toContain('<col min="7" max="7" width="12" collapsed="1"/>');
    expect(out).toContain('<col min="8" max="9" width="11" hidden="1" outlineLevel="1"/>');
    expect(out).toContain('<col min="5" max="6" width="11"/>');
    // The real file too.
    const zip = await JSZip.loadAsync(await buildStockCardWorkbook(day(), "both"));
    const sheet = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(sheet).toMatch(/<outlinePr[^>]*\/><pageSetUpPr/);
    expect(sheet).not.toMatch(/<row [^>]*outlineLevel="1"[^>]*collapsed/);
  });

  it("a single day has no day sheets", async () => {
    const model = day();
    expect(model.days).toBeUndefined();
    const wb = await open(await buildStockCardWorkbook(model, "qty"));
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Stock card", "Notes"]);
  });
});

describe("stock daily card: input checks", () => {
  it("accepts a day or a range, rejects bad or long ranges", () => {
    expect(parseStockCardRequest({ fromDate: "2026-12-10", mode: "qty" })).toEqual({
      fromDate: "2026-12-10",
      toDate: "2026-12-10",
      mode: "qty",
      columns: STOCK_CARD_DEFAULT_COLUMNS,
    });
    expect(() => parseStockCardRequest({ fromDate: "2026-02-30" })).toThrow();
    expect(() => parseStockCardRequest({ fromDate: "2026-12-10", toDate: "2026-12-09" })).toThrow();
    expect(() => parseStockCardRequest({ fromDate: "2026-11-01", toDate: "2026-12-10" })).toThrow();
    expect(() => parseStockCardRequest({ fromDate: "2026-12-10", mode: "everything" })).toThrow();
  });

  it("cleans the column choice: fixed order, breakup brings the total, needs a value column", () => {
    expect(normaliseStockCardColumns("closing,category,junk")).toEqual(["category", "closing"]);
    expect(normaliseStockCardColumns(["breakup"])).toEqual(["consumption", "breakup"]);
    expect(normaliseStockCardColumns(undefined)).toEqual(STOCK_CARD_DEFAULT_COLUMNS);
    expect(() => parseStockCardRequest({ fromDate: "2026-12-10", columns: "category,rate" })).toThrow(/Opening/);
  });

  it("cleans recipients and rejects invalid addresses", () => {
    expect(parseRecipients(["A@x.com", "a@x.com", " b@y.in "])).toEqual(["a@x.com", "b@y.in"]);
    expect(parseRecipients("a@x.com, b@y.in")).toEqual(["a@x.com", "b@y.in"]);
    expect(() => parseRecipients(["not-an-email"])).toThrow();
  });
});
