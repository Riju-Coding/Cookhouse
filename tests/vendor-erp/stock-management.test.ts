import { describe, expect, it } from "vitest"
import {
  buildThreeWayResolver,
  computeCategoryLedgerSummary,
  computeDepartmentIssueSummary,
  computeDispatchConsumptionPreview,
  computeStockLedger,
  convertStockUnitQty,
  getIssueBucketKey,
  isFreshProduceCategory,
  resolveIssueDepartment,
  resolveThreeWayIngredient,
  type StockConsumptionEntry,
  type StockIssueDepartment,
  type StockIssueEntry,
  type StockOpeningSnapshot,
  type StockPurchaseEntry,
} from "@/lib/stock-management"
import type { Ingredient, Supplier, Template } from "@/lib/firestore"

function makeIngredient(overrides: Partial<Ingredient> & { id: string; name: string }): Ingredient {
  return {
    hsn: "",
    templateId: "tpl-grocery",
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
    supplier1Id: "sup-1",
    frequency: "daily",
    hsnLength: 0,
    verifyUnits: true,
    price: 100,
    priceUnit: "Kg",
    ...overrides,
  }
}

const templates: Template[] = [
  { id: "tpl-grocery", name: "Dry Grocery" },
  { id: "tpl-veg", name: "Fresh Vegetable" },
  { id: "tpl-dairy", name: "Dairy & Poultry" },
]

const suppliers: Supplier[] = [
  { id: "sup-1", name: "Metro Wholesale" },
]

describe("INhouseFM Stock Management Engine", () => {
  it("1. Converts metric, tray/tin packs, and culinary chicken pcs accurately", () => {
    const egg = makeIngredient({ id: "ing-egg", name: "Egg", u1: "Pcs", priceUnit: "Pcs", price: 6 })
    const oil = makeIngredient({ id: "ing-oil", name: "Refined Oil", u1: "Ltr", priceUnit: "Ltr", price: 140 })
    const chickenCut = makeIngredient({ id: "ing-chk", name: "Chicken Curry Cut", u1: "Kg", priceUnit: "Kg", price: 240 })
    const sauce = makeIngredient({
      id: "ing-sauce",
      name: "Soy Sauce",
      u1: "Kg",
      priceUnit: "Kg",
      packNetQty: 230,
      packNetUnit: "Gm",
    })

    expect(convertStockUnitQty(500, "Gm", "Kg", oil).qty).toBe(0.5)
    expect(convertStockUnitQty(2, "Tray", "Pcs", egg).qty).toBe(60)
    expect(convertStockUnitQty(2, "Tin", "Ltr", oil).qty).toBe(30)
    expect(convertStockUnitQty(32, "Pcs", "Kg", chickenCut).qty).toBe(2)
    expect(convertStockUnitQty(10, "Bottle", "Kg", sauce).qty).toBe(2.3)
  })

  it("2. Resolves Main ERP, Store Rate List, and Old SQL item aliases cleanly", () => {
    const paneer = makeIngredient({ id: "ing-pan", name: "Malai Paneer Fresh" })
    const masala = makeIngredient({ id: "ing-mas", name: "Catch Chicken Masala" })
    const index = buildThreeWayResolver(
      [paneer, masala],
      { "ing-pan": ["PANEER FRESH DAIRY"] },
      { "ing-mas": ["C. CH. MASALA"] }
    )

    expect(resolveThreeWayIngredient("Malai Paneer Fresh", index).matchedBy).toBe("erp_exact")
    const fromStore = resolveThreeWayIngredient("PANEER FRESH DAIRY", index)
    expect(fromStore.ingredient?.id).toBe("ing-pan")
    expect(fromStore.matchedBy).toBe("store_alias")

    const fromSql = resolveThreeWayIngredient("C. CH. MASALA", index)
    expect(fromSql.ingredient?.id).toBe("ing-mas")
    expect(fromSql.matchedBy).toBe("sql_alias")
  })

  it("3. Computes exact Opening + Purchase - Consumption - Issues = Closing across Day-1, Day-2 rollover, and full Month", () => {
    const rice = makeIngredient({ id: "ing-rice", name: "Basmati Rice", price: 100, templateId: "tpl-grocery" })
    const tomato = makeIngredient({ id: "ing-tom", name: "Tomato Local", price: 40, templateId: "tpl-veg" })
    const cashew = makeIngredient({ id: "ing-cas", name: "Cashew Broken (Dry Fruit)", price: 800, templateId: "tpl-veg" })

    const snapshots: StockOpeningSnapshot[] = [
      {
        id: "2026-12-01__ing-rice",
        effectiveDate: "2026-12-01",
        ingredientId: "ing-rice",
        ingredientName: "Basmati Rice",
        unit: "Kg",
        openingQty: 50,
        rate: 100,
        openingAmount: 5000,
        source: "manual",
      },
    ]

    const purchases: StockPurchaseEntry[] = [
      {
        id: "p-1",
        date: "2026-12-01",
        ingredientId: "ing-rice",
        ingredientName: "Basmati Rice",
        unit: "Kg",
        qty: 20,
        rate: 100,
        amount: 2000,
        source: "manual",
      },
      {
        id: "p-2",
        date: "2026-12-02",
        ingredientId: "ing-rice",
        ingredientName: "Basmati Rice",
        unit: "Kg",
        qty: 10,
        rate: 100,
        amount: 1000,
        source: "manual",
      },
    ]

    const consumptions: StockConsumptionEntry[] = [
      {
        id: "c-1",
        date: "2026-12-01",
        ingredientId: "ing-rice",
        ingredientName: "Basmati Rice",
        unit: "Kg",
        qty: 30,
        rate: 100,
        amount: 3000,
        source: "manual",
      },
      {
        id: "c-2",
        date: "2026-12-02",
        ingredientId: "ing-rice",
        ingredientName: "Basmati Rice",
        unit: "Kg",
        qty: 15,
        rate: 100,
        amount: 1500,
        source: "manual",
      },
    ]

    const issues: StockIssueEntry[] = [
      {
        id: "i-1",
        date: "2026-12-01",
        ingredientId: "ing-rice",
        ingredientName: "Basmati Rice",
        unit: "Kg",
        qty: 5,
        rate: 100,
        amount: 500,
        issueCategory: "Event / VIP",
        issuedTo: "VIP Lounge",
        reason: "Extra biryani counter",
      },
    ]

    // Day 1: 50 + 20 - 30 - 5 = 35 Kg (₹3500)
    const day1 = computeStockLedger({
      ingredients: [rice, tomato, cashew],
      templates,
      suppliers,
      snapshots,
      purchases,
      consumptions,
      issues,
      fromDate: "2026-12-01",
      toDate: "2026-12-01",
    })
    const riceDay1 = day1.rows.find((r) => r.ingredientId === "ing-rice")!
    expect(riceDay1.openingQty).toBe(50)
    expect(riceDay1.purchaseQty).toBe(20)
    expect(riceDay1.consumptionQty).toBe(30)
    expect(riceDay1.issueQty).toBe(5)
    expect(riceDay1.closingQty).toBe(35)
    expect(riceDay1.closingAmount).toBe(3500)

    // Day 2 automatically inherits Day 1 Closing (35 Kg) as Opening!
    // Day 2: 35 + 10 - 15 - 0 = 30 Kg (₹3000)
    const day2 = computeStockLedger({
      ingredients: [rice],
      templates,
      suppliers,
      snapshots,
      purchases,
      consumptions,
      issues,
      fromDate: "2026-12-02",
      toDate: "2026-12-02",
    })
    const riceDay2 = day2.rows[0]
    expect(riceDay2.openingQty).toBe(35)
    expect(riceDay2.purchaseQty).toBe(10)
    expect(riceDay2.consumptionQty).toBe(15)
    expect(riceDay2.issueQty).toBe(0)
    expect(riceDay2.closingQty).toBe(30)
    expect(riceDay2.closingAmount).toBe(3000)

    // Full Period Dec 1..2: 50 + 30 - 45 - 5 = 30 Kg
    const period = computeStockLedger({
      ingredients: [rice],
      templates,
      suppliers,
      snapshots,
      purchases,
      consumptions,
      issues,
      fromDate: "2026-12-01",
      toDate: "2026-12-02",
    })
    expect(period.rows[0].openingQty).toBe(50)
    expect(period.rows[0].closingQty).toBe(30)
    expect(period.totals.totalClosingAmount).toBe(3000)

    // Fresh produce classification excludes Dry Fruit
    expect(isFreshProduceCategory("Fresh Vegetable", "Tomato")).toBe(true)
    expect(isFreshProduceCategory("Fresh Vegetable", "Cashew Broken (Dry Fruit)")).toBe(false)
  })

  it("4. Previews future Dispatch BOM consumption into canonical ERP ingredients", () => {
    const rice = makeIngredient({ id: "ing-rice", name: "Basmati Rice", u1: "Kg", priceUnit: "Kg", price: 100 })
    const ghee = makeIngredient({ id: "ing-ghee", name: "Cow Ghee", u1: "Kg", priceUnit: "Kg", price: 600 })

    const recipes = [
      {
        id: "rcp-pulao",
        menuItemId: "menu-pulao",
        name: "Veg Pulao",
        ingredients: [
          { ingredientId: "ing-rice", ingredientName: "Basmati Rice", quantity: 800, unit: "Gm" },
          { ingredientId: "ing-ghee", ingredientName: "Cow Ghee", quantity: 200, unit: "Gm" },
        ],
      },
    ]

    // Total raw weight in recipe = 1.0 Kg. Dispatch 10 Kg Veg Pulao -> 8 Kg Rice + 2 Kg Ghee
    const preview = computeDispatchConsumptionPreview({
      companiesDispatch: [
        {
          companyName: "Acme Corp",
          items: [{ menuItemId: "menu-pulao", name: "Veg Pulao", quantity: 10 }],
        },
      ],
      recipes,
      ingredients: [rice, ghee],
      targetDate: "2026-12-10",
    })

    const riceRow = preview.find((r) => r.ingredientId === "ing-rice")!
    const gheeRow = preview.find((r) => r.ingredientId === "ing-ghee")!
    expect(riceRow.qty).toBe(8)
    expect(riceRow.amount).toBe(800)
    expect(gheeRow.qty).toBe(2)
    expect(gheeRow.amount).toBe(1200)
  })

  it("5. Aggregates Department-wise Issues (Sweet, Bakery, SBI) and ERP Category-wise Ledger totals", () => {
    const departments: StockIssueDepartment[] = [
      {
        id: "dept_sweet_kitchen",
        name: "Sweet Kitchen",
        code: "SWEET",
        type: "kitchen_section",
        defaultIssueCategory: "Ad-hoc Kitchen",
        aliases: ["Sweet"],
        sortOrder: 1,
        isActive: true,
      },
      {
        id: "dept_bakery_kitchen",
        name: "Bakery Kitchen",
        code: "BAKERY",
        type: "kitchen_section",
        defaultIssueCategory: "Ad-hoc Kitchen",
        aliases: ["Bakery"],
        sortOrder: 2,
        isActive: true,
      },
      {
        id: "dept_sbi_sba",
        name: "SBI (S.B.A)",
        code: "SBI",
        type: "client_company",
        defaultIssueCategory: "Transfer Out",
        companyName: "SBI",
        aliases: ["SBI", "S.B.A"],
        sortOrder: 3,
        isActive: true,
      },
    ]

    const issues: StockIssueEntry[] = [
      {
        id: "iss-1",
        date: "2026-12-01",
        ingredientId: "ing-milk",
        ingredientName: "Toned Milk",
        unit: "Ltr",
        qty: 680,
        rate: 60,
        amount: 40800,
        issueCategory: "Ad-hoc Kitchen",
        issuedTo: "Sweet", // tests alias resolution
        reason: "Sweet issue",
      },
      {
        id: "iss-2",
        date: "2026-12-01",
        ingredientId: "ing-butter",
        ingredientName: "Ananda Butter",
        unit: "Kg",
        qty: 20,
        rate: 690,
        amount: 13800,
        issueCategory: "Ad-hoc Kitchen",
        issuedTo: "Bakery Kitchen",
        departmentId: "dept_bakery_kitchen",
        reason: "Bakery issue",
      },
      {
        id: "iss-3",
        date: "2026-12-01",
        ingredientId: "inhouse__barfi",
        ingredientName: "IN-HOUSE PREPARED: Barfi",
        unit: "Pcs",
        qty: 150,
        rate: 7,
        amount: 1050,
        issueCategory: "Transfer Out",
        issuedTo: "SBI (S.B.A)",
        reason: "SBI Barfi transfer",
      },
    ]

    expect(resolveIssueDepartment(issues[0], departments)?.id).toBe("dept_sweet_kitchen")

    const deptRows = computeDepartmentIssueSummary({
      issues,
      departments,
      fromDate: "2026-12-01",
      toDate: "2026-12-01",
    })
    expect(deptRows).toHaveLength(3)
    expect(deptRows[0].departmentName).toBe("Sweet Kitchen")
    expect(deptRows[0].totalAmount).toBe(40800)
    expect(deptRows[0].erpMatchedCount).toBe(1)
    expect(deptRows[1].departmentName).toBe("Bakery Kitchen")
    expect(deptRows[1].totalAmount).toBe(13800)
    expect(deptRows[2].departmentName).toBe("SBI (S.B.A)")
    expect(deptRows[2].inhouseCount).toBe(1)
    expect(deptRows[2].totalAmount).toBe(1050)

    const milk = makeIngredient({ id: "ing-milk", name: "Toned Milk", price: 60, u1: "Ltr", priceUnit: "Ltr", templateId: "tpl-dairy" })
    const flour = makeIngredient({ id: "ing-flour", name: "Maida", price: 35, templateId: "tpl-grocery" })
    const ledger = computeStockLedger({
      ingredients: [milk, flour],
      templates,
      suppliers,
      snapshots: [
        {
          id: "2026-12-01__ing-milk",
          effectiveDate: "2026-12-01",
          ingredientId: "ing-milk",
          ingredientName: "Toned Milk",
          unit: "Ltr",
          openingQty: 1000,
          rate: 60,
          openingAmount: 60000,
          source: "excel_import",
        },
      ],
      purchases: [],
      consumptions: [],
      issues,
      fromDate: "2026-12-01",
      toDate: "2026-12-01",
    })
    const catRows = computeCategoryLedgerSummary(ledger.rows)
    const dairy = catRows.find((c) => c.categoryName === "Dairy & Poultry")!
    expect(dairy.openingAmount).toBe(60000)
    expect(dairy.issueAmount).toBe(40800)
    expect(dairy.closingAmount).toBe(19200)
    expect(dairy.closingSharePct).toBe(100)
    expect(ledger.totals.totalOutAmount).toBe(40800)

    const milkRow = ledger.rows.find((r) => r.ingredientId === "ing-milk")!
    expect(milkRow.totalConsumptionQty).toBe(680)
    expect(milkRow.totalConsumptionAmount).toBe(40800)

    // Client Company & Building site issues aggregate cleanly even without a pre-seeded department
    const siteIssues: StockIssueEntry[] = [
      {
        id: "site-1",
        date: "2026-12-01",
        ingredientId: "ing-milk",
        ingredientName: "Toned Milk",
        unit: "Ltr",
        qty: 36,
        rate: 60,
        amount: 2160,
        targetType: "client_site",
        issueCategory: "Transfer Out",
        issuedTo: "Maxlife · Gurgaon",
        companyId: "comp-maxlife",
        companyName: "Maxlife",
        buildingId: "bldg-ggn",
        buildingName: "Gurgaon",
        reason: "Client building transfer",
      },
    ]
    const siteSummary = computeDepartmentIssueSummary({
      issues: siteIssues,
      departments: [],
      services: [{ id: "svc-lunch", name: "Lunch" }],
      fromDate: "2026-12-01",
      toDate: "2026-12-01",
    })
    expect(siteSummary).toHaveLength(2)
    expect(siteSummary[0].targetPillar).toBe("client_site")
    expect(siteSummary[0].departmentName).toBe("Maxlife · Gurgaon")
    expect(siteSummary[0].type).toBe("client_company")
    expect(siteSummary[0].totalAmount).toBe(2160)

    const mealIssue: StockIssueEntry = {
      id: "meal-1",
      date: "2026-12-01",
      ingredientId: "ing-milk",
      ingredientName: "Toned Milk",
      unit: "Ltr",
      qty: 100,
      rate: 60,
      amount: 6000,
      targetType: "meal_service",
      issueCategory: "Ad-hoc Kitchen",
      issuedTo: "Lunch · Buffet",
      serviceId: "svc-lunch",
      serviceName: "Lunch",
      subServiceId: "sub-buffet",
      subServiceName: "Buffet",
      reason: "Lunch Buffet issue",
    }
    expect(getIssueBucketKey(mealIssue, departments)).toBe("svc__svc-lunch")
    const mealSummary = computeDepartmentIssueSummary({
      issues: [mealIssue],
      departments: [],
      services: [{ id: "svc-lunch", name: "Lunch" }],
      fromDate: "2026-12-01",
      toDate: "2026-12-01",
    })
    expect(mealSummary[0].targetPillar).toBe("meal_service")
    expect(mealSummary[0].serviceId).toBe("svc-lunch")
    expect(mealSummary[0].totalAmount).toBe(6000)
  })
})
