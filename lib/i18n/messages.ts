export type SupportedLanguage = "en" | "hi" | "ar" | "es";

export const LANGUAGE_META: Record<
  SupportedLanguage,
  { code: SupportedLanguage; label: string; nativeLabel: string; dir: "ltr" | "rtl" }
> = {
  en: { code: "en", label: "English", nativeLabel: "English", dir: "ltr" },
  hi: { code: "hi", label: "Hindi", nativeLabel: "हिन्दी", dir: "ltr" },
  ar: { code: "ar", label: "Arabic", nativeLabel: "العربية", dir: "rtl" },
  es: { code: "es", label: "Spanish", nativeLabel: "Español", dir: "ltr" },
};

const EN_MESSAGES = {
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.loading": "Loading...",
  "common.search": "Search",
  "common.refresh": "Refresh",
  "common.download": "Download",
  "nav.dashboard": "Dashboard",
  "nav.stockManagement": "Stock Management",
  "nav.dailyDispatch": "Daily Dispatch",
  "nav.invoices": "Invoices & Billing",
  "nav.tickets": "Tickets & Feedback",
  "nav.compliance": "Compliance & FSSAI",
  "nav.companies": "Client Companies",
  "nav.attendance": "Workforce Attendance",
  "stock.opening": "Opening Stock",
  "stock.purchase": "Purchase",
  "stock.consumption": "Consumption / Issue",
  "stock.closing": "Closing Stock",
  "stock.variance": "Dispatch Variance",
  "stock.autoSyncDispatch": "Sync Consumption from Dispatch",
  "invoice.subtotal": "Subtotal",
  "invoice.tax": "Tax",
  "invoice.total": "Total Amount",
  "privacy.exportData": "Export Personal Data (GDPR)",
  "privacy.anonymize": "Anonymize User PII",
} as const;

export type MessageKey = keyof typeof EN_MESSAGES;

const HI_MESSAGES: Partial<Record<MessageKey, string>> = {
  "common.save": "सहेजें",
  "common.cancel": "रद्द करें",
  "common.loading": "लोड हो रहा है...",
  "common.search": "खोजें",
  "common.refresh": "रीफ्रेश करें",
  "common.download": "डाउनलोड",
  "nav.dashboard": "डैशबोर्ड",
  "nav.stockManagement": "स्टॉक प्रबंधन",
  "nav.dailyDispatch": "दैनिक डिस्पैच",
  "nav.invoices": "बिलिंग और चालान",
  "nav.tickets": "टिकट और शिकायत",
  "nav.compliance": "अनुपालन और FSSAI",
  "nav.companies": "क्लाइंट कंपनियाँ",
  "nav.attendance": "कर्मचारी उपस्थिति",
  "stock.opening": "प्रारंभिक स्टॉक",
  "stock.purchase": "खरीद",
  "stock.consumption": "खपत / जारी",
  "stock.closing": "अंतिम स्टॉक",
  "stock.variance": "डिस्पैच अंतर",
  "stock.autoSyncDispatch": "डिस्पैच से खपत सिंक करें",
  "invoice.subtotal": "उप-योग",
  "invoice.tax": "कर (GST)",
  "invoice.total": "कुल राशि",
  "privacy.exportData": "व्यक्तिगत डेटा निर्यात करें",
  "privacy.anonymize": "उपयोगकर्ता जानकारी गुमनाम करें",
};

const AR_MESSAGES: Partial<Record<MessageKey, string>> = {
  "common.save": "حفظ",
  "common.cancel": "إلغاء",
  "common.loading": "جارٍ التحميل...",
  "common.search": "بحث",
  "common.refresh": "تحديث",
  "common.download": "تنزيل",
  "nav.dashboard": "لوحة التحكم",
  "nav.stockManagement": "إدارة المخزون",
  "nav.dailyDispatch": "التوزيع اليومي",
  "nav.invoices": "الفواتير والمحاسبة",
  "nav.tickets": "التذاكر والدعم",
  "nav.compliance": "الامتثال وسلامة الغذاء",
  "nav.companies": "الشركات العميلة",
  "nav.attendance": "حضور الموظفين",
  "stock.opening": "الرصيد الافتتاحي",
  "stock.purchase": "المشتريات",
  "stock.consumption": "الاستهلاك / الصرف",
  "stock.closing": "الرصيد الختامي",
  "stock.variance": "تباين التوزيع",
  "stock.autoSyncDispatch": "مزامنة الاستهلاك من التوزيع",
  "invoice.subtotal": "المجموع الفرعي",
  "invoice.tax": "الضريبة (VAT)",
  "invoice.total": "المبلغ الإجمالي",
  "privacy.exportData": "تصدير البيانات الشخصية",
  "privacy.anonymize": "إخفاء هوية المستخدم",
};

const ES_MESSAGES: Partial<Record<MessageKey, string>> = {
  "common.save": "Guardar",
  "common.cancel": "Cancelar",
  "common.loading": "Cargando...",
  "common.search": "Buscar",
  "common.refresh": "Actualizar",
  "common.download": "Descargar",
  "nav.dashboard": "Panel Principal",
  "nav.stockManagement": "Gestión de Inventario",
  "nav.dailyDispatch": "Despacho Diario",
  "nav.invoices": "Facturas y Cobros",
  "nav.tickets": "Tickets y Soporte",
  "nav.compliance": "Cumplimiento e Higiene",
  "nav.companies": "Empresas Clientes",
  "nav.attendance": "Asistencia del Personal",
  "stock.opening": "Inventario Inicial",
  "stock.purchase": "Compras",
  "stock.consumption": "Consumo / Salida",
  "stock.closing": "Inventario Final",
  "stock.variance": "Variación de Despacho",
  "stock.autoSyncDispatch": "Sincronizar Consumo del Despacho",
  "invoice.subtotal": "Subtotal",
  "invoice.tax": "Impuesto",
  "invoice.total": "Importe Total",
  "privacy.exportData": "Exportar Datos Personales (GDPR)",
  "privacy.anonymize": "Anonimizar Datos Personales",
};

export const MESSAGES: Record<SupportedLanguage, Partial<Record<MessageKey, string>>> = {
  en: EN_MESSAGES,
  hi: HI_MESSAGES,
  ar: AR_MESSAGES,
  es: ES_MESSAGES,
};

export function resolveLanguageFromLocale(localeOrLang?: string | null): SupportedLanguage {
  const raw = String(localeOrLang || "").trim().toLowerCase();
  if (raw.startsWith("hi")) return "hi";
  if (raw.startsWith("ar")) return "ar";
  if (raw.startsWith("es")) return "es";
  return "en";
}

export function getLanguageDirection(localeOrLang?: string | null): "ltr" | "rtl" {
  const lang = resolveLanguageFromLocale(localeOrLang);
  return LANGUAGE_META[lang].dir;
}

export function translate(key: MessageKey, localeOrLang?: string | null): string {
  const lang = resolveLanguageFromLocale(localeOrLang);
  return MESSAGES[lang]?.[key] ?? EN_MESSAGES[key] ?? key;
}
