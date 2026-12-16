export type TaxRegime = "GST" | "VAT" | "SALES_TAX" | "NONE";

export interface SiteLocaleConfig {
  countryCode: string;
  locale: string;
  timeZone: string;
  currency: string;
  taxRegime: TaxRegime;
  defaultTaxRatePct: number;
  regionPreset?: string;
}

export const REGION_PRESETS: Record<string, SiteLocaleConfig> = {
  IN: {
    countryCode: "IN",
    locale: "en-IN",
    timeZone: "Asia/Kolkata",
    currency: "INR",
    taxRegime: "GST",
    defaultTaxRatePct: 5,
  },
  AE: {
    countryCode: "AE",
    locale: "en-AE",
    timeZone: "Asia/Dubai",
    currency: "AED",
    taxRegime: "VAT",
    defaultTaxRatePct: 5,
  },
  SA: {
    countryCode: "SA",
    locale: "en-SA",
    timeZone: "Asia/Riyadh",
    currency: "SAR",
    taxRegime: "VAT",
    defaultTaxRatePct: 15,
  },
  GB: {
    countryCode: "GB",
    locale: "en-GB",
    timeZone: "Europe/London",
    currency: "GBP",
    taxRegime: "VAT",
    defaultTaxRatePct: 20,
  },
  US: {
    countryCode: "US",
    locale: "en-US",
    timeZone: "America/New_York",
    currency: "USD",
    taxRegime: "SALES_TAX",
    defaultTaxRatePct: 8,
  },
  EU: {
    countryCode: "EU",
    locale: "en-IE",
    timeZone: "Europe/Berlin",
    currency: "EUR",
    taxRegime: "VAT",
    defaultTaxRatePct: 19,
  },
};

export function resolveSiteLocaleConfig(
  override?: Partial<SiteLocaleConfig> & { regionPreset?: string }
): SiteLocaleConfig {
  const defaultCountry =
    override?.regionPreset ||
    override?.countryCode ||
    process.env.NEXT_PUBLIC_DEFAULT_COUNTRY ||
    "IN";
  const base = REGION_PRESETS[defaultCountry.toUpperCase()] || REGION_PRESETS.IN;
  return {
    countryCode: override?.countryCode || base.countryCode,
    locale: override?.locale || process.env.NEXT_PUBLIC_DEFAULT_LOCALE || base.locale,
    timeZone: override?.timeZone || process.env.NEXT_PUBLIC_DEFAULT_TIMEZONE || base.timeZone,
    currency: override?.currency || process.env.NEXT_PUBLIC_DEFAULT_CURRENCY || base.currency,
    taxRegime: override?.taxRegime || base.taxRegime,
    defaultTaxRatePct:
      typeof override?.defaultTaxRatePct === "number" ? override.defaultTaxRatePct : base.defaultTaxRatePct,
  };
}

export function formatMoney(amount: number, config?: Partial<SiteLocaleConfig>): string {
  const cfg = resolveSiteLocaleConfig(config);
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat(cfg.locale, {
    style: "currency",
    currency: cfg.currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

/**
 * Formats a Date/ISO/Timestamp in a configured IANA timezone without relying on server-local TZ.
 */
export function formatDateInZone(
  input: Date | string | number,
  config?: Partial<SiteLocaleConfig>,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }
): string {
  const cfg = resolveSiteLocaleConfig(config);
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(cfg.locale, { ...options, timeZone: cfg.timeZone }).format(d);
}

/**
 * Returns YYYY-MM-DD in the site's IANA timezone (safe for cross-region daily attendance/stock cutoffs).
 */
export function formatDateKeyInZone(input: Date | string | number = new Date(), timeZone?: string): string {
  const cfg = resolveSiteLocaleConfig(timeZone ? { timeZone } : undefined);
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: cfg.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value || "1970";
  const m = parts.find((p) => p.type === "month")?.value || "01";
  const day = parts.find((p) => p.type === "day")?.value || "01";
  return `${y}-${m}-${day}`;
}

export interface TaxBreakdown {
  regime: TaxRegime;
  ratePct: number;
  subtotal: number;
  taxAmount: number;
  total: number;
  components: Array<{ label: string; ratePct: number; amount: number }>;
}

export function calculateRegionTax(
  subtotal: number,
  ratePct?: number,
  config?: Partial<SiteLocaleConfig>,
  opts?: { interStateGst?: boolean }
): TaxBreakdown {
  const cfg = resolveSiteLocaleConfig(config);
  const rate = typeof ratePct === "number" ? ratePct : cfg.defaultTaxRatePct;
  const cleanSub = Math.round((Number(subtotal) || 0) * 100) / 100;
  const taxAmount = cfg.taxRegime === "NONE" ? 0 : Math.round(cleanSub * (rate / 100) * 100) / 100;
  const total = Math.round((cleanSub + taxAmount) * 100) / 100;

  let components: Array<{ label: string; ratePct: number; amount: number }> = [];
  if (cfg.taxRegime === "GST" && taxAmount > 0) {
    if (opts?.interStateGst) {
      components = [{ label: "IGST", ratePct: rate, amount: taxAmount }];
    } else {
      const halfRate = Math.round((rate / 2) * 100) / 100;
      const cgst = Math.round((taxAmount / 2) * 100) / 100;
      const sgst = Math.round((taxAmount - cgst) * 100) / 100;
      components = [
        { label: "CGST", ratePct: halfRate, amount: cgst },
        { label: "SGST", ratePct: halfRate, amount: sgst },
      ];
    }
  } else if (cfg.taxRegime !== "NONE" && taxAmount > 0) {
    components = [{ label: cfg.taxRegime === "VAT" ? "VAT" : "Sales Tax", ratePct: rate, amount: taxAmount }];
  }

  return {
    regime: cfg.taxRegime,
    ratePct: rate,
    subtotal: cleanSub,
    taxAmount,
    total,
    components,
  };
}
