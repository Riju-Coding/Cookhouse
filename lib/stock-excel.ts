import type {
  StockConsumptionEntry,
  StockIssueEntry,
  StockLedgerRow,
  StockLedgerSummary,
  StockOpeningSnapshot,
  StockPurchaseEntry,
  ThreeWayResolverIndex,
} from "./stock-management"
import {
  convertStockUnitQty,
  getCanonicalIngredientUnit,
  normalizeUnitLabel,
  resolveThreeWayIngredient,
} from "./stock-management"
import { getEffectiveIngredientPrice } from "./ingredient-pricing"
import type { Ingredient, Template } from "./firestore"

export interface ParsedImportRow {
  rowIndex: number
  sheetName?: string
  rawName: string
  rawUnit: string
  rawQty: number
  rawRate?: number
  rawAmount?: number
  rawDate?: string
  rawSupplierOrRecipient?: string
  rawNotesOrSlip?: string
  matchedIngredientId: string | null
  matchedIngredientName: string
  canonicalUnit: string
  convertedQty: number
  conversionNote?: string
  matchedBy: "erp_exact" | "store_alias" | "sql_alias" | "fuzzy" | "unmatched" | "manual"
  confidence: number
  candidates: Array<{ id: string; name: string; unit: string; score: number }>
}

export interface WorkbookSheetSummary {
  name: string
  rowCount: number
  inferredDate?: string
  isSummaryOrRef: boolean
}

export interface ParsedMasterWorkbookResult {
  sheetNames: string[]
  openingRows: ParsedImportRow[]
  purchaseRows: ParsedImportRow[]
  issueRows: ParsedImportRow[]
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
}

const SUMMARY_OR_REF_SHEET_RE =
  /^(summery|summary|setup[_\s&-]*sources|date[_\s-]*report|period[_\s-]*summary|master[_\s-]*3way|visual[_\s-]*dashboard|closing[_\s-]*stock.*|closing[_\s-]*amount.*|date[_\s-]*wise[_\s-]*(matrix|sheet)|erp[_\s-]*master|master[_\s-]*ingredients|alias[_\s-]*lookup|item\s*name|instructions?|how[_\s-]*to[_\s-]*use)$/i

function normalizeHeader(h: unknown): string {
  return String(h || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
}

function parseExcelNumber(val: unknown): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0
  if (typeof val === "string") {
    const cleaned = val.replace(/[₹,\s]/g, "").trim()
    if (!cleaned) return 0
    const num = Number(cleaned)
    return Number.isFinite(num) ? num : 0
  }
  return 0
}

function pad2(n: number): string {
  return String(n).padStart(2, "0")
}

function formatUtcIso(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`
}

/**
 * Parses Excel date serials, Date instances, `YYYY-MM-DD`, `DD-MM-YYYY`, `DD-MMM-YY`,
 * `DD-MMM` (borrowing year from `fallbackIso`), or worksheet tab names (`01-Dec-26`).
 */
export function parseExcelDateValue(
  val: unknown,
  fallbackIso: string,
  XLSX?: typeof import("xlsx")
): string | undefined {
  if (val === undefined || val === null || val === "") return undefined

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return formatUtcIso(val.getUTCFullYear(), val.getUTCMonth() + 1, val.getUTCDate())
  }

  if (typeof val === "number" && Number.isFinite(val) && val > 25000 && val < 90000) {
    if (XLSX?.SSF?.parse_date_code) {
      const parsed = XLSX.SSF.parse_date_code(val)
      if (parsed && parsed.y && parsed.m && parsed.d) {
        return formatUtcIso(parsed.y, parsed.m, parsed.d)
      }
    }
    const utcMs = Math.round((val - 25569) * 86400 * 1000)
    const dt = new Date(utcMs)
    if (!Number.isNaN(dt.getTime())) {
      return formatUtcIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate())
    }
  }

  const s = String(val).trim()
  if (!s) return undefined

  // ISO YYYY-MM-DD (or timestamp prefix)
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/)
  if (isoMatch) {
    return formatUtcIso(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]))
  }

  // DD-MMM-YYYY or DD-MMM-YY (e.g. 01-Dec-26 or 1 Dec 2026)
  const dMonYMatch = s.match(/^(\d{1,2})[-\s/]+([A-Za-z]{3,9})[-\s/]+(\d{2,4})$/)
  if (dMonYMatch) {
    const day = Number(dMonYMatch[1])
    const mon = MONTH_MAP[dMonYMatch[2].slice(0, 3).toLowerCase()]
    let year = Number(dMonYMatch[3])
    if (year < 100) year += 2000
    if (mon && day >= 1 && day <= 31) return formatUtcIso(year, mon, day)
  }

  // DD-MMM (e.g. 01-Dec -> infer year from fallbackIso)
  const dMonMatch = s.match(/^(\d{1,2})[-\s/]+([A-Za-z]{3,9})$/)
  if (dMonMatch) {
    const day = Number(dMonMatch[1])
    const mon = MONTH_MAP[dMonMatch[2].slice(0, 3).toLowerCase()]
    const fallbackYear = Number((fallbackIso || "2026-01-01").slice(0, 4)) || new Date().getFullYear()
    if (mon && day >= 1 && day <= 31) return formatUtcIso(fallbackYear, mon, day)
  }

  // DD-MM-YYYY or DD/MM/YY
  const dmyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/)
  if (dmyMatch) {
    const day = Number(dmyMatch[1])
    const mon = Number(dmyMatch[2])
    let year = Number(dmyMatch[3])
    if (year < 100) year += 2000
    if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
      return formatUtcIso(year, mon, day)
    }
  }

  return undefined
}

function findColumnIndex(headers: string[], candidates: string[]): number {
  for (const cand of candidates) {
    const idx = headers.findIndex((h) => normalizeHeader(h) === cand)
    if (idx >= 0) return idx
  }
  for (const cand of candidates) {
    const idx = headers.findIndex((h) => normalizeHeader(h).includes(cand))
    if (idx >= 0) return idx
  }
  return -1
}

export interface SheetExtractOptions {
  defaultDate: string
  resolver: ThreeWayResolverIndex
  modeHint?: "opening" | "purchase" | "consumption" | "issue"
}

function buildParsedRow(params: {
  rowIndex: number
  sheetName: string
  rawName: string
  preferredErpName?: string
  rawUnit: string
  rawQty: number
  rawRate?: number
  rawAmount?: number
  rawDate: string
  rawSupplierOrRecipient?: string
  rawNotesOrSlip?: string
  resolver: ThreeWayResolverIndex
}): ParsedImportRow {
  const {
    rowIndex,
    sheetName,
    rawName,
    preferredErpName,
    rawUnit,
    rawQty,
    rawRate,
    rawAmount,
    rawDate,
    rawSupplierOrRecipient,
    rawNotesOrSlip,
    resolver,
  } = params

  const candidateLookupName =
    preferredErpName &&
    preferredErpName.trim() &&
    !/^unmatched/i.test(preferredErpName.trim())
      ? preferredErpName.trim()
      : rawName

  const res = resolveThreeWayIngredient(candidateLookupName, resolver)
  const matched = res.ingredient
  const canonicalUnit = matched ? getCanonicalIngredientUnit(matched) : rawUnit
  const converted = matched
    ? convertStockUnitQty(rawQty, rawUnit, canonicalUnit, matched)
    : { qty: rawQty, factor: 1 }

  const effectiveRate =
    rawRate && rawRate > 0
      ? rawRate
      : matched
      ? getEffectiveIngredientPrice(matched, rawDate).price
      : 0

  return {
    rowIndex,
    sheetName,
    rawName,
    rawUnit,
    rawQty,
    rawRate: effectiveRate,
    rawAmount,
    rawDate,
    rawSupplierOrRecipient,
    rawNotesOrSlip,
    matchedIngredientId: matched?.id || null,
    matchedIngredientName: matched?.name || "",
    canonicalUnit,
    convertedQty: converted.qty,
    conversionNote: converted.conversionNote,
    matchedBy: res.matchedBy,
    confidence: res.confidence,
    candidates: res.candidates.map((c) => ({
      id: c.ingredient.id,
      name: c.ingredient.name,
      unit: getCanonicalIngredientUnit(c.ingredient),
      score: c.score,
    })),
  }
}

/**
 * Extracts rows from a single Excel worksheet — supports flat sheets,
 * linked template sheets (with Auto ERP Name), dual-department daily sheets
 * (e.g. Sweet + Bakery side-by-side Qty columns), and wide date-matrix sheets.
 */
function extractRowsFromWorksheet(
  XLSX: typeof import("xlsx"),
  ws: import("xlsx").WorkSheet,
  sheetName: string,
  opts: SheetExtractOptions
): ParsedImportRow[] {
  const matrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: "" })
  if (!matrix || matrix.length === 0) return []

  // Detect header row among first 8 rows
  let headerRowIdx = 0
  let bestScore = -1
  const maxProbe = Math.min(8, matrix.length)
  for (let r = 0; r < maxProbe; r++) {
    const cells = (matrix[r] || []).map((c) => normalizeHeader(c))
    let score = 0
    if (
      cells.some((c) =>
        [
          "erpname",
          "erpingredient",
          "erpingredientname",
          "mainingredient",
          "itemname",
          "ingredientname",
          "rawstoreerpitename",
          "rawstoreerpitemname",
          "particulars",
        ].includes(c)
      )
    ) {
      score += 5
    } else if (cells.some((c) => c === "item" || c === "ingredient" || c === "description")) {
      score += 3
    }
    if (cells.some((c) => c.includes("qty") || c.includes("quantity") || c === "unit")) score += 3
    if (cells.some((c) => c === "date" || c === "effectivedate")) score += 2
    if (score > bestScore) {
      bestScore = score
      headerRowIdx = r
    }
  }

  const rawHeaders = (matrix[headerRowIdx] || []).map((c) => String(c || "").trim())
  if (rawHeaders.every((h) => !h)) return []

  const groupRow = headerRowIdx > 0 ? (matrix[headerRowIdx - 1] || []) : []
  // Check top row (row 0) for an embedded sheet-level date (e.g. Sweet/Bakery row 0 col 0 = 46357)
  const sheetTopDate = parseExcelDateValue(matrix[0]?.[0], opts.defaultDate, XLSX)
  const sheetTabDate = parseExcelDateValue(sheetName, opts.defaultDate, XLSX)
  const sheetFallbackDate = sheetTabDate || sheetTopDate || opts.defaultDate

  // Propagate merged-style group labels across header columns (e.g. Sweet -> col 5,6; Bakery -> col 7,8)
  const effectiveGroupLabel: string[] = []
  let activeGroup = ""
  for (let c = 0; c < rawHeaders.length; c++) {
    const gVal = String(groupRow[c] || "").trim()
    if (gVal && !parseExcelDateValue(gVal, opts.defaultDate, XLSX)) {
      activeGroup = gVal
    }
    effectiveGroupLabel[c] = activeGroup
  }

  const nameIdx = (() => {
    const idx = findColumnIndex(rawHeaders, [
      "rawstoreerpitemname",
      "itemnameerpstoresql",
      "erpingredientname",
      "erpingredient",
      "erpname",
      "mainingredient",
      "itemname",
      "ingredientname",
      "ingredient",
      "item",
      "particulars",
      "description",
      "name",
    ])
    return idx >= 0 ? idx : 0
  })()

  const autoErpIdx = findColumnIndex(rawHeaders, ["autoerpname", "matchedIngredientName", "matched erp name".replace(/\s+/g, "")])
  const unitIdx = findColumnIndex(rawHeaders, ["erpunit", "unit", "uom", "inputunit", "purchaseunit", "baseunit"])
  const rateIdx = findColumnIndex(rawHeaders, ["effectiverate", "rate", "price", "unitrate", "rateinr", "cost"])
  const amtIdx = findColumnIndex(rawHeaders, ["amount", "totalamount", "openingamount", "value", "netamount", "amt"])
  const dateIdx = findColumnIndex(rawHeaders, ["date", "entrydate", "effectivedate", "billdate"])
  const partyIdx = findColumnIndex(rawHeaders, [
    "issuedtoservicedeptclient",
    "issuedto",
    "suppliervendor",
    "supplier",
    "vendor",
    "recipient",
    "department",
  ])
  const notesIdx = findColumnIndex(rawHeaders, ["slipnotes", "notes", "reason", "remarks", "billinvoiceno", "invoiceno", "billno", "slipno"])

  // Detect wide date columns (e.g. 01-Dec, 02-Dec-26, 2026-12-03, or serial date headers)
  const dateColumns: Array<{ colIdx: number; isoDate: string }> = []
  rawHeaders.forEach((h, cIdx) => {
    if (cIdx === nameIdx || cIdx === unitIdx || cIdx === rateIdx || cIdx === dateIdx) return
    const parsedColDate = parseExcelDateValue(matrix[headerRowIdx]?.[cIdx] ?? h, opts.defaultDate, XLSX)
    if (parsedColDate) {
      dateColumns.push({ colIdx: cIdx, isoDate: parsedColDate })
    }
  })

  // Detect multiple Qty columns (e.g. Sweet Qty + Bakery Qty, or Opening Qty + Pur Qty + Issue Qty)
  const qtyColumns: Array<{ colIdx: number; group: string; norm: string }> = []
  rawHeaders.forEach((h, cIdx) => {
    const n = normalizeHeader(h)
    if (
      [
        "qty",
        "quantity",
        "openingqty",
        "purchaseqty",
        "purqty",
        "consumptionqty",
        "issueqty",
        "opening",
        "purchase",
        "consumption",
        "issue",
      ].includes(n)
    ) {
      qtyColumns.push({ colIdx: cIdx, group: effectiveGroupLabel[cIdx] || "", norm: n })
    }
  })

  // Filter qtyColumns intelligently when a daily sheet packs Opening + Purchase + Issue side by side
  let selectedQtyCols = qtyColumns
  if (qtyColumns.length > 1) {
    if (opts.modeHint === "purchase") {
      const purchOnly = qtyColumns.filter(
        (q) =>
          q.norm.includes("pur") ||
          /s\.?b\.?a|purch/i.test(q.group)
      )
      if (purchOnly.length > 0) selectedQtyCols = purchOnly
    } else if (opts.modeHint === "opening") {
      const openOnly = qtyColumns.filter((q) => q.norm.includes("open") || /open/i.test(q.group))
      if (openOnly.length > 0) selectedQtyCols = openOnly
    } else {
      // Issue / Consumption mode: exclude Opening / Closing / Purchase helper columns
      const issueOnly = qtyColumns.filter(
        (q) =>
          !q.norm.includes("open") &&
          !q.norm.includes("clos") &&
          !q.norm.includes("pur") &&
          !/open|clos|purch/i.test(q.group)
      )
      if (issueOnly.length > 0) selectedQtyCols = issueOnly
    }
  }

  const results: ParsedImportRow[] = []

  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const rowArr = matrix[r] || []
    const rawName = String(rowArr[nameIdx] || "").trim()
    if (
      !rawName ||
      /^total$/i.test(rawName) ||
      /^grand\s*total/i.test(rawName) ||
      /^auto\s*erp\s*name$/i.test(rawName)
    ) {
      continue
    }

    const preferredErpName = autoErpIdx >= 0 ? String(rowArr[autoErpIdx] || "").trim() : undefined
    const rawUnit = normalizeUnitLabel(unitIdx >= 0 ? String(rowArr[unitIdx] || "") : "Kg")
    const rawRate = rateIdx >= 0 ? parseExcelNumber(rowArr[rateIdx]) : undefined
    const rawAmount = amtIdx >= 0 ? parseExcelNumber(rowArr[amtIdx]) : undefined
    const parsedRowDate =
      dateIdx >= 0 ? parseExcelDateValue(rowArr[dateIdx], sheetFallbackDate, XLSX) : undefined
    const rowDate = parsedRowDate || sheetFallbackDate
    const rawParty = partyIdx >= 0 ? String(rowArr[partyIdx] || "").trim() : undefined
    const rawNotes = notesIdx >= 0 ? String(rowArr[notesIdx] || "").trim() : undefined

    // Case 1: Wide Date-Matrix sheet (multiple date columns)
    if (dateColumns.length >= 2 && selectedQtyCols.length === 0) {
      for (const dc of dateColumns) {
        const qVal = parseExcelNumber(rowArr[dc.colIdx])
        if (qVal <= 0) continue
        results.push(
          buildParsedRow({
            rowIndex: r + 1,
            sheetName,
            rawName,
            preferredErpName,
            rawUnit,
            rawQty: qVal,
            rawRate,
            rawDate: dc.isoDate,
            rawSupplierOrRecipient: rawParty,
            rawNotesOrSlip: rawNotes,
            resolver: opts.resolver,
          })
        )
      }
      continue
    }

    // Case 2: Multi-department columns on the same sheet row (e.g. Sweet Qty + Bakery Qty)
    if (selectedQtyCols.length > 1) {
      for (const qc of selectedQtyCols) {
        const qVal = parseExcelNumber(rowArr[qc.colIdx])
        if (qVal <= 0) continue
        const deptHint = qc.group && !/^qty|issue\s*qty$/i.test(qc.group) ? qc.group : rawParty
        results.push(
          buildParsedRow({
            rowIndex: r + 1,
            sheetName,
            rawName,
            preferredErpName,
            rawUnit,
            rawQty: qVal,
            rawRate,
            rawDate: rowDate,
            rawSupplierOrRecipient: deptHint || rawParty,
            rawNotesOrSlip: rawNotes,
            resolver: opts.resolver,
          })
        )
      }
      continue
    }

    // Case 3: Standard single-Qty column row
    const qtyCol = selectedQtyCols[0]?.colIdx ?? -1
    const rawQtyCell = qtyCol >= 0 ? rowArr[qtyCol] : ""
    const rawQty = qtyCol >= 0 ? parseExcelNumber(rawQtyCell) : 0
    if (opts.modeHint === "opening") {
      if (String(rawQtyCell ?? "").trim() === "" || rawQty < 0) continue
    } else if (rawQty <= 0) {
      continue
    }

    results.push(
      buildParsedRow({
        rowIndex: r + 1,
        sheetName,
        rawName,
        preferredErpName,
        rawUnit,
        rawQty,
        rawRate,
        rawAmount: rawAmount && rawAmount > 0 ? rawAmount : undefined,
        rawDate: rowDate,
        rawSupplierOrRecipient: rawParty,
        rawNotesOrSlip: rawNotes,
        resolver: opts.resolver,
      })
    )
  }

  return results
}

/**
 * Inspects an uploaded Excel file's sheet tabs so the UI can let a user upload
 * a single tab, all daily tabs at once, or the full Linked Master Workbook.
 */
export async function inspectStockWorkbookSheets(
  file: File,
  defaultDate: string
): Promise<{
  sheets: WorkbookSheetSummary[]
  hasLinkedMasterTabs: boolean
}> {
  const XLSX = await import("xlsx")
  const buffer = await file.arrayBuffer()
  const wb = XLSX.read(buffer, { type: "array" })

  const sheets: WorkbookSheetSummary[] = wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name]
    const ref = ws?.["!ref"] ? XLSX.utils.decode_range(ws["!ref"]) : null
    const rowCount = ref ? Math.max(0, ref.e.r - ref.s.r) : 0
    return {
      name,
      rowCount,
      inferredDate: parseExcelDateValue(name, defaultDate, XLSX),
      isSummaryOrRef: SUMMARY_OR_REF_SHEET_RE.test(name.trim()),
    }
  })

  const lowerNames = new Set(wb.SheetNames.map((n) => n.trim().toLowerCase()))
  const hasLinkedMasterTabs =
    lowerNames.has("daily_purchases") || lowerNames.has("daily_issues") || lowerNames.has("opening_stock")

  return { sheets, hasLinkedMasterTabs }
}

/**
 * Parses an uploaded Excel/CSV file for Opening Stock, Purchase, Consumption, or Issues,
 * supporting single sheets, specific sheet selection, OR `"__ALL_DATA__"` across all daily sheets.
 */
export async function parseStockImportFile(params: {
  file: File
  defaultDate: string
  resolver: ThreeWayResolverIndex
  sheetSelection?: string
  modeHint?: "opening" | "purchase" | "consumption" | "issue"
}): Promise<{ sheetName: string; rows: ParsedImportRow[]; parsedSheets: string[] }> {
  const { file, defaultDate, resolver, sheetSelection, modeHint } = params
  const XLSX = await import("xlsx")
  const buffer = await file.arrayBuffer()
  const wb = XLSX.read(buffer, { type: "array" })
  if (wb.SheetNames.length === 0) return { sheetName: "", rows: [], parsedSheets: [] }

  let targetSheets: string[] = []
  if (sheetSelection === "__ALL_DATA__") {
    targetSheets = wb.SheetNames.filter((n) => !SUMMARY_OR_REF_SHEET_RE.test(n.trim()))
  } else if (sheetSelection && wb.SheetNames.includes(sheetSelection)) {
    targetSheets = [sheetSelection]
  } else {
    // Smart auto-default: if sheet 0 is SUMMERY/Visual_Dashboard and mode matches a known tab or dated tabs exist, pick all dated/matching sheets!
    const lowerMap = new Map(wb.SheetNames.map((n) => [n.trim().toLowerCase(), n]))
    if (modeHint === "opening" && lowerMap.has("opening_stock")) {
      targetSheets = [lowerMap.get("opening_stock")!]
    } else if (modeHint === "purchase" && lowerMap.has("daily_purchases")) {
      targetSheets = [lowerMap.get("daily_purchases")!]
    } else if ((modeHint === "issue" || modeHint === "consumption") && lowerMap.has("daily_issues")) {
      targetSheets = [lowerMap.get("daily_issues")!]
    } else {
      const nonSummarySheets = wb.SheetNames.filter((n) => !SUMMARY_OR_REF_SHEET_RE.test(n.trim()))
      const datedTabs = nonSummarySheets.filter((n) => Boolean(parseExcelDateValue(n, defaultDate, XLSX)))
      if (datedTabs.length >= 2) {
        targetSheets = datedTabs
      } else {
        targetSheets = [nonSummarySheets[0] || wb.SheetNames[0]]
      }
    }
  }

  const allRows: ParsedImportRow[] = []
  for (const sName of targetSheets) {
    const ws = wb.Sheets[sName]
    if (!ws) continue
    const extracted = extractRowsFromWorksheet(XLSX, ws, sName, {
      defaultDate,
      resolver,
      modeHint,
    })
    allRows.push(...extracted)
  }

  // Re-index preview rows sequentially across merged multi-sheet reads so React keys & edits stay unique
  const rows = allRows.map((r, i) => ({
    ...r,
    rowIndex: i + 1,
  }))

  const label =
    targetSheets.length > 1
      ? `${targetSheets.length} Sheets (${targetSheets[0]} .. ${targetSheets[targetSheets.length - 1]})`
      : targetSheets[0] || wb.SheetNames[0]

  return { sheetName: label, rows, parsedSheets: targetSheets }
}

/**
 * Parses a Multi-Date Linked Master Workbook (containing `Opening_Stock`, `Daily_Purchases`,
 * and `Daily_Issues`) in one pass so a layman can upload Opening + Purchases + Issues together.
 */
export async function parseMasterWorkbookAll(params: {
  file: File
  defaultDate: string
  resolver: ThreeWayResolverIndex
}): Promise<ParsedMasterWorkbookResult> {
  const { file, defaultDate, resolver } = params
  const XLSX = await import("xlsx")
  const buffer = await file.arrayBuffer()
  const wb = XLSX.read(buffer, { type: "array" })

  const findTab = (candidates: string[]) =>
    wb.SheetNames.find((n) => candidates.includes(n.trim().toLowerCase()))

  const openingRows: ParsedImportRow[] = []
  const purchaseRows: ParsedImportRow[] = []
  let issueRows: ParsedImportRow[] = []

  // Primary Unified Ledger Sheet: All_Transactions (`Date | Dept | Type | Cat | Item | Rate | Qty | Amount | Supplier | Service`)
  const txTab = findTab(["all_transactions", "all transactions", "transactions", "ledger"])
  if (txTab) {
    const txMatrix = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[txTab], { header: 1, defval: "" })
    const hdrRow = txMatrix.findIndex((r) => {
      const norms = (r || []).map((c) => normalizeHeader(c))
      return norms.includes("type") && norms.some((h) => h === "item" || h.includes("itemname"))
    })
    if (hdrRow >= 0) {
      const hdrs = (txMatrix[hdrRow] || []).map((c) => normalizeHeader(c))
      const iDate = hdrs.findIndex((h) => h === "date")
      const iDept = hdrs.findIndex((h) => h === "dept" || h === "department")
      const iType = hdrs.findIndex((h) => h === "type")
      const iItem = hdrs.findIndex((h) => h === "item" || h.includes("itemname"))
      const iRate = hdrs.findIndex((h) => h === "rate")
      const iQty = hdrs.findIndex((h) => h === "qty")
      const iAmt = hdrs.findIndex((h) => h === "amount" || h === "amt")
      const iSupp = hdrs.findIndex((h) => h === "supplier")
      const iSvc = hdrs.findIndex((h) => h === "service")
      const iErp = hdrs.findIndex((h) => h.includes("erplink") || h.includes("autoerp"))

      for (let r = hdrRow + 1; r < txMatrix.length; r++) {
        const rowArr = txMatrix[r] || []
        const rawName = String(rowArr[iItem] || "").trim()
        const qty = parseExcelNumber(rowArr[iQty])
        if (!rawName || qty <= 0) continue
        const rowType = String(rowArr[iType] || "Consumption").trim().toLowerCase()
        const rowDate = parseExcelDateValue(rowArr[iDate], defaultDate, XLSX) || defaultDate
        const prefErp = iErp >= 0 ? String(rowArr[iErp] || "").trim() : ""
        const rawDept = iDept >= 0 ? String(rowArr[iDept] || "").trim() : ""
        const rawSvc = iSvc >= 0 ? String(rowArr[iSvc] || "").trim() : ""
        const rawSupp = iSupp >= 0 ? String(rowArr[iSupp] || "").trim() : ""
        const rate = iRate >= 0 ? parseExcelNumber(rowArr[iRate]) : undefined
        const amt = iAmt >= 0 ? parseExcelNumber(rowArr[iAmt]) : undefined

        let targetParty = rawSupp || rawDept || rawSvc
        if (rowType.includes("consum") || rowType.includes("issue")) {
          const isGenericKitchen = /^kitchen|main\s*kitchen$/i.test(rawDept)
          targetParty = isGenericKitchen && rawSvc ? rawSvc : rawDept || rawSvc
        }

        const built = buildParsedRow({
          rowIndex: r + 1,
          sheetName: txTab,
          rawName,
          preferredErpName: prefErp && !/^(not\s*found|unmatched)/i.test(prefErp) ? prefErp : undefined,
          rawUnit: "Kg",
          rawQty: qty,
          rawRate: rate && rate > 0 ? rate : undefined,
          rawAmount: amt && amt > 0 ? amt : undefined,
          rawDate: rowDate,
          rawSupplierOrRecipient: targetParty || undefined,
          rawNotesOrSlip: rawDept && rawSvc && rawDept !== targetParty ? `${rawDept} · ${rawSvc}` : undefined,
          resolver,
        })
        if (rowType.includes("open")) openingRows.push(built)
        else if (rowType.includes("purch")) purchaseRows.push(built)
        else issueRows.push(built)
      }
    }
  }

  // Legacy Multi-Tab Support (`Opening_Stock`, `Daily_Purchases`, `Daily_Issues`, `Daily_Entry`, or dated tabs)
  const openTab = findTab(["opening_stock", "opening stock", "opening"])
  const purchTab = findTab(["daily_purchases", "purchases", "purchase", "direct purchase"])
  const issueTab = findTab(["daily_issues", "issues", "issues (consumption)", "daily_issues_consumption", "consumption"])

  if (openTab) {
    openingRows.push(
      ...extractRowsFromWorksheet(XLSX, wb.Sheets[openTab], openTab, {
        defaultDate,
        resolver,
        modeHint: "opening",
      })
    )
  }

  if (purchTab) {
    purchaseRows.push(
      ...extractRowsFromWorksheet(XLSX, wb.Sheets[purchTab], purchTab, {
        defaultDate,
        resolver,
        modeHint: "purchase",
      })
    )
  }

  if (issueTab) {
    issueRows.push(
      ...extractRowsFromWorksheet(XLSX, wb.Sheets[issueTab], issueTab, {
        defaultDate,
        resolver,
        modeHint: "issue",
      })
    )
  } else if (!txTab) {
    // Fallback: collect any daily dated sheets (`01-Dec-26`, `02-Dec-26`, ...)
    const dailyTabs = wb.SheetNames.filter(
      (n) => !SUMMARY_OR_REF_SHEET_RE.test(n.trim()) && Boolean(parseExcelDateValue(n, defaultDate, XLSX))
    )
    for (const tab of dailyTabs) {
      issueRows.push(
        ...extractRowsFromWorksheet(XLSX, wb.Sheets[tab], tab, {
          defaultDate,
          resolver,
          modeHint: "issue",
        })
      )
    }
  }

  // Also parse combined Daily_Entry tab if layman added Purchase / Issue rows there
  const entryTab = findTab(["daily_entry", "daily entry"])
  if (entryTab) {
    const entryMatrix = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[entryTab], { header: 1, defval: "" })
    const hdrRow = entryMatrix.findIndex((r) =>
      (r || []).some((c) => normalizeHeader(c) === "type")
    )
    if (hdrRow >= 0) {
      const hdrs = (entryMatrix[hdrRow] || []).map((c) => normalizeHeader(c))
      const iDate = hdrs.findIndex((h) => h === "date")
      const iType = hdrs.findIndex((h) => h === "type")
      const iItem = hdrs.findIndex((h) => h.includes("anyitemname") || h.includes("itemname"))
      const iQty = hdrs.findIndex((h) => h === "qty")
      const iUnit = hdrs.findIndex((h) => h === "unit")
      const iParty = hdrs.findIndex((h) => h.includes("supplier") || h.includes("issuedto"))
      const iNotes = hdrs.findIndex((h) => h.includes("notes") || h.includes("invoice") || h.includes("slip"))
      const iErp = hdrs.findIndex((h) => h.includes("autoerpname"))

      for (let r = hdrRow + 1; r < entryMatrix.length; r++) {
        const rowArr = entryMatrix[r] || []
        const rawName = String(rowArr[iItem] || "").trim()
        const qty = parseExcelNumber(rowArr[iQty])
        if (!rawName || qty <= 0) continue
        const rowType = String(rowArr[iType] || "Issue").trim().toLowerCase()
        const rowDate = parseExcelDateValue(rowArr[iDate], defaultDate, XLSX) || defaultDate
        const prefErp = iErp >= 0 ? String(rowArr[iErp] || "").trim() : ""
        const built = buildParsedRow({
          rowIndex: r + 1,
          sheetName: entryTab,
          rawName,
          preferredErpName: prefErp && !/^not\s*found/i.test(prefErp) ? prefErp : undefined,
          rawUnit: normalizeUnitLabel(iUnit >= 0 ? String(rowArr[iUnit] || "") : "Kg"),
          rawQty: qty,
          rawDate: rowDate,
          rawSupplierOrRecipient: iParty >= 0 ? String(rowArr[iParty] || "").trim() : undefined,
          rawNotesOrSlip: iNotes >= 0 ? String(rowArr[iNotes] || "").trim() : undefined,
          resolver,
        })
        if (rowType.includes("purch")) purchaseRows.push(built)
        else issueRows.push(built)
      }
    }
  }

  return {
    sheetNames: wb.SheetNames,
    openingRows: openingRows.map((r, i) => ({ ...r, rowIndex: i + 1 })),
    purchaseRows: purchaseRows.map((r, i) => ({ ...r, rowIndex: i + 1 })),
    issueRows: issueRows.map((r, i) => ({ ...r, rowIndex: i + 1 })),
  }
}

/**
 * Exports a clean styled multi-sheet Excel report matching the Closing Stock Automation format:
 * 1. Closing Stock (Quantity Wise)
 * 2. Closing Amount (Amount Wise ₹)
 * 3. Purchases Ledger
 * 4. Consumption Ledger
 * 5. Random Issues Ledger
 */
export async function downloadStockReportExcel(params: {
  fromDate: string
  toDate: string
  ledger: StockLedgerSummary
  rowsToExport: StockLedgerRow[]
  purchases: StockPurchaseEntry[]
  consumptions: StockConsumptionEntry[]
  issues: StockIssueEntry[]
  ingredientsById?: Map<string, Ingredient>
}): Promise<void> {
  const { fromDate, toDate, rowsToExport, purchases, consumptions, issues } = params
  const ExcelJS = (await import("exceljs")).default
  const wb = new ExcelJS.Workbook()
  wb.creator = "INhouseFM Cookhouse Stock Management"
  wb.created = new Date()

  const headerFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FF1E293B" } }
  const headerFont = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 }
  const totalFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFE2E8F0" } }
  const negFont = { color: { argb: "FFB91C1C" }, bold: true }

  const styleHeader = (ws: any, colCount: number) => {
    const row = ws.getRow(1)
    row.height = 24
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c)
      cell.fill = headerFill
      cell.font = headerFont
      cell.alignment = { vertical: "middle", horizontal: c >= 5 ? "right" : "left" }
    }
    ws.views = [{ state: "frozen", ySplit: 1 }]
  }

  // ── 1. Closing Stock (Quantity Wise) ──
  const wsQty = wb.addWorksheet("Closing Stock")
  wsQty.columns = [
    { header: "S.No", key: "sno", width: 7 },
    { header: "ERP Ingredient Name", key: "name", width: 34 },
    { header: "Category", key: "cat", width: 20 },
    { header: "Unit", key: "unit", width: 10 },
    { header: "Rate (₹)", key: "rate", width: 12 },
    { header: "Opening Qty", key: "open", width: 14 },
    { header: "Purchase Qty", key: "purch", width: 14 },
    { header: "Consumption (Sum of Issues)", key: "cons", width: 24 },
    { header: "Closing Qty", key: "close", width: 14 },
  ]
  rowsToExport.forEach((r, idx) => {
    const rowIdx = idx + 2
    const excelRow = wsQty.addRow({
      sno: idx + 1,
      name: r.ingredientName,
      cat: r.categoryName,
      unit: r.unit,
      rate: r.rate,
      open: r.openingQty,
      purch: r.purchaseQty,
      cons: r.totalConsumptionQty,
      close: { formula: `F${rowIdx}+G${rowIdx}-H${rowIdx}`, result: r.closingQty },
    })
    excelRow.getCell(5).numFmt = "#,##0.00"
    ;[6, 7, 8, 9].forEach((c) => {
      excelRow.getCell(c).numFmt = "#,##0.000"
    })
    if (r.isNegative) {
      excelRow.getCell(9).font = negFont
    }
  })
  styleHeader(wsQty, 9)

  // ── 2. Closing Amount (Amount Wise ₹) ──
  const wsAmt = wb.addWorksheet("Closing Amount")
  wsAmt.columns = [
    { header: "S.No", key: "sno", width: 7 },
    { header: "ERP Ingredient Name", key: "name", width: 34 },
    { header: "Category", key: "cat", width: 20 },
    { header: "Unit", key: "unit", width: 10 },
    { header: "Rate (₹)", key: "rate", width: 12 },
    { header: "Opening Amt (₹)", key: "open", width: 16 },
    { header: "Purchase Amt (₹)", key: "purch", width: 16 },
    { header: "Consumption Amt (₹)", key: "cons", width: 20 },
    { header: "Closing Amt (₹)", key: "close", width: 16 },
  ]
  rowsToExport.forEach((r, idx) => {
    const rowIdx = idx + 2
    const excelRow = wsAmt.addRow({
      sno: idx + 1,
      name: r.ingredientName,
      cat: r.categoryName,
      unit: r.unit,
      rate: r.rate,
      open: r.openingAmount,
      purch: r.purchaseAmount,
      cons: r.totalConsumptionAmount,
      close: { formula: `F${rowIdx}+G${rowIdx}-H${rowIdx}`, result: r.closingAmount },
    })
    ;[5, 6, 7, 8, 9].forEach((c) => {
      excelRow.getCell(c).numFmt = "#,##0.00"
    })
    if (r.closingAmount < 0) {
      excelRow.getCell(9).font = negFont
    }
  })
  if (rowsToExport.length > 0) {
    const lastDataRow = rowsToExport.length + 1
    const totRow = wsAmt.addRow({
      sno: "",
      name: `GRAND TOTAL (${fromDate} to ${toDate})`,
      cat: "",
      unit: "",
      rate: "",
      open: { formula: `SUM(F2:F${lastDataRow})` },
      purch: { formula: `SUM(G2:G${lastDataRow})` },
      cons: { formula: `SUM(H2:H${lastDataRow})` },
      close: { formula: `SUM(I2:I${lastDataRow})` },
    })
    for (let c = 1; c <= 9; c++) {
      totRow.getCell(c).fill = totalFill
      totRow.getCell(c).font = { bold: true }
      if (c >= 6) totRow.getCell(c).numFmt = "#,##0.00"
    }
  }
  styleHeader(wsAmt, 9)

  // ── 3. Purchases ──
  const wsPurch = wb.addWorksheet("Purchases")
  wsPurch.columns = [
    { header: "Date", key: "date", width: 13 },
    { header: "ERP Ingredient Name", key: "name", width: 32 },
    { header: "Supplier", key: "supplier", width: 24 },
    { header: "Invoice / Bill No", key: "inv", width: 16 },
    { header: "Qty", key: "qty", width: 12 },
    { header: "Unit", key: "unit", width: 10 },
    { header: "Rate (₹)", key: "rate", width: 12 },
    { header: "Amount (₹)", key: "amt", width: 15 },
    { header: "Alias / Source", key: "src", width: 22 },
  ]
  purchases
    .filter((p) => p.date >= fromDate && p.date <= toDate)
    .forEach((p) => {
      wsPurch.addRow({
        date: p.date,
        name: p.ingredientName,
        supplier: p.supplierName || "",
        inv: p.invoiceNo || "",
        qty: p.qty,
        unit: p.unit,
        rate: p.rate,
        amt: p.amount,
        src: p.aliasUsed ? `${p.source} (${p.aliasUsed})` : p.source,
      })
    })
  styleHeader(wsPurch, 9)

  // ── 4. Issues & Consumption Register ──
  const wsIssues = wb.addWorksheet("Issues (Consumption)")
  wsIssues.columns = [
    { header: "Date", key: "date", width: 13 },
    { header: "ERP Ingredient Name", key: "name", width: 32 },
    { header: "Category", key: "cat", width: 18 },
    { header: "Department / Site", key: "to", width: 24 },
    { header: "Company / Building", key: "site", width: 24 },
    { header: "Slip No", key: "slip", width: 14 },
    { header: "Qty", key: "qty", width: 12 },
    { header: "Unit", key: "unit", width: 10 },
    { header: "Rate (₹)", key: "rate", width: 12 },
    { header: "Amount (₹)", key: "amt", width: 15 },
    { header: "Reason / Notes", key: "reason", width: 28 },
  ]
  issues
    .filter((i) => i.date >= fromDate && i.date <= toDate)
    .forEach((i) => {
      const siteLabel = i.serviceName
        ? i.subServiceName
          ? `Service: ${i.serviceName} · ${i.subServiceName}`
          : `Service: ${i.serviceName}`
        : i.companyName
          ? i.buildingName
            ? `Client: ${i.companyName} · ${i.buildingName}`
            : `Client: ${i.companyName}`
          : `Dept: ${i.departmentName || i.issuedTo}`
      wsIssues.addRow({
        date: i.date,
        name: i.ingredientName,
        cat: i.issueCategory,
        to: i.departmentName || i.serviceName || i.issuedTo,
        site: siteLabel,
        slip: i.slipNo || "",
        qty: i.qty,
        unit: i.unit,
        rate: i.rate,
        amt: i.amount,
        reason: i.reason,
      })
    })
  consumptions
    .filter((c) => c.date >= fromDate && c.date <= toDate)
    .forEach((c) => {
      wsIssues.addRow({
        date: c.date,
        name: c.ingredientName,
        cat: c.source,
        to: "Main Kitchen",
        site: "InHouse Dept",
        slip: "",
        qty: c.qty,
        unit: c.unit,
        rate: c.rate,
        amt: c.amount,
        reason: c.notes || "",
      })
    })
  styleHeader(wsIssues, 11)

  const outBuf = await wb.xlsx.writeBuffer()
  const blob = new Blob([outBuf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `INhouseFM_Stock_Report_${fromDate}_to_${toDate}.xlsx`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export interface BuildMultiDateWorkbookParams {
  monthIso: string
  fromDate: string
  toDate: string
  ingredients: Ingredient[]
  templates: Template[]
  storeAliasesByMaster: Record<string, string[]>
  sqlAliasesByMaster: Record<string, string[]>
  ledgerRows?: StockLedgerRow[]
  snapshots?: StockOpeningSnapshot[]
  purchases?: StockPurchaseEntry[]
  issues?: StockIssueEntry[]
  services?: Array<{ name: string }>
  departments?: Array<{ name: string }>
  companies?: Array<{ name: string }>
  landingTab?: "Setup_Sources" | "Date_Report" | "Visual_Dashboard" | "Date_Wise_Sheet"
  serviceFilter?: string
  displayMode?: "both" | "qty" | "amount"
}

function colLetter(colIdx1: number): string {
  let n = colIdx1
  let s = ""
  while (n > 0) {
    const rem = (n - 1) % 26
    s = String.fromCharCode(65 + rem) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

function isoToUtcDate(iso: string): Date {
  const m = String(iso || "2026-12-01").match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return new Date(Date.UTC(2026, 11, 1))
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
}

function getMonthDaysIso(monthIso: string): string[] {
  const m = String(monthIso || "").match(/^(\d{4})-(\d{2})/)
  const year = m ? Number(m[1]) : 2026
  const month = m ? Number(m[2]) : 12
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const days: string[] = []
  for (let d = 1; d <= count; d++) {
    days.push(formatUtcIso(year, month, d))
  }
  return days
}

/**
 * Generates a clean, layman-friendly 6-sheet Stock Workbook (.xlsx) built on a single
 * unified 10-column ledger (`All_Transactions`) and 100% pure Excel formulas:
 * 1. `Setup_Sources` — Control center, Next-Date Source Intake Tracker, Master Dropdowns & VBA Macro
 * 2. `Date_Report` — Live Date-Wise Opening / Purchase / Dept & Service Consumption / Closing (W.Avg Rate)
 * 3. `Period_Summary` — Multi-date period rollup matching the exact Date_Report columns
 * 4. `All_Transactions` — Unified 10-col table (`Date | Dept | Type | Cat | Item | Rate | Qty | Amount | Supplier | Service`) + 3-Way Match & RED flags
 * 5. `Master_3Way` — Master Ingredients with Store & Old SQL 3-way aliases
 * 6. `Alias_Lookup` — Flat 3-way resolver lookup helper
 */
export async function buildLinkedMultiDateWorkbookBuffer(
  params: BuildMultiDateWorkbookParams
): Promise<Uint8Array> {
  const {
    monthIso,
    fromDate,
    toDate,
    ingredients,
    templates,
    storeAliasesByMaster,
    sqlAliasesByMaster,
    ledgerRows = [],
    snapshots = [],
    purchases = [],
    issues = [],
    services = [],
    departments = [],
    companies = [],
    landingTab = "Setup_Sources",
    serviceFilter = "ALL",
    displayMode = "both",
  } = params

  const ExcelJS = (await import("exceljs")).default
  const wb = new ExcelJS.Workbook()
  wb.creator = "INhouseFM Stock & Consumption"
  wb.created = new Date()
  wb.calcProperties.fullCalcOnLoad = true

  const navyFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FF0F172A" } }
  const slateFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FF1E293B" } }
  const subHeaderFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFE2E8F0" } }
  const yellowInputFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFFEF9C3" } }
  const softBlueFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFEFF6FF" } }
  const softEmeraldFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFECFDF5" } }
  const softRoseFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFFFF1F2" } }
  const whiteFont = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 }
  const titleFont = { bold: true, color: { argb: "FFFFFFFF" }, size: 12 }
  const thinBorder = {
    top: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    left: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    bottom: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    right: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
  }

  const templateMap = new Map(templates.map((t) => [t.id, t.name || "General"]))
  const ledgerById = new Map(ledgerRows.map((r) => [r.ingredientId, r]))
  const snapshotIngIds = new Set(snapshots.map((s) => s.ingredientId))

  // Deduplicate ingredients by canonical trimmed name so Excel SUMIFS never double-counts identical names
  const ingByNameKey = new Map<string, Ingredient>()
  for (const ing of ingredients) {
    const k = (ing.name || "").trim().toLowerCase()
    if (!k) continue
    const prev = ingByNameKey.get(k)
    if (!prev) {
      ingByNameKey.set(k, ing)
      continue
    }
    const curScore =
      (ledgerById.get(ing.id)?.hasActivity ? 4 : 0) +
      (snapshotIngIds.has(ing.id) ? 2 : 0) +
      ((getEffectiveIngredientPrice(ing, toDate).price || 0) > 0 ? 1 : 0)
    const prevScore =
      (ledgerById.get(prev.id)?.hasActivity ? 4 : 0) +
      (snapshotIngIds.has(prev.id) ? 2 : 0) +
      ((getEffectiveIngredientPrice(prev, toDate).price || 0) > 0 ? 1 : 0)
    if (curScore > prevScore) {
      ingByNameKey.set(k, ing)
    }
  }
  const sortedIngredients = Array.from(ingByNameKey.values()).sort((a, b) =>
    (a.name || "").localeCompare(b.name || "")
  )
  const baseRateOf = (ing: Ingredient): number => {
    const lr = ledgerById.get(ing.id)
    if (lr && lr.rate > 0) return lr.rate
    return getEffectiveIngredientPrice(ing, toDate).price || 0
  }
  const monthDays = getMonthDaysIso(monthIso)
  const monthStart = monthDays[0] || `${monthIso}-01`
  const monthEnd = monthDays[monthDays.length - 1] || `${monthIso}-31`

  // Master Dropdown Lists (Depts, Services, combined Filter List)
  const deptSet = new Set<string>()
  const svcSet = new Set<string>()
  const addTo = (set: Set<string>, v?: string) => {
    const clean = String(v || "").trim()
    if (clean) set.add(clean)
  }
  ;["Kitchen", "FS", "Food Sauda", "SBI", "Sweet", "Bakery", "Ba+Sw", "Amdocs", "Personal", "Tuck Shop"].forEach((d) =>
    addTo(deptSet, d)
  )
  departments.forEach((d) => addTo(deptSet, d.name))
  companies.forEach((c) => addTo(deptSet, c.name))
  ;["Breakfast", "Lunch", "Snacks", "Dinner", "Tuck shop", "Daily", "Weekly", "Event"].forEach((s) =>
    addTo(svcSet, s)
  )
  services.forEach((s) => addTo(svcSet, s.name))
  issues
    .filter((i) => i.date >= monthStart && i.date <= monthEnd)
    .forEach((i) => {
      if (i.departmentName) addTo(deptSet, i.departmentName)
      if (i.companyName) addTo(deptSet, i.companyName)
      if (i.serviceName) addTo(svcSet, i.serviceName)
    })

  const typeList = ["Opening", "Purchase", "Consumption"]
  const deptList = Array.from(deptSet)
  const svcList = Array.from(svcSet)
  const filterOptions = ["ALL", ...Array.from(new Set([...svcList, ...deptList]))]
  const displayModeList = ["Both (Qty + ₹)", "Quantity Only", "Amount Only (₹)"]
  const defaultDisplayModeLabel =
    displayMode === "qty" ? "Quantity Only" : displayMode === "amount" ? "Amount Only (₹)" : "Both (Qty + ₹)"

  // Build 3-Way Alias Lookup rows (ERP exact takes precedence over Store and Old SQL)
  const aliasSeen = new Set<string>()
  const aliasRows: Array<{
    alias: string
    erpName: string
    unit: string
    rate: number
    source: string
    category: string
  }> = []

  for (const ing of sortedIngredients) {
    const unit = getCanonicalIngredientUnit(ing)
    const rate = baseRateOf(ing)
    const cat = templateMap.get(ing.templateId) || "General"
    const key = ing.name.trim().toLowerCase()
    if (key && !aliasSeen.has(key)) {
      aliasSeen.add(key)
      aliasRows.push({ alias: ing.name.trim(), erpName: ing.name.trim(), unit, rate, source: "Main ERP", category: cat })
    }
  }
  for (const ing of sortedIngredients) {
    const unit = getCanonicalIngredientUnit(ing)
    const rate = baseRateOf(ing)
    const cat = templateMap.get(ing.templateId) || "General"
    for (const s of storeAliasesByMaster[ing.id] || []) {
      const k = s.trim().toLowerCase()
      if (k && !aliasSeen.has(k)) {
        aliasSeen.add(k)
        aliasRows.push({ alias: s.trim(), erpName: ing.name.trim(), unit, rate, source: "Store Alias", category: cat })
      }
    }
    for (const q of sqlAliasesByMaster[ing.id] || []) {
      const k = q.trim().toLowerCase()
      if (k && !aliasSeen.has(k)) {
        aliasSeen.add(k)
        aliasRows.push({ alias: q.trim(), erpName: ing.name.trim(), unit, rate, source: "Old SQL", category: cat })
      }
    }
  }
  const aliasLastRow = Math.max(2, aliasRows.length + 1)

  // Baseline Openings (only Day 1 / latest snapshot <= monthStart per ingredient; Day 2+ Opening calculates by formula)
  const monthSnapshots = snapshots.filter((s) => s.effectiveDate <= monthEnd)
  const latestBaselineByIng = new Map<string, StockOpeningSnapshot>()
  for (const s of [...monthSnapshots].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))) {
    if (s.effectiveDate <= monthStart) {
      latestBaselineByIng.set(s.ingredientId, s)
    }
  }
  const prefilledOpenings = Array.from(latestBaselineByIng.values()).sort((a, b) =>
    a.ingredientName.localeCompare(b.ingredientName)
  )
  const monthPurchases = purchases
    .filter((p) => p.date >= monthStart && p.date <= monthEnd)
    .sort((a, b) => a.date.localeCompare(b.date) || a.ingredientName.localeCompare(b.ingredientName))
  const monthIssues = issues
    .filter((i) => i.date >= monthStart && i.date <= monthEnd)
    .sort((a, b) => a.date.localeCompare(b.date) || a.ingredientName.localeCompare(b.ingredientName))

  type UnifiedTxRow = {
    date: string
    dept: string
    type: "Opening" | "Purchase" | "Consumption"
    item: string
    rate?: number
    qty: number
    supplier: string
    service: string
  }
  const unifiedTxRows: UnifiedTxRow[] = []
  prefilledOpenings.forEach((s) => {
    unifiedTxRows.push({
      date: s.effectiveDate,
      dept: "Kitchen",
      type: "Opening",
      item: s.ingredientName,
      rate: s.rate > 0 ? s.rate : 0,
      qty: s.openingQty,
      supplier: s.notes || "",
      service: "",
    })
  })
  monthPurchases.forEach((p) => {
    unifiedTxRows.push({
      date: p.date,
      dept: "Kitchen",
      type: "Purchase",
      item: p.ingredientName,
      rate: p.rate > 0 ? p.rate : 0,
      qty: p.qty,
      supplier: p.supplierName || "",
      service: "",
    })
  })
  monthIssues.forEach((i) => {
    let dept = "Kitchen"
    let svc = i.serviceName || ""
    if (i.companyName) {
      dept = i.companyName
      svc = svc || "Daily"
    } else if (i.departmentName && !/^main\s*kitchen$|^kitchen$/i.test(i.departmentName.trim())) {
      dept = i.departmentName
      svc = svc || "Daily"
    } else if (i.serviceName) {
      dept = "Kitchen"
      svc = i.serviceName
    } else if (i.issuedTo) {
      dept = i.issuedTo
      svc = "Daily"
    }
    unifiedTxRows.push({
      date: i.date,
      dept,
      type: "Consumption",
      item: i.ingredientName,
      qty: i.qty,
      supplier: i.slipNo || "",
      service: svc,
    })
  })
  const typeSortWeight: Record<UnifiedTxRow["type"], number> = { Opening: 0, Purchase: 1, Consumption: 2 }
  unifiedTxRows.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      typeSortWeight[a.type] - typeSortWeight[b.type] ||
      a.dept.localeCompare(b.dept) ||
      a.item.localeCompare(b.item)
  )

  const txEndRow = Math.max(2500, unifiedTxRows.length + 1000)
  const masterEndRow = Math.max(3, 2 + sortedIngredients.length)
  const rptFirstRow = 5
  const rptLastRow = Math.max(5, 4 + sortedIngredients.length)
  const rptTotalRow = rptLastRow + 1
  const deptListEndRow = Math.max(12, 2 + deptList.length + 10)
  const svcListEndRow = Math.max(12, 2 + svcList.length + 10)
  const filterListEndRow = Math.max(12, 2 + filterOptions.length + 10)
  const dayListEndRow = 9 + monthDays.length

  const startOnDateReport = landingTab === "Date_Report" || landingTab === "Date_Wise_Sheet"
  const wsDateReport = startOnDateReport ? wb.addWorksheet("Date_Report") : null
  const wsSetup = wb.addWorksheet("Setup_Sources")
  const wsDateReportFinal = wsDateReport ?? wb.addWorksheet("Date_Report")
  const wsPeriod = wb.addWorksheet("Period_Summary")
  const wsTx = wb.addWorksheet("All_Transactions")
  const wsMaster = wb.addWorksheet("Master_3Way")
  const wsAlias = wb.addWorksheet("Alias_Lookup")

  // ── 6. Alias_Lookup ──────────────────────────────────────────────────────
  wsAlias.columns = [
    { header: "Any Name (ERP / Store / Old SQL)", key: "alias", width: 34 },
    { header: "Canonical ERP Name", key: "erp", width: 34 },
    { header: "Unit", key: "unit", width: 10 },
    { header: "Base Rate (₹)", key: "rate", width: 12 },
    { header: "Source", key: "source", width: 14 },
    { header: "Category", key: "cat", width: 20 },
  ]
  aliasRows.forEach((a) => {
    const r = wsAlias.addRow({ alias: a.alias, erp: a.erpName, unit: a.unit, rate: a.rate, source: a.source, cat: a.category })
    r.getCell(4).numFmt = "#,##0.00"
  })
  wsAlias.getRow(1).eachCell((c) => {
    c.fill = slateFill
    c.font = whiteFont
  })
  wsAlias.views = [{ state: "frozen", ySplit: 1 }]

  // ── 4. All_Transactions (Unified 10-Column Ledger + 3-Way Match & RED Flags) ──
  wsTx.mergeCells("A1:L1")
  wsTx.getCell("A1").value =
    "ALL TRANSACTIONS LEDGER (OPENING · PURCHASE · CONSUMPTION) — Add new dates in Yellow cells. Unrecognized items mark RED automatically!"
  wsTx.getCell("A1").fill = navyFill
  wsTx.getCell("A1").font = whiteFont
  wsTx.getRow(1).height = 24

  wsTx.getRow(2).values = [
    "Date",
    "Dept",
    "Type",
    "Cat",
    "Item",
    "Rate",
    "Qty",
    "Amount",
    "Supplier",
    "Service",
    "ERP Link (3-Way Auto)",
    "Status",
  ]
  wsTx.getRow(2).height = 24
  wsTx.getRow(2).eachCell((c) => {
    c.fill = slateFill
    c.font = whiteFont
  })
  wsTx.columns = [
    { width: 13 }, // A Date
    { width: 16 }, // B Dept
    { width: 14 }, // C Type
    { width: 18 }, // D Cat (formula)
    { width: 34 }, // E Item (3-way dropdown)
    { width: 12 }, // F Rate
    { width: 12 }, // G Qty
    { width: 15 }, // H Amount (formula)
    { width: 22 }, // I Supplier
    { width: 16 }, // J Service
    { width: 32 }, // K ERP Link (formula)
    { width: 16 }, // L Status (formula)
  ]

  for (let r = 3; r <= txEndRow; r++) {
    const tx = unifiedTxRows[r - 3]
    const row = wsTx.getRow(r)
    row.getCell(1).value = tx ? isoToUtcDate(tx.date) : null
    row.getCell(1).numFmt = "yyyy-mm-dd"
    row.getCell(2).value = tx ? tx.dept : null
    row.getCell(3).value = tx ? tx.type : null
    row.getCell(4).value = {
      formula: `IF(E${r}="","",IFERROR(INDEX(Master_3Way!$C$3:$C$${masterEndRow},MATCH(K${r},Master_3Way!$B$3:$B$${masterEndRow},0)),"NOT IN MASTER"))`,
    }
    row.getCell(5).value = tx ? tx.item : null
    if (tx && (tx.type === "Opening" || tx.type === "Purchase") && tx.rate && tx.rate > 0) {
      row.getCell(6).value = tx.rate
    } else {
      row.getCell(6).value = {
        formula: `IF(E${r}="","",IFERROR(INDEX(Master_3Way!$E$3:$E$${masterEndRow},MATCH(K${r},Master_3Way!$B$3:$B$${masterEndRow},0)),0))`,
      }
    }
    row.getCell(6).numFmt = "#,##0.00"
    row.getCell(7).value = tx ? tx.qty : null
    row.getCell(7).numFmt = "#,##0.000"
    row.getCell(8).value = { formula: `IF(E${r}="","",N(F${r})*N(G${r}))` }
    row.getCell(8).numFmt = "#,##0.00"
    row.getCell(9).value = tx ? tx.supplier : null
    row.getCell(10).value = tx ? tx.service : null
    row.getCell(11).value = {
      formula: `IF(E${r}="","",IFERROR(INDEX(Alias_Lookup!$B$2:$B$${aliasLastRow},MATCH(TRIM(E${r}),Alias_Lookup!$A$2:$A$${aliasLastRow},0)),"UNMATCHED"))`,
    }
    row.getCell(12).value = {
      formula: `IF(E${r}="","",IF(K${r}="UNMATCHED","NEW ITEM - RED","OK"))`,
    }

    ;[1, 2, 3, 5, 7, 9, 10].forEach((c) => {
      row.getCell(c).fill = yellowInputFill
      row.getCell(c).border = thinBorder
    })
    row.getCell(2).dataValidation = {
      type: "list",
      allowBlank: true,
      errorStyle: "warning",
      showErrorMessage: true,
      errorTitle: "Select Department",
      error: "Choose Dept (Kitchen, FS, SBI, Sweet, Bakery, Amdocs, Personal...) from dropdown.",
      formulae: [`Setup_Sources!$K$3:$K$${deptListEndRow}`],
    }
    row.getCell(3).dataValidation = {
      type: "list",
      allowBlank: true,
      errorStyle: "stop",
      showErrorMessage: true,
      errorTitle: "Select Transaction Type",
      error: "Choose Opening, Purchase, or Consumption.",
      formulae: [`Setup_Sources!$J$3:$J$5`],
    }
    row.getCell(5).dataValidation = {
      type: "list",
      allowBlank: true,
      errorStyle: "warning",
      showErrorMessage: true,
      errorTitle: "Not in Master 3-Way List",
      error: "Select an approved item from dropdown. Unlisted items highlight RED!",
      formulae: [`Alias_Lookup!$A$2:$A$${aliasLastRow}`],
    }
    row.getCell(10).dataValidation = {
      type: "list",
      allowBlank: true,
      errorStyle: "warning",
      showErrorMessage: true,
      errorTitle: "Select Service",
      error: "Choose Service (Breakfast, Lunch, Snacks, Dinner, Daily, Weekly...) from dropdown.",
      formulae: [`Setup_Sources!$L$3:$L$${svcListEndRow}`],
    }
  }
  wsTx.addConditionalFormatting({
    ref: `A3:L${txEndRow}`,
    rules: [
      {
        type: "expression",
        formulae: [`$K3="UNMATCHED"`],
        priority: 1,
        style: {
          fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFEE2E2" } },
          font: { color: { argb: "FFB91C1C" }, bold: true },
        },
      } as any,
    ],
  })
  wsTx.addConditionalFormatting({
    ref: `L3:L${txEndRow}`,
    rules: [
      {
        type: "containsText",
        operator: "containsText",
        text: "OK",
        priority: 2,
        style: {
          fill: softEmeraldFill,
          font: { color: { argb: "FF065F46" }, bold: true },
        },
      } as any,
    ],
  })
  wsTx.autoFilter = "A2:L2"
  wsTx.views = [{ state: "frozen", ySplit: 2 }]

  // Shared builder for `Date_Report` & `Period_Summary`
  const txDateRng = `All_Transactions!$A$3:$A$${txEndRow}`
  const txDeptRng = `All_Transactions!$B$3:$B$${txEndRow}`
  const txTypeRng = `All_Transactions!$C$3:$C$${txEndRow}`
  const txRateRng = `All_Transactions!$F$3:$F$${txEndRow}`
  const txQtyRng = `All_Transactions!$G$3:$G$${txEndRow}`
  const txAmtRng = `All_Transactions!$H$3:$H$${txEndRow}`
  const txSvcRng = `All_Transactions!$J$3:$J$${txEndRow}`
  const txErpRng = `All_Transactions!$K$3:$K$${txEndRow}`
  const mErpRng = `Master_3Way!$B$3:$B$${masterEndRow}`
  const mCatRng = `Master_3Way!$C$3:$C$${masterEndRow}`
  const mUnitRng = `Master_3Way!$D$3:$D$${masterEndRow}`
  const mRateRng = `Master_3Way!$E$3:$E$${masterEndRow}`
  const dayDropdownRef = `Setup_Sources!$A$10:$A$${dayListEndRow}`

  const populateReportSheet = (
    ws: any,
    mode: "single_date" | "period_range",
    bannerText: string
  ) => {
    ws.mergeCells("A1:Y1")
    ws.getCell("A1").value = bannerText
    ws.getCell("A1").fill = navyFill
    ws.getCell("A1").font = titleFont
    ws.getRow(1).height = 26

    let fromRef = "$C$2"
    let toRef = "$C$2"
    let filterRef = "$E$2"
    let modeRef = "$G$2"

    if (mode === "single_date") {
      ws.getCell("B2").value = "Report Date:"
      ws.getCell("B2").font = { bold: true }
      ws.getCell("C2").value = isoToUtcDate(toDate)
      ws.getCell("C2").numFmt = "yyyy-mm-dd"
      ws.getCell("C2").fill = yellowInputFill
      ws.getCell("C2").font = { bold: true }
      ws.getCell("C2").border = thinBorder
      ws.getCell("C2").dataValidation = {
        type: "list",
        allowBlank: false,
        formulae: [dayDropdownRef],
      }
      ws.getCell("D2").value = "Filter:"
      ws.getCell("D2").font = { bold: true }
      ws.getCell("E2").value = serviceFilter || "ALL"
      ws.getCell("E2").fill = yellowInputFill
      ws.getCell("E2").font = { bold: true }
      ws.getCell("E2").border = thinBorder
      ws.getCell("E2").dataValidation = {
        type: "list",
        allowBlank: false,
        formulae: [`Setup_Sources!$M$3:$M$${filterListEndRow}`],
      }
      ws.getCell("F2").value = "View Mode:"
      ws.getCell("F2").font = { bold: true }
      ws.getCell("G2").value = defaultDisplayModeLabel
      ws.getCell("G2").fill = yellowInputFill
      ws.getCell("G2").font = { bold: true }
      ws.getCell("G2").border = thinBorder
      ws.getCell("G2").dataValidation = {
        type: "list",
        allowBlank: false,
        formulae: [`Setup_Sources!$N$3:$N$5`],
      }
      ws.mergeCells("H2:Y2")
      ws.getCell("H2").value =
        "Pick Date in C2 & swap View Mode in G2 (Quantity Only / Amount Only (₹) / Both) — all Opening, Purchase, Dept/Service Consumption & Closing update by formula!"
    } else {
      fromRef = "$C$2"
      toRef = "$E$2"
      filterRef = "$G$2"
      modeRef = "$I$2"
      ws.getCell("B2").value = "From Date:"
      ws.getCell("B2").font = { bold: true }
      ws.getCell("C2").value = { formula: "Setup_Sources!B2" }
      ws.getCell("C2").numFmt = "yyyy-mm-dd"
      ws.getCell("C2").font = { bold: true }
      ws.getCell("D2").value = "To Date:"
      ws.getCell("D2").font = { bold: true }
      ws.getCell("E2").value = { formula: "Setup_Sources!D2" }
      ws.getCell("E2").numFmt = "yyyy-mm-dd"
      ws.getCell("E2").font = { bold: true }
      ws.getCell("F2").value = "Filter:"
      ws.getCell("F2").font = { bold: true }
      ws.getCell("G2").value = serviceFilter || "ALL"
      ws.getCell("G2").fill = yellowInputFill
      ws.getCell("G2").font = { bold: true }
      ws.getCell("G2").border = thinBorder
      ws.getCell("G2").dataValidation = {
        type: "list",
        allowBlank: false,
        formulae: [`Setup_Sources!$M$3:$M$${filterListEndRow}`],
      }
      ws.getCell("H2").value = "View Mode:"
      ws.getCell("H2").font = { bold: true }
      ws.getCell("I2").value = defaultDisplayModeLabel
      ws.getCell("I2").fill = yellowInputFill
      ws.getCell("I2").font = { bold: true }
      ws.getCell("I2").border = thinBorder
      ws.getCell("I2").dataValidation = {
        type: "list",
        allowBlank: false,
        formulae: [`Setup_Sources!$N$3:$N$5`],
      }
      ws.mergeCells("J2:Y2")
      ws.getCell("J2").value =
        "Swap View Mode in I2 (Quantity Only / Amount Only (₹) / Both). Period synced with Setup_Sources!B2:D2."
    }
    for (let c = 1; c <= 25; c++) {
      const skip =
        (mode === "single_date" && (c === 3 || c === 5 || c === 7)) ||
        (mode === "period_range" && (c === 7 || c === 9))
      if (!skip) ws.getRow(2).getCell(c).fill = softBlueFill
      if (!ws.getRow(2).getCell(c).font?.bold) ws.getRow(2).getCell(c).font = { italic: true, size: 10, color: { argb: "FF1E3A8A" } }
    }

    ws.getCell("B3").value = "LIVE TOTALS (FORMULAS)"
    ws.getCell("B3").font = { bold: true, size: 10 }
    for (let c = 7; c <= 20; c++) {
      const colL = colLetter(c)
      ws.getCell(`${colL}3`).value = { formula: `SUM(${colL}${rptFirstRow}:${colL}${rptLastRow})` }
      ws.getCell(`${colL}3`).numFmt = "#,##0.00"
      ws.getCell(`${colL}3`).font = { bold: true, size: 10 }
    }
    for (let c = 21; c <= 24; c++) {
      const colL = colLetter(c)
      ws.getCell(`${colL}3`).value = { formula: `IF(${modeRef}="Both (Qty + ₹)",SUM(${colL}${rptFirstRow}:${colL}${rptLastRow}),"")` }
      ws.getCell(`${colL}3`).numFmt = "#,##0.00"
      ws.getCell(`${colL}3`).font = { bold: true, size: 10 }
    }
    ws.getCell("Y3").value = {
      formula: `COUNTIF(Y${rptFirstRow}:Y${rptLastRow},"NEGATIVE")&" Neg"`,
    }
    ws.getCell("Y3").font = { bold: true, color: { argb: "FFB91C1C" } }
    for (let c = 1; c <= 25; c++) ws.getRow(3).getCell(c).fill = subHeaderFill

    // Dynamic Row 4 Headers: G..T swap live between Qty and ₹; U..X show ₹ in Both mode only
    ws.getRow(4).values = [
      "S.No",
      "Item Name (Strict Dropdown)",
      "Category",
      "Active Dept / Service",
      "Unit",
      "Eff. Rate (W.Avg ₹)",
      { formula: `IF(${modeRef}="Amount Only (₹)","Opening (₹)","Opening Qty")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Purchase (₹)","Purchase Qty")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Breakfast (₹)","Breakfast")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Lunch (₹)","Lunch")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Snacks (₹)","Snacks")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Dinner (₹)","Dinner")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Tuck Shop (₹)","Tuck Shop")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Sweet (₹)","Sweet")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Bakery/Ba+Sw (₹)","Bakery / Ba+Sw")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","SBI (₹)","SBI")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Food Sauda (₹)","Food Sauda (FS)")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Kitchen/Other (₹)","Kitchen / Amdocs / Other")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Total Cons (₹)","Total Cons Qty")` },
      { formula: `IF(${modeRef}="Amount Only (₹)","Closing (₹)","Closing Qty")` },
      { formula: `IF(${modeRef}="Both (Qty + ₹)","Opening ₹","")` },
      { formula: `IF(${modeRef}="Both (Qty + ₹)","Purchase ₹","")` },
      { formula: `IF(${modeRef}="Both (Qty + ₹)","Cons ₹","")` },
      { formula: `IF(${modeRef}="Both (Qty + ₹)","Closing ₹","")` },
      "Status",
    ]
    ws.getRow(4).height = 24
    ws.getRow(4).eachCell((c: any) => {
      c.fill = slateFill
      c.font = whiteFont
    })
    ws.columns = [
      { width: 7 },  // A S.No
      { width: 32 }, // B Item
      { width: 20 }, // C Category
      { width: 24 }, // D Active Dept/Service
      { width: 9 },  // E Unit
      { width: 15 }, // F Eff Rate W.Avg
      { width: 15 }, // G Opening (Qty or ₹)
      { width: 15 }, // H Purchase (Qty or ₹)
      { width: 12 }, // I Breakfast (Qty or ₹)
      { width: 12 }, // J Lunch (Qty or ₹)
      { width: 12 }, // K Snacks (Qty or ₹)
      { width: 12 }, // L Dinner (Qty or ₹)
      { width: 12 }, // M Tuck Shop (Qty or ₹)
      { width: 12 }, // N Sweet (Qty or ₹)
      { width: 15 }, // O Bakery / Ba+Sw (Qty or ₹)
      { width: 12 }, // P SBI (Qty or ₹)
      { width: 15 }, // Q Food Sauda (Qty or ₹)
      { width: 18 }, // R Kitchen / Other (Qty or ₹)
      { width: 15 }, // S Total Cons (Qty or ₹)
      { width: 15 }, // T Closing (Qty or ₹)
      { width: 14 }, // U Opening ₹ (Both mode)
      { width: 14 }, // V Purchase ₹ (Both mode)
      { width: 14 }, // W Cons ₹ (Both mode)
      { width: 14 }, // X Closing ₹ (Both mode)
      { width: 14 }, // Y Status
    ]

    sortedIngredients.forEach((ing, idx) => {
      const r = rptFirstRow + idx
      const row = ws.getRow(r)
      row.getCell(1).value = idx + 1
      row.getCell(2).value = ing.name.trim()
      row.getCell(2).dataValidation = {
        type: "list",
        allowBlank: true,
        errorStyle: "warning",
        showErrorMessage: true,
        errorTitle: "Not in Master 3-Way List",
        error: "Select an item from Master_3Way dropdown. Unlisted items mark RED.",
        formulae: [`Master_3Way!$B$3:$B$${masterEndRow}`],
      }
      row.getCell(3).value = {
        formula: `IF(B${r}="","",IFERROR(INDEX(${mCatRng},MATCH(TRIM(B${r}),${mErpRng},0)),"NOT IN MASTER"))`,
      }
      row.getCell(4).value = {
        formula: `IF(B${r}="","",IF(${filterRef}<>"ALL",${filterRef},IF(S${r}=0,"No Issue",TRIM(IF(I${r}>0,"Breakfast ","")&IF(J${r}>0,"Lunch ","")&IF(K${r}>0,"Snacks ","")&IF(L${r}>0,"Dinner ","")&IF(M${r}>0,"TuckShop ","")&IF(N${r}>0,"Sweet ","")&IF(O${r}>0,"Bakery ","")&IF(P${r}>0,"SBI ","")&IF(Q${r}>0,"FS ","")&IF(R${r}>0,"Other","")))))`,
      }
      row.getCell(5).value = {
        formula: `IF(B${r}="","",IFERROR(INDEX(${mUnitRng},MATCH(TRIM(B${r}),${mErpRng},0)),""))`,
      }

      const prevBuyQty = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Opening",${txDateRng},"<="&${fromRef},${txRateRng},">0")+SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Purchase",${txDateRng},"<"&${fromRef},${txRateRng},">0")`
      const prevBuyAmt = `SUMIFS(${txAmtRng},${txErpRng},B${r},${txTypeRng},"Opening",${txDateRng},"<="&${fromRef},${txRateRng},">0")+SUMIFS(${txAmtRng},${txErpRng},B${r},${txTypeRng},"Purchase",${txDateRng},"<"&${fromRef},${txRateRng},">0")`
      const cumBuyQty = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Opening",${txDateRng},"<="&${toRef},${txRateRng},">0")+SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Purchase",${txDateRng},"<="&${toRef},${txRateRng},">0")`
      const cumBuyAmt = `SUMIFS(${txAmtRng},${txErpRng},B${r},${txTypeRng},"Opening",${txDateRng},"<="&${toRef},${txRateRng},">0")+SUMIFS(${txAmtRng},${txErpRng},B${r},${txTypeRng},"Purchase",${txDateRng},"<="&${toRef},${txRateRng},">0")`
      const openQtyExpr = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Opening",${txDateRng},"<="&${fromRef})+SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Purchase",${txDateRng},"<"&${fromRef})-SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Consumption",${txDateRng},"<"&${fromRef})`
      const openAmtExpr = `(${openQtyExpr})*IFERROR(IF((${prevBuyQty})>0,(${prevBuyAmt})/(${prevBuyQty}),INDEX(${mRateRng},MATCH(TRIM(B${r}),${mErpRng},0))),0)`
      const purchQtyExpr = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Purchase",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})`
      const purchAmtExpr = `SUMIFS(${txAmtRng},${txErpRng},B${r},${txTypeRng},"Purchase",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})`
      const allConsQtyExpr = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Consumption",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})`

      row.getCell(6).value = {
        formula: `IF(B${r}="","",IFERROR(IF((${cumBuyQty})>0,(${cumBuyAmt})/(${cumBuyQty}),INDEX(${mRateRng},MATCH(TRIM(B${r}),${mErpRng},0))),0))`,
      }
      row.getCell(6).numFmt = "#,##0.00"

      // G: Opening Qty OR Opening ₹
      row.getCell(7).value = {
        formula: `IF(${modeRef}="Amount Only (₹)",${openAmtExpr},${openQtyExpr})`,
      }
      row.getCell(7).numFmt = "#,##0.00"

      // H: Purchase Qty OR Purchase ₹
      row.getCell(8).value = {
        formula: `IF(${modeRef}="Amount Only (₹)",${purchAmtExpr},${purchQtyExpr})`,
      }
      row.getCell(8).numFmt = "#,##0.00"

      // I..M: Meal Services (Qty OR Amount ₹)
      ;["Breakfast", "Lunch", "Snacks", "Dinner", "Tuck shop"].forEach((svcName, sIdx) => {
        const svcQtyExpr = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Consumption",${txSvcRng},"${svcName}",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})`
        row.getCell(9 + sIdx).value = {
          formula: `IF(${modeRef}="Amount Only (₹)",(${svcQtyExpr})*F${r},${svcQtyExpr})`,
        }
        row.getCell(9 + sIdx).numFmt = "#,##0.00"
      })
      // N: Sweet
      const sweetQtyExpr = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Consumption",${txDeptRng},"Sweet",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})`
      row.getCell(14).value = {
        formula: `IF(${modeRef}="Amount Only (₹)",(${sweetQtyExpr})*F${r},${sweetQtyExpr})`,
      }
      row.getCell(14).numFmt = "#,##0.00"
      // O: Bakery / Ba+Sw
      const bakeryQtyExpr = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Consumption",${txDeptRng},"Bakery",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})+SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Consumption",${txDeptRng},"Ba+Sw",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})`
      row.getCell(15).value = {
        formula: `IF(${modeRef}="Amount Only (₹)",(${bakeryQtyExpr})*F${r},${bakeryQtyExpr})`,
      }
      row.getCell(15).numFmt = "#,##0.00"
      // P: SBI
      const sbiQtyExpr = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Consumption",${txDeptRng},"SBI",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})`
      row.getCell(16).value = {
        formula: `IF(${modeRef}="Amount Only (₹)",(${sbiQtyExpr})*F${r},${sbiQtyExpr})`,
      }
      row.getCell(16).numFmt = "#,##0.00"
      // Q: Food Sauda (FS)
      const fsQtyExpr = `SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Consumption",${txDeptRng},"Food Sauda",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})+SUMIFS(${txQtyRng},${txErpRng},B${r},${txTypeRng},"Consumption",${txDeptRng},"FS",${txDateRng},">="&${fromRef},${txDateRng},"<="&${toRef})`
      row.getCell(17).value = {
        formula: `IF(${modeRef}="Amount Only (₹)",(${fsQtyExpr})*F${r},${fsQtyExpr})`,
      }
      row.getCell(17).numFmt = "#,##0.00"
      // R: Kitchen / Amdocs / Personal / Any Other = Total Cons - SUM(I:Q)
      row.getCell(18).value = {
        formula: `IF(${modeRef}="Amount Only (₹)",((${allConsQtyExpr})*F${r})-SUM(I${r}:Q${r}),(${allConsQtyExpr})-SUM(I${r}:Q${r}))`,
      }
      row.getCell(18).numFmt = "#,##0.00"

      // S: Total Cons (Qty or ₹) | T: Closing (Qty or ₹)
      row.getCell(19).value = { formula: `SUM(I${r}:R${r})` }
      row.getCell(19).numFmt = "#,##0.00"
      row.getCell(20).value = { formula: `G${r}+H${r}-S${r}` }
      row.getCell(20).numFmt = "#,##0.00"

      // U..X: Companion ₹ columns (shown only in "Both (Qty + ₹)" mode; blank in Qty-Only / Amount-Only)
      row.getCell(21).value = { formula: `IF(${modeRef}="Both (Qty + ₹)",${openAmtExpr},"")` }
      row.getCell(21).numFmt = "#,##0.00"
      row.getCell(22).value = { formula: `IF(${modeRef}="Both (Qty + ₹)",${purchAmtExpr},"")` }
      row.getCell(22).numFmt = "#,##0.00"
      row.getCell(23).value = { formula: `IF(${modeRef}="Both (Qty + ₹)",S${r}*F${r},"")` }
      row.getCell(23).numFmt = "#,##0.00"
      row.getCell(24).value = { formula: `IF(${modeRef}="Both (Qty + ₹)",U${r}+V${r}-W${r},"")` }
      row.getCell(24).numFmt = "#,##0.00"

      // Y: Status always computed accurately against true underlying Qty regardless of View Mode
      const netQtyExpr = `(${openQtyExpr})+(${purchQtyExpr})-(${allConsQtyExpr})`
      row.getCell(25).value = {
        formula: `IF(C${r}="NOT IN MASTER","NOT IN MASTER",IF((${netQtyExpr})<-0.001,"NEGATIVE",IF(AND(ABS(${netQtyExpr})<=0.001,(${openQtyExpr})=0,(${purchQtyExpr})=0,(${allConsQtyExpr})=0),"IDLE",IF(ABS(${netQtyExpr})<=0.001,"ZERO","OK"))))`,
      }
    })

    if (sortedIngredients.length > 0) {
      const totRow = ws.getRow(rptTotalRow)
      totRow.getCell(2).value = "GRAND TOTAL"
      for (let c = 7; c <= 20; c++) {
        const colL = colLetter(c)
        totRow.getCell(c).value = { formula: `SUM(${colL}${rptFirstRow}:${colL}${rptLastRow})` }
        totRow.getCell(c).numFmt = "#,##0.00"
      }
      for (let c = 21; c <= 24; c++) {
        const colL = colLetter(c)
        totRow.getCell(c).value = { formula: `IF(${modeRef}="Both (Qty + ₹)",SUM(${colL}${rptFirstRow}:${colL}${rptLastRow}),"")` }
        totRow.getCell(c).numFmt = "#,##0.00"
      }
      for (let c = 1; c <= 25; c++) {
        totRow.getCell(c).fill = subHeaderFill
        totRow.getCell(c).font = { bold: true, size: 10 }
      }
      ws.addConditionalFormatting({
        ref: `A${rptFirstRow}:Y${rptLastRow}`,
        rules: [
          {
            type: "expression",
            formulae: [`$C${rptFirstRow}="NOT IN MASTER"`],
            priority: 1,
            style: {
              fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFEE2E2" } },
              font: { color: { argb: "FFB91C1C" }, bold: true },
            },
          } as any,
        ],
      })
      ws.addConditionalFormatting({
        ref: `T${rptFirstRow}:T${rptLastRow}`,
        rules: [
          {
            type: "cellIs",
            operator: "lessThan",
            priority: 2,
            formulae: [-0.001],
            style: {
              fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFEE2E2" } },
              font: { color: { argb: "FFB91C1C" }, bold: true },
            },
          },
        ],
      })
      ws.addConditionalFormatting({
        ref: `Y${rptFirstRow}:Y${rptLastRow}`,
        rules: [
          {
            type: "containsText",
            operator: "containsText",
            text: "NEGATIVE",
            priority: 1,
            style: {
              fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFEE2E2" } },
              font: { color: { argb: "FFB91C1C" }, bold: true },
            },
          },
          {
            type: "containsText",
            operator: "containsText",
            text: "NOT IN MASTER",
            priority: 1,
            style: {
              fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFEE2E2" } },
              font: { color: { argb: "FFB91C1C" }, bold: true },
            },
          },
          {
            type: "containsText",
            operator: "containsText",
            text: "OK",
            priority: 3,
            style: {
              fill: softEmeraldFill,
              font: { color: { argb: "FF065F46" }, bold: true },
            },
          },
        ],
      })
    }
    ws.views = [{ state: "frozen", xSplit: 4, ySplit: 4 }]
  }

  populateReportSheet(
    wsDateReportFinal,
    "single_date",
    "INHOUSEFM DATE-WISE REPORT — Pick ANY Date in C2 & View Mode in G2 (Quantity Only / Amount Only ₹ / Both)"
  )
  populateReportSheet(
    wsPeriod,
    "period_range",
    "INHOUSEFM PERIOD SUMMARY — Date-Range Opening, Purchase, Consumption & Closing · Swap Mode in I2"
  )

  // ── 1. Setup_Sources ──────────────────────────────────────────────────────
  wsSetup.mergeCells("A1:N1")
  wsSetup.getCell("A1").value =
    "INHOUSEFM STOCK CONTROL CENTER — SETUP, NEXT-DATE SOURCE TRACKER, DROPDOWNS & MACRO"
  wsSetup.getCell("A1").fill = navyFill
  wsSetup.getCell("A1").font = { bold: true, color: { argb: "FFFFFFFF" }, size: 13 }
  wsSetup.getRow(1).height = 28

  wsSetup.getCell("A2").value = "Period From:"
  wsSetup.getCell("A2").font = { bold: true }
  wsSetup.getCell("B2").value = isoToUtcDate(fromDate)
  wsSetup.getCell("B2").numFmt = "yyyy-mm-dd"
  wsSetup.getCell("B2").fill = yellowInputFill
  wsSetup.getCell("B2").font = { bold: true }
  wsSetup.getCell("B2").border = thinBorder
  wsSetup.getCell("B2").dataValidation = { type: "list", allowBlank: false, formulae: [dayDropdownRef] }

  wsSetup.getCell("C2").value = "Period To:"
  wsSetup.getCell("C2").font = { bold: true }
  wsSetup.getCell("D2").value = isoToUtcDate(toDate)
  wsSetup.getCell("D2").numFmt = "yyyy-mm-dd"
  wsSetup.getCell("D2").fill = yellowInputFill
  wsSetup.getCell("D2").font = { bold: true }
  wsSetup.getCell("D2").border = thinBorder
  wsSetup.getCell("D2").dataValidation = { type: "list", allowBlank: false, formulae: [dayDropdownRef] }

  wsSetup.mergeCells("E2:N2")
  wsSetup.getCell("E2").value =
    "HOW TO USE NEXT DATES: Add rows in All_Transactions. On Date_Report pick C2 (Date) and swap G2 between Quantity Only / Amount Only (₹) / Both (Qty + ₹)!"
  wsSetup.getCell("E2").fill = softBlueFill
  wsSetup.getCell("E2").font = { bold: true, color: { argb: "FF1E3A8A" }, size: 10 }
  wsSetup.getRow(2).height = 22

  const kpiCards = [
    {
      col: "A",
      title: "Period Opening ₹",
      formula: `IF(Period_Summary!I2="Amount Only (₹)",Period_Summary!G3,IF(Period_Summary!I2="Both (Qty + ₹)",Period_Summary!U3,SUMIFS(${txAmtRng},${txTypeRng},"Opening",${txDateRng},"<="&B2)))`,
      fmt: "₹#,##0.00",
      fill: subHeaderFill,
    },
    {
      col: "B",
      title: "Period Purchases ₹",
      formula: `IF(Period_Summary!I2="Amount Only (₹)",Period_Summary!H3,IF(Period_Summary!I2="Both (Qty + ₹)",Period_Summary!V3,SUMIFS(${txAmtRng},${txTypeRng},"Purchase",${txDateRng},">="&B2,${txDateRng},"<="&D2)))`,
      fmt: "₹#,##0.00",
      fill: softEmeraldFill,
    },
    {
      col: "C",
      title: "Period Consumption ₹",
      formula: `IF(Period_Summary!I2="Amount Only (₹)",Period_Summary!S3,IF(Period_Summary!I2="Both (Qty + ₹)",Period_Summary!W3,SUMIFS(${txAmtRng},${txTypeRng},"Consumption",${txDateRng},">="&B2,${txDateRng},"<="&D2)))`,
      fmt: "₹#,##0.00",
      fill: softRoseFill,
    },
    {
      col: "D",
      title: "Period Closing ₹",
      formula: `IF(Period_Summary!I2="Amount Only (₹)",Period_Summary!T3,IF(Period_Summary!I2="Both (Qty + ₹)",Period_Summary!X3,A5+B5-C5))`,
      fmt: "₹#,##0.00",
      fill: softBlueFill,
    },
    { col: "E", title: "Negative Items", formula: `COUNTIF(Date_Report!Y${rptFirstRow}:Y${rptLastRow},"NEGATIVE")`, fmt: "#,##0", fill: softRoseFill },
    { col: "F", title: "Unmatched Red (Tx)", formula: `COUNTIF(All_Transactions!L3:L${txEndRow},"NEW ITEM - RED")`, fmt: "#,##0", fill: softRoseFill },
  ]
  kpiCards.forEach((k) => {
    const lbl = wsSetup.getCell(`${k.col}4`)
    const val = wsSetup.getCell(`${k.col}5`)
    lbl.value = k.title
    lbl.font = { bold: true, size: 10, color: { argb: "FF334155" } }
    lbl.fill = k.fill
    lbl.border = thinBorder
    val.value = { formula: k.formula }
    val.numFmt = k.fmt
    val.font = { bold: true, size: 12, color: { argb: "FF0F172A" } }
    val.fill = k.fill
    val.border = thinBorder
  })

  wsSetup.mergeCells("A8:H8")
  wsSetup.getCell("A8").value = `NEXT-DATE SOURCE INTAKE TRACKER (${monthIso}) — Live Counts from All_Transactions`
  wsSetup.getCell("A8").fill = slateFill
  wsSetup.getCell("A8").font = whiteFont

  ;["Date", "Opening Rows", "Purchase Rows", "Kitchen Rows", "Sweet & Bakery", "SBI Rows", "Food Sauda (FS)", "Day Cons Amt (₹)"].forEach(
    (h, idx) => {
      const c = wsSetup.getRow(9).getCell(idx + 1)
      c.value = h
      c.fill = subHeaderFill
      c.font = { bold: true, size: 10 }
      c.border = thinBorder
    }
  )

  monthDays.forEach((dIso, idx) => {
    const r = 10 + idx
    const row = wsSetup.getRow(r)
    row.getCell(1).value = isoToUtcDate(dIso)
    row.getCell(1).numFmt = "yyyy-mm-dd"
    row.getCell(2).value = { formula: `COUNTIFS(${txDateRng},A${r},${txTypeRng},"Opening")` }
    row.getCell(3).value = { formula: `COUNTIFS(${txDateRng},A${r},${txTypeRng},"Purchase")` }
    row.getCell(4).value = { formula: `COUNTIFS(${txDateRng},A${r},${txTypeRng},"Consumption",${txDeptRng},"Kitchen")` }
    row.getCell(5).value = {
      formula: `COUNTIFS(${txDateRng},A${r},${txTypeRng},"Consumption",${txDeptRng},"Sweet")+COUNTIFS(${txDateRng},A${r},${txTypeRng},"Consumption",${txDeptRng},"Bakery")+COUNTIFS(${txDateRng},A${r},${txTypeRng},"Consumption",${txDeptRng},"Ba+Sw")`,
    }
    row.getCell(6).value = { formula: `COUNTIFS(${txDateRng},A${r},${txTypeRng},"Consumption",${txDeptRng},"SBI")` }
    row.getCell(7).value = {
      formula: `COUNTIFS(${txDateRng},A${r},${txTypeRng},"Consumption",${txDeptRng},"Food Sauda")+COUNTIFS(${txDateRng},A${r},${txTypeRng},"Consumption",${txDeptRng},"FS")`,
    }
    row.getCell(8).value = { formula: `SUMIFS(${txAmtRng},${txDateRng},A${r},${txTypeRng},"Consumption")` }
    row.getCell(8).numFmt = "#,##0.00"
    for (let c = 1; c <= 8; c++) row.getCell(c).border = thinBorder
  })

  const listsHdr = [
    { col: 10, title: "Types (J)", items: typeList },
    { col: 11, title: "Departments (K - Add Here)", items: deptList },
    { col: 12, title: "Services (L - Add Here)", items: svcList },
    { col: 13, title: "Report Filters (M)", items: filterOptions },
    { col: 14, title: "View Modes (N)", items: displayModeList },
  ]
  listsHdr.forEach(({ col, title, items }) => {
    const hdrCell = wsSetup.getRow(2).getCell(col)
    hdrCell.value = title
    hdrCell.fill = slateFill
    hdrCell.font = whiteFont
    items.forEach((val, idx) => {
      const cell = wsSetup.getRow(3 + idx).getCell(col)
      cell.value = val
      cell.border = thinBorder
    })
  })

  const macroStart = dayListEndRow + 2
  wsSetup.mergeCells(`A${macroStart}:H${macroStart}`)
  wsSetup.getCell(`A${macroStart}`).value =
    "OPTIONAL EXCEL VBA MACRO: Copy Date_Report into a standalone permanent Date Tab (Alt+F11 -> Insert Module -> Paste Code)"
  wsSetup.getCell(`A${macroStart}`).fill = slateFill
  wsSetup.getCell(`A${macroStart}`).font = whiteFont
  const macroLines = [
    "Sub CreateDateWiseTab()",
    "  Dim rptDate As String, tabName As String, ws As Worksheet",
    "  rptDate = Format(Sheets(\"Date_Report\").Range(\"C2\").Value, \"yyyy-mm-dd\")",
    "  tabName = \"Day_\" & rptDate",
    "  On Error Resume Next: Application.DisplayAlerts = False: Sheets(tabName).Delete: Application.DisplayAlerts = True: On Error GoTo 0",
    "  Sheets(\"Date_Report\").Copy After:=Sheets(\"Date_Report\")",
    "  Set ws = ActiveSheet: ws.Name = tabName: ws.Range(\"C2\").Value = Sheets(\"Date_Report\").Range(\"C2\").Value",
    "  MsgBox \"Created formula-driven sheet: \" & tabName, vbInformation",
    "End Sub",
  ]
  macroLines.forEach((line, idx) => {
    const r = macroStart + 1 + idx
    wsSetup.mergeCells(`A${r}:H${r}`)
    wsSetup.getCell(`A${r}`).value = line
    wsSetup.getCell(`A${r}`).font = { name: "Consolas", size: 9, color: { argb: "FF0F172A" } }
    wsSetup.getCell(`A${r}`).fill = subHeaderFill
  })

  wsSetup.columns = [
    { width: 20 }, { width: 20 }, { width: 20 }, { width: 20 },
    { width: 17 }, { width: 17 }, { width: 17 }, { width: 18 },
    { width: 4 },  { width: 14 }, { width: 22 }, { width: 20 }, { width: 22 }, { width: 20 },
  ]
  wsSetup.views = [{ state: "frozen", ySplit: 2 }]

  // ── 5. Master_3Way (Contiguous Filterable 3-Way Ingredient Master) ─────────
  wsMaster.mergeCells("A1:K1")
  wsMaster.getCell("A1").value =
    "MASTER 3-WAY INGREDIENT LIST — ERP Name · Category · Unit · Base Rate · Store Aliases · SQL Aliases"
  wsMaster.getCell("A1").fill = navyFill
  wsMaster.getCell("A1").font = titleFont
  wsMaster.getRow(1).height = 26

  wsMaster.getRow(2).values = [
    "S.No",
    "ERP Name",
    "Category",
    "Unit",
    "Base Rate (₹)",
    "Store Alias 1",
    "Store Alias 2",
    "Store Alias 3",
    "SQL Alias 1",
    "SQL Alias 2",
    "SQL Alias 3",
  ]
  wsMaster.getRow(2).eachCell((c) => {
    c.fill = slateFill
    c.font = whiteFont
  })
  wsMaster.columns = [
    { width: 7 },  // A S.No
    { width: 34 }, // B ERP Name
    { width: 20 }, // C Category
    { width: 10 }, // D Unit
    { width: 13 }, // E Base Rate
    { width: 28 }, // F Store 1
    { width: 28 }, // G Store 2
    { width: 28 }, // H Store 3
    { width: 28 }, // I SQL 1
    { width: 28 }, // J SQL 2
    { width: 28 }, // K SQL 3
  ]

  const catColorCycle = [
    "FFDBEAFE", "FFD1FAE5", "FFFCE7F3", "FFFEF9C3",
    "FFE0E7FF", "FFF0FDF4", "FFFDF2F8", "FFFFFBEB",
  ]
  const catColorMap = new Map<string, string>()
  let catColorIdx = 0
  const getCatColor = (cat: string) => {
    if (!catColorMap.has(cat)) catColorMap.set(cat, catColorCycle[catColorIdx++ % catColorCycle.length])
    return catColorMap.get(cat)!
  }

  const masterSorted = [...sortedIngredients].sort((a, b) => {
    const ca = templateMap.get(a.templateId) || "General"
    const cb = templateMap.get(b.templateId) || "General"
    if (ca !== cb) return ca.localeCompare(cb)
    return (a.name || "").localeCompare(b.name || "")
  })

  let masterRowIdx = 3
  masterSorted.forEach((ing, idx) => {
    const cat = templateMap.get(ing.templateId) || "General"
    const unit = getCanonicalIngredientUnit(ing)
    const rate = baseRateOf(ing)
    const stores = storeAliasesByMaster[ing.id] || []
    const sqls = sqlAliasesByMaster[ing.id] || []
    const catFill = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: getCatColor(cat) } }

    const row = wsMaster.getRow(masterRowIdx)
    row.getCell(1).value = idx + 1
    row.getCell(2).value = ing.name.trim()
    row.getCell(3).value = cat
    row.getCell(4).value = unit
    row.getCell(5).value = rate
    row.getCell(5).numFmt = "#,##0.00"
    row.getCell(6).value = stores[0] || ""
    row.getCell(7).value = stores[1] || ""
    row.getCell(8).value = stores[2] || ""
    row.getCell(9).value = sqls[0] || ""
    row.getCell(10).value = sqls[1] || ""
    row.getCell(11).value = sqls[2] || ""
    for (let c = 1; c <= 11; c++) {
      row.getCell(c).fill = catFill
      row.getCell(c).border = thinBorder
    }
    masterRowIdx++
  })

  wsMaster.autoFilter = "A2:K2"
  wsMaster.views = [{ state: "frozen", ySplit: 2 }]

  const rawBuf = await wb.xlsx.writeBuffer()
  return new Uint8Array(rawBuf as ArrayBuffer)
}

function triggerXlsxDownload(bytes: Uint8Array, filename: string): void {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const blob = new Blob([ab], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export async function downloadMultiDateTemplateExcel(params: BuildMultiDateWorkbookParams): Promise<void> {
  const bytes = await buildLinkedMultiDateWorkbookBuffer(params)
  triggerXlsxDownload(bytes, `INhouseFM_MultiDate_Master_${params.monthIso}.xlsx`)
}

export async function buildDateWiseSheetBuffer(
  params: Omit<BuildMultiDateWorkbookParams, "monthIso" | "fromDate" | "toDate" | "landingTab"> & {
    targetDate: string
  }
): Promise<Uint8Array> {
  return buildLinkedMultiDateWorkbookBuffer({
    ...params,
    monthIso: params.targetDate.slice(0, 7),
    fromDate: params.targetDate,
    toDate: params.targetDate,
    landingTab: "Date_Report",
  })
}

export async function downloadDateWiseSheetExcel(
  params: Omit<BuildMultiDateWorkbookParams, "monthIso" | "fromDate" | "toDate" | "landingTab"> & {
    targetDate: string
  }
): Promise<void> {
  const bytes = await buildDateWiseSheetBuffer(params)
  triggerXlsxDownload(bytes, `INhouseFM_DateWise_${params.targetDate}.xlsx`)
}
