/** Stock card columns, same keys and order as the server (src/modules/vendor-erp/stock-daily-card.ts). */
export type StockCardMode = "qty" | "amount" | "both"

export type StockCardColumn = "category" | "rate" | "unit" | "opening" | "purchase" | "consumption" | "breakup" | "closing" | "rateSource"

export const STOCK_CARD_COLUMN_OPTIONS: Array<{ key: StockCardColumn; label: string; hint: string; money?: boolean }> = [
  { key: "category", label: "Category (GP)", hint: "Rows grouped by GP; + opens the items" },
  { key: "rate", label: "Rate", hint: "₹ per unit", money: true },
  { key: "unit", label: "Unit", hint: "" },
  { key: "opening", label: "Opening", hint: "" },
  { key: "purchase", label: "Purchase", hint: "" },
  { key: "consumption", label: "Total consumption", hint: "" },
  { key: "breakup", label: "Consumption breakup", hint: "Lunch, Dinner, Live counter, Food Sauda…; + opens it" },
  { key: "closing", label: "Closing", hint: "" },
  { key: "rateSource", label: "Rate source", hint: "Rate period and last change", money: true },
]
export const STOCK_CARD_DEFAULT_COLUMN_KEYS: StockCardColumn[] = ["category", "rate", "unit", "opening", "purchase", "consumption", "breakup", "closing"]
export const STOCK_CARD_VALUE_COLUMNS: StockCardColumn[] = ["opening", "purchase", "consumption", "breakup", "closing"]

export const STOCK_CARD_MODE_OPTIONS: Array<{ value: StockCardMode; label: string; hint: string }> = [
  { value: "qty", label: "Quantity", hint: "No rates or ₹" },
  { value: "amount", label: "Amount (₹)", hint: "Software rates" },
  { value: "both", label: "Both", hint: "Qty and ₹ side by side" },
]

/** Turning a column on or off: the breakup folds under the total, so they go together. */
export function toggleStockCardColumn(cur: StockCardColumn[], key: StockCardColumn, on: boolean): StockCardColumn[] {
  let next = on ? [...cur, key] : cur.filter((c) => c !== key)
  if (on && key === "breakup") next = [...next, "consumption"]
  if (!on && key === "consumption") next = next.filter((c) => c !== "breakup")
  const set = new Set(next)
  return STOCK_CARD_COLUMN_OPTIONS.map((c) => c.key).filter((k) => set.has(k))
}
