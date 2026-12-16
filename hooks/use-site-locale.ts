"use client"

import { useMemo } from "react"
import { useAuth } from "@/hooks/use-auth"
import {
  calculateRegionTax,
  formatDateInZone,
  formatDateKeyInZone,
  formatMoney,
  resolveSiteLocaleConfig,
  type SiteLocaleConfig,
} from "@/lib/i18n/locale-config"
import {
  getLanguageDirection,
  resolveLanguageFromLocale,
  translate,
  type MessageKey,
  type SupportedLanguage,
} from "@/lib/i18n/messages"

export function useSiteLocale(companyOverride?: {
  regionPreset?: string
  countryCode?: string
  locale?: string
  language?: SupportedLanguage
  timeZone?: string
  currency?: string
  taxRegime?: SiteLocaleConfig["taxRegime"]
  defaultTaxRatePct?: number
}) {
  const { userProfile } = useAuth()

  const config = useMemo(() => {
    const profileLocale = (userProfile as any)?.localeConfig as Partial<SiteLocaleConfig> | undefined
    return resolveSiteLocaleConfig({
      ...(profileLocale || {}),
      ...(companyOverride || {}),
    })
  }, [userProfile, companyOverride])

  const language = useMemo(
    () => companyOverride?.language ?? resolveLanguageFromLocale(config.locale),
    [companyOverride?.language, config.locale]
  )
  const dir = useMemo(() => getLanguageDirection(language), [language])

  return {
    config,
    language,
    dir,
    t: (key: MessageKey) => translate(key, language),
    formatMoney: (amount: number) => formatMoney(amount, config),
    formatDate: (input: Date | string | number, opts?: Intl.DateTimeFormatOptions) =>
      formatDateInZone(input, config, opts),
    formatDateKey: (input?: Date | string | number) => formatDateKeyInZone(input, config.timeZone),
    calculateTax: (subtotal: number, ratePct?: number, opts?: { interStateGst?: boolean }) =>
      calculateRegionTax(subtotal, ratePct, config, opts),
  }
}
