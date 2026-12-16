export const ALL_RATE_UNITS = [
  "Kg",
  "Gm",
  "Ltr",
  "Ml",
  "Pcs",
  "Packet",
  "Bottle",
  "Box",
  "Jar",
  "Tin",
  "Can",
  "Pouch",
] as const

export type PackNetUnit = "Kg" | "Gm" | "Ltr" | "Ml" | "Pcs"

const CONTAINER_UNITS = new Set([
  "packet",
  "pkt",
  "pkts",
  "bottle",
  "btl",
  "bottles",
  "box",
  "boxes",
  "jar",
  "jars",
  "tin",
  "tins",
  "can",
  "cans",
  "pouch",
  "pouches",
])

export function isPackContainerUnit(unit?: string): boolean {
  return CONTAINER_UNITS.has((unit || "").toLowerCase().trim())
}

export function parsePackSizeFromText(text?: string): { qty: number; unit: PackNetUnit } | null {
  if (!text) return null
  const match = text.match(/(\d+(?:\.\d+)?)\s*(kg|kgs|gm|gms|grams|g|ltr|ltrs|liter|l|ml|pcs|pc|pieces)\b/i)
  if (!match) return null
  const qty = Number(match[1])
  if (!Number.isFinite(qty) || qty <= 0) return null
  const rawU = match[2].toLowerCase()
  let unit: PackNetUnit = "Gm"
  if (rawU === "kg" || rawU === "kgs") unit = "Kg"
  else if (rawU === "ltr" || rawU === "ltrs" || rawU === "liter" || rawU === "l") unit = "Ltr"
  else if (rawU === "ml") unit = "Ml"
  else if (rawU === "pcs" || rawU === "pc" || rawU === "pieces") unit = "Pcs"
  return { qty, unit }
}

export function normalizePackRateToStandard(
  price: number,
  unit?: string,
  packNetQty?: number,
  packNetUnit?: string
): {
  perKgOrLtrPrice: number
  standardUnit: string
  perBasePrice: number
  baseUnit: string
} | null {
  if (!Number.isFinite(price) || price <= 0 || !packNetQty || packNetQty <= 0 || !isPackContainerUnit(unit)) {
    return null
  }
  const pu = (packNetUnit || "Gm").toLowerCase().trim()
  if (pu === "gm" || pu === "gms" || pu === "g" || pu === "grams") {
    const perBase = price / packNetQty
    return { perKgOrLtrPrice: perBase * 1000, standardUnit: "Kg", perBasePrice: perBase, baseUnit: "Gm" }
  }
  if (pu === "kg" || pu === "kgs" || pu === "kilogram") {
    const perKg = price / packNetQty
    return { perKgOrLtrPrice: perKg, standardUnit: "Kg", perBasePrice: perKg / 1000, baseUnit: "Gm" }
  }
  if (pu === "ml" || pu === "milliliter") {
    const perBase = price / packNetQty
    return { perKgOrLtrPrice: perBase * 1000, standardUnit: "Ltr", perBasePrice: perBase, baseUnit: "Ml" }
  }
  if (pu === "ltr" || pu === "l" || pu === "liter") {
    const perLtr = price / packNetQty
    return { perKgOrLtrPrice: perLtr, standardUnit: "Ltr", perBasePrice: perLtr / 1000, baseUnit: "Ml" }
  }
  if (pu === "pcs" || pu === "pc" || pu === "pieces") {
    const perPc = price / packNetQty
    return { perKgOrLtrPrice: perPc, standardUnit: "Pcs", perBasePrice: perPc, baseUnit: "Pcs" }
  }
  return null
}

export interface IngredientPriceRecord {
  id?: string
  effectiveDate: string // YYYY-MM-DD
  price: number // in INR (₹)
  unit: string // e.g. "Kg", "Ltr", "Pcs", "Packet", "Bottle"
  packNetQty?: number // e.g. 230 for a 230 gm bottle/packet
  packNetUnit?: PackNetUnit // e.g. "Gm", "Ml", "Kg", "Ltr", "Pcs"
  session?: string
  notes?: string
  createdAt?: string
  updatedAt?: string
  updatedBy?: string
}

export function getEffectiveIngredientPrice(
  ingredient: any,
  targetDate?: string
): {
  price: number
  unit: string
  effectiveDate: string
  session?: string
  isHistorical: boolean
  defaultPrice: number
  hasDynamicDateRate: boolean
  rateType: "default" | "dynamic"
  packNetQty?: number
  packNetUnit?: PackNetUnit
} {
  if (!ingredient) {
    return {
      price: 0,
      unit: "Kg",
      effectiveDate: targetDate || "",
      isHistorical: false,
      defaultPrice: 0,
      hasDynamicDateRate: false,
      rateType: "default",
    }
  }

  const parsedFromPacking = parsePackSizeFromText(ingredient.packing) || parsePackSizeFromText(ingredient.name)
  const ingPackQty = Number(ingredient.packNetQty) > 0 ? Number(ingredient.packNetQty) : parsedFromPacking?.qty
  const ingPackUnit: PackNetUnit | undefined = ingredient.packNetUnit || parsedFromPacking?.unit

  const history = Array.isArray(ingredient.priceHistory) ? [...ingredient.priceHistory] : []
  const defaultUnit = ingredient.priceUnit || ingredient.rateUnit || ingredient.u1 || "Kg"
  const defaultPrice =
    Number(
      ingredient.price ??
        ingredient.rate ??
        ingredient.cost ??
        ingredient.currentRate ??
        ingredient.currentPrice ??
        ingredient.defaultRate ??
        ingredient.unitPrice ??
        ingredient.mrp ??
        0
    ) || 0

  if (history.length === 0) {
    return {
      price: defaultPrice,
      unit: defaultUnit,
      effectiveDate: targetDate || "",
      isHistorical: false,
      defaultPrice,
      hasDynamicDateRate: false,
      rateType: "default",
      packNetQty: ingPackQty,
      packNetUnit: ingPackUnit,
    }
  }

  history.sort((a, b) => (a.effectiveDate || "").localeCompare(b.effectiveDate || ""))

  if (!targetDate) {
    const latest = history[history.length - 1]
    const hasDynamic = history.length > 0 && Number(latest.price) > 0
    return {
      price: hasDynamic ? Number(latest.price) || defaultPrice : defaultPrice,
      unit: latest.unit || defaultUnit,
      effectiveDate: latest.effectiveDate || "",
      session: latest.session,
      isHistorical: false,
      defaultPrice,
      hasDynamicDateRate: hasDynamic,
      rateType: hasDynamic ? "dynamic" : "default",
      packNetQty: Number(latest.packNetQty) > 0 ? Number(latest.packNetQty) : ingPackQty,
      packNetUnit: latest.packNetUnit || ingPackUnit,
    }
  }

  const validEntries = history.filter((h) => h.effectiveDate && h.effectiveDate <= targetDate)

  if (validEntries.length > 0) {
    const matched = validEntries[validEntries.length - 1]
    return {
      price: Number(matched.price) || defaultPrice,
      unit: matched.unit || defaultUnit,
      effectiveDate: matched.effectiveDate,
      session: matched.session,
      isHistorical: true,
      defaultPrice,
      hasDynamicDateRate: true,
      rateType: "dynamic",
      packNetQty: Number(matched.packNetQty) > 0 ? Number(matched.packNetQty) : ingPackQty,
      packNetUnit: matched.packNetUnit || ingPackUnit,
    }
  }

  if (defaultPrice > 0) {
    return {
      price: defaultPrice,
      unit: defaultUnit,
      effectiveDate: ingredient.priceEffectiveDate || history[0]?.effectiveDate || "",
      session: "Default Base Rate",
      isHistorical: true,
      defaultPrice,
      hasDynamicDateRate: false,
      rateType: "default",
      packNetQty: ingPackQty,
      packNetUnit: ingPackUnit,
    }
  }

  const earliest = history[0]
  return {
    price: Number(earliest.price) || 0,
    unit: earliest.unit || defaultUnit,
    effectiveDate: earliest.effectiveDate || "",
    session: earliest.session,
    isHistorical: true,
    defaultPrice,
    hasDynamicDateRate: true,
    rateType: "dynamic",
    packNetQty: Number(earliest.packNetQty) > 0 ? Number(earliest.packNetQty) : ingPackQty,
    packNetUnit: earliest.packNetUnit || ingPackUnit,
  }
}

function canonicalSimpleUnit(u: string): string {
  const s = (u || "").toLowerCase().trim()
  if (s === "kg" || s === "kgs" || s === "kilogram" || s === "kilograms") return "kg"
  if (s === "g" || s === "gm" || s === "gms" || s === "gram" || s === "grams") return "gm"
  if (s === "l" || s === "ltr" || s === "ltrs" || s === "liter" || s === "liters") return "ltr"
  if (s === "ml" || s === "milliliter" || s === "milliliters") return "ml"
  if (s === "pc" || s === "pcs" || s === "piece" || s === "pieces") return "pcs"
  if (s === "pkt" || s === "pkts" || s === "packet" || s === "packets") return "packet"
  if (s === "btl" || s === "btls" || s === "bottle" || s === "bottles") return "bottle"
  if (s === "box" || s === "boxes") return "box"
  if (s === "jar" || s === "jars") return "jar"
  if (s === "tin" || s === "tins") return "tin"
  if (s === "can" || s === "cans") return "can"
  if (s === "pouch" || s === "pouches") return "pouch"
  return s
}

/**
 * Calculates line cost taking unit differences (e.g. Grams vs Kg, ml vs Ltr) AND
 * container/pack sizes (e.g. ₹92 per 230 Gm Bottle or Packet) into account.
 */
export function calculateIngredientCost(
  qty: number,
  qtyUnit: string,
  pricePerUnit: number,
  priceUnit: string,
  packNetQty?: number,
  packNetUnit?: string
): number {
  if (!qty || !pricePerUnit) return 0
  const qUnit = canonicalSimpleUnit(qtyUnit)
  const pUnit = canonicalSimpleUnit(priceUnit)

  if (qUnit === pUnit) {
    return qty * pricePerUnit
  }

  if (isPackContainerUnit(pUnit) && packNetQty && packNetQty > 0 && packNetUnit) {
    const pricePerInnerUnit = pricePerUnit / packNetQty
    return calculateIngredientCost(qty, qUnit, pricePerInnerUnit, packNetUnit)
  }

  if (qUnit === "gm" && pUnit === "kg") {
    return (qty / 1000) * pricePerUnit
  }

  if (qUnit === "kg" && pUnit === "gm") {
    return qty * 1000 * pricePerUnit
  }

  if (qUnit === "ml" && pUnit === "ltr") {
    return (qty / 1000) * pricePerUnit
  }

  if (qUnit === "ltr" && pUnit === "ml") {
    return qty * 1000 * pricePerUnit
  }

  return qty * pricePerUnit
}
