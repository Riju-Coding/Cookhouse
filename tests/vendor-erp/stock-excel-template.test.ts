import { describe, expect, it } from "vitest"
import ExcelJS from "exceljs"
import * as XLSX from "xlsx"
import {
  buildDateWiseSheetBuffer,
  buildLinkedMultiDateWorkbookBuffer,
  parseExcelDateValue,
  parseMasterWorkbookAll,
  parseStockImportFile,
} from "@/lib/stock-excel"
import { buildThreeWayResolver } from "@/lib/stock-management"
import type { Ingredient, Template } from "@/lib/firestore"

function makeIngredient(id: string, name: string, price = 100): Ingredient {
  return {
    id,
    name,
    hsn: "",
    templateId: "tpl-bakery",
    brandId: "",
    subBrandId: "",
    typeId: "",
    defaultId: "",
    gpId: "",
    subGpId: "",
    defaultQ1: 1,
    u1: "Kg",
    defaultQ2: 1,
    u2: "Kg",
    defaultQ3: 1,
    u3: "Kg",
    packing: "",
    hasBatchNo: false,
    hasExpiryDate: false,
    maintainStock: true,
    taxTemplateId: "",
    supplier1Id: "",
    frequency: "daily",
    hsnLength: 0,
    verifyUnits: true,
    u1Price: price,
    u2Price: price,
    u3Price: price,
    createdAt: new Date("2026-11-01"),
  } as Ingredient
}

function makeMockFile(bytes: Uint8Array, name: string): File {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  return {
    name,
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: bytes.byteLength,
    arrayBuffer: async () => ab,
  } as unknown as File
}

describe("Multi-Date Linked Excel Template & Layman Upload Parser", () => {
  const ingredients: Ingredient[] = [
    makeIngredient("ing-paneer", "Paneer Malai Fresh", 420),
    makeIngredient("ing-sugar", "Sugar Refined", 48),
  ]
  const templates: Template[] = [{ id: "tpl-bakery", name: "Sweet & Bakery" } as Template]
  const storeAliases = { "ing-paneer": ["PANEER STORE"] }
  const sqlAliases = { "ing-sugar": ["OLD SUGAR WHITE"] }
  const resolver = buildThreeWayResolver(ingredients, storeAliases, sqlAliases)

  it("parses Excel serial dates, DD-MMM-YY, DD-MMM, and ISO strings reliably", () => {
    expect(parseExcelDateValue(46357, "2026-12-01", XLSX)).toBe("2026-12-01")
    expect(parseExcelDateValue("2026-12-05", "2026-12-01", XLSX)).toBe("2026-12-05")
    expect(parseExcelDateValue("02-Dec-26", "2026-12-01", XLSX)).toBe("2026-12-02")
    expect(parseExcelDateValue("03-Dec", "2026-12-01", XLSX)).toBe("2026-12-03")
    expect(parseExcelDateValue("04/12/2026", "2026-12-01", XLSX)).toBe("2026-12-04")
  })

  it("generates a 6-sheet Unified Stock Workbook with All_Transactions & pure Weighted-Avg formulas and round-trips through parseMasterWorkbookAll", async () => {
    const bytes = await buildLinkedMultiDateWorkbookBuffer({
      monthIso: "2026-12",
      fromDate: "2026-12-01",
      toDate: "2026-12-02",
      ingredients,
      templates,
      storeAliasesByMaster: storeAliases,
      sqlAliasesByMaster: sqlAliases,
      snapshots: [
        {
          id: "snap-1",
          ingredientId: "ing-paneer",
          ingredientName: "Paneer Malai Fresh",
          effectiveDate: "2026-12-01",
          openingQty: 10,
          unit: "Kg",
          rate: 420,
          openingAmount: 4200,
        },
      ],
      purchases: [
        {
          id: "pur-1",
          date: "2026-12-01",
          ingredientId: "ing-sugar",
          ingredientName: "Sugar Refined",
          rawInputName: "Sugar Refined",
          qty: 25,
          unit: "Kg",
          rate: 48,
          amount: 1200,
          supplierName: "Metro",
          matchMethod: "exact_erp",
        },
      ],
      issues: [
        {
          id: "iss-1",
          date: "2026-12-01",
          ingredientId: "ing-paneer",
          ingredientName: "Paneer Malai Fresh",
          qty: 4,
          unit: "Kg",
          rate: 420,
          amount: 1680,
          targetType: "vendor_department",
          issueCategory: "Ad-hoc Kitchen",
          departmentName: "Main Kitchen",
        },
        {
          id: "iss-2",
          date: "2026-12-02",
          ingredientId: "ing-sugar",
          ingredientName: "Sugar Refined",
          qty: 6,
          unit: "Kg",
          rate: 48,
          amount: 288,
          targetType: "vendor_department",
          issueCategory: "Sweet & Dessert",
          departmentName: "Sweet",
        },
      ],
      services: [{ name: "Breakfast" }, { name: "Lunch" }],
      departments: [{ name: "Main Kitchen" }, { name: "Sweet" }, { name: "Bakery" }] as any,
      companies: [{ name: "SBI" }, { name: "Food Sauda" }],
    })

    const wb = XLSX.read(bytes, { type: "array" })
    expect(wb.SheetNames).toEqual([
      "Setup_Sources",
      "Date_Report",
      "Period_Summary",
      "All_Transactions",
      "Master_3Way",
      "Alias_Lookup",
    ])

    // Load with ExcelJS to inspect pure formulas (<f> without pre-baked <v>) and strict dropdowns
    const ejWb = new ExcelJS.Workbook()
    await ejWb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)

    // Verify Setup_Sources Next-Date Tracker (rows 10..40 for Dec 1..31) & KPI formulas
    const ejSetup = ejWb.getWorksheet("Setup_Sources")!
    expect(ejSetup.getCell("A5").formula).toContain("Period_Summary!I2")
    expect(ejSetup.getCell("F5").formula).toContain("All_Transactions!L3")
    expect(ejSetup.getCell("B10").formula).toContain("COUNTIFS(All_Transactions!")
    expect(parseExcelDateValue(ejSetup.getCell("A40").value as Date, "2026-12-01", XLSX)).toBe("2026-12-31")

    // Verify Date_Report (C2 Date, E2 Filter, G2 View Mode, Weighted Avg Rate, Auto Opening, Closing)
    const ejDateReport = ejWb.getWorksheet("Date_Report")!
    expect(parseExcelDateValue(ejDateReport.getCell("C2").value as Date, "2026-12-01", XLSX)).toBe("2026-12-02")
    expect(ejDateReport.getCell("E2").value).toBe("ALL")
    expect(ejDateReport.getCell("G2").value).toBe("Both (Qty + ₹)")
    expect(ejDateReport.getCell("G2").dataValidation?.formulae?.[0]).toBe("Setup_Sources!$N$3:$N$5")
    expect(ejDateReport.getCell("G4").formula).toContain('IF($G$2="Amount Only (₹)"')
    expect(ejDateReport.getCell("C5").formula).toContain("Master_3Way!")
    expect(ejDateReport.getCell("F5").formula).toContain("All_Transactions!")
    expect(ejDateReport.getCell("G5").formula).toContain("All_Transactions!")
    expect(ejDateReport.getCell("S5").formula).toBe("SUM(I5:R5)")
    expect(ejDateReport.getCell("T5").formula).toBe("G5+H5-S5")
    expect(ejDateReport.getCell("T5").result).toBeUndefined()
    expect(ejDateReport.getCell("B5").dataValidation?.formulae?.[0]).toContain("Master_3Way!$B$3")

    // Verify Period_Summary links Setup_Sources!B2:D2 and supports I2 View Mode
    const ejPeriod = ejWb.getWorksheet("Period_Summary")!
    expect(ejPeriod.getCell("C2").formula).toBe("Setup_Sources!B2")
    expect(ejPeriod.getCell("E2").formula).toBe("Setup_Sources!D2")
    expect(ejPeriod.getCell("I2").value).toBe("Both (Qty + ₹)")
    expect(ejPeriod.getCell("T5").formula).toBe("G5+H5-S5")
    expect(ejPeriod.getCell("T5").result).toBeUndefined()

    // Verify All_Transactions exact 10-column unified layout + strict dropdowns + 3-way match
    const txWs = wb.Sheets["All_Transactions"]
    const txHeaders = XLSX.utils.sheet_to_json(txWs, { header: 1, range: "A2:L2" })[0] as string[]
    expect(txHeaders.slice(0, 10)).toEqual(["Date", "Dept", "Type", "Cat", "Item", "Rate", "Qty", "Amount", "Supplier", "Service"])
    const ejTx = ejWb.getWorksheet("All_Transactions")!
    expect(ejTx.getCell("D3").formula).toContain("Master_3Way!")
    expect(ejTx.getCell("H3").formula).toContain("N(F3)*N(G3)")
    expect(ejTx.getCell("K3").formula).toContain("Alias_Lookup")
    expect(ejTx.getCell("K3").formula).toContain("UNMATCHED")
    expect(ejTx.getCell("B3").dataValidation?.formulae?.[0]).toContain("Setup_Sources!$K$3")
    expect(ejTx.getCell("C3").dataValidation?.formulae?.[0]).toContain("Setup_Sources!$J$3")
    expect(ejTx.getCell("E3").dataValidation?.formulae?.[0]).toContain("Alias_Lookup!$A$2")

    // Verify Master_3Way sheet has contiguous ERP Name table
    const masterWs = wb.Sheets["Master_3Way"]
    const masterRows = XLSX.utils.sheet_to_json(masterWs, { header: 1 }) as string[][]
    expect(masterRows[1]).toContain("ERP Name")
    const erpNames = masterRows.flatMap((r) => r).filter((v) => typeof v === "string")
    expect(erpNames.some((n) => n.includes("Paneer"))).toBe(true)
    expect(erpNames.some((n) => n.includes("Sugar"))).toBe(true)

    // Verify full round-trip workbook upload via parseMasterWorkbookAll
    const parsed = await parseMasterWorkbookAll({
      file: makeMockFile(bytes, "INhouseFM_MultiDate_Master_2026-12.xlsx"),
      defaultDate: "2026-12-01",
      resolver,
    })

    expect(parsed.openingRows).toHaveLength(1)
    expect(parsed.openingRows[0].matchedIngredientId).toBe("ing-paneer")
    expect(parsed.purchaseRows).toHaveLength(1)
    expect(parsed.purchaseRows[0].rawDate).toBe("2026-12-01")
    expect(parsed.issueRows).toHaveLength(2)
    expect(parsed.issueRows.map((r) => r.rawDate)).toEqual(["2026-12-01", "2026-12-02"])
    expect(parsed.issueRows[1].rawSupplierOrRecipient).toBe("Sweet")
  })

  it("extracts multi-tab daily Sweet/Bakery sheets while skipping SUMMERY and resolving 3-way aliases", async () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ["Sweet daily issue amt", "", "Bakery daily issue amt"],
        ["Date", "Amount", "Date", "Amount"],
        [46357, 4200, 46357, 480],
      ]),
      "SUMMERY"
    )
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        [46357, "", "", "", "", "Sweet", "", "Bakery", ""],
        ["SN", "Category", "Item name", "Unit", "Rate", "Qty", "Total amt", "Qty", "Total amt"],
        [1, "DAIRY", "PANEER STORE", "Kg", 420, 3, 1260, 2, 840],
        [2, "GROCERY", "OLD SUGAR WHITE", "Kg", 48, 0, 0, 5, 240],
      ]),
      "01-Dec-26"
    )
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        [46358, "", "", "", "", "Sweet", "", "Bakery", ""],
        ["SN", "Category", "Item name", "Unit", "Rate", "Qty", "Total amt", "Qty", "Total amt"],
        [1, "DAIRY", "PANEER STORE", "Kg", 420, 4, 1680, 0, 0],
      ]),
      "02-Dec-26"
    )

    const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer
    const res = await parseStockImportFile({
      file: makeMockFile(new Uint8Array(out), "Sweet_Bakery_MultiDay.xlsx"),
      defaultDate: "2026-12-01",
      resolver,
      modeHint: "issue",
    })

    expect(res.parsedSheets).toEqual(["01-Dec-26", "02-Dec-26"])
    expect(res.rows).toHaveLength(4)
    expect(res.rows.map((r) => [r.rawDate, r.matchedIngredientId, r.rawSupplierOrRecipient, r.convertedQty])).toEqual([
      ["2026-12-01", "ing-paneer", "Sweet", 3],
      ["2026-12-01", "ing-paneer", "Bakery", 2],
      ["2026-12-01", "ing-sugar", "Bakery", 5],
      ["2026-12-02", "ing-paneer", "Sweet", 4],
    ])
  })

  it("generates a Date-Wise Sheet workbook landing on Date_Report with targetDate, serviceFilter & displayMode", async () => {
    const bytes = await buildDateWiseSheetBuffer({
      targetDate: "2026-12-02",
      serviceFilter: "Sweet",
      displayMode: "amount",
      ingredients,
      templates,
      storeAliasesByMaster: storeAliases,
      sqlAliasesByMaster: sqlAliases,
      snapshots: [],
      purchases: [],
      issues: [],
      services: [{ name: "Breakfast" }],
      departments: [{ name: "Sweet" }] as any,
      companies: [],
    })

    const wb = XLSX.read(bytes, { type: "array" })
    expect(wb.SheetNames[0]).toBe("Date_Report")
    expect(wb.SheetNames).toHaveLength(6)

    const ejWb = new ExcelJS.Workbook()
    await ejWb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    const ws = ejWb.getWorksheet("Date_Report")!
    expect(parseExcelDateValue(ws.getCell("C2").value as Date, "2026-12-01", XLSX)).toBe("2026-12-02")
    expect(ws.getCell("E2").value).toBe("Sweet")
    expect(ws.getCell("G2").value).toBe("Amount Only (₹)")
    expect(ws.getCell("T5").formula).toBe("G5+H5-S5")
    expect(ws.getCell("T5").result).toBeUndefined()
  })
})
