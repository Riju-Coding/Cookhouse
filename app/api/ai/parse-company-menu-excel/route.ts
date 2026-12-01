import { NextResponse } from "next/server"
import OpenAI from "openai"

export const runtime = "nodejs"
export const maxDuration = 300

interface SheetInput {
  fileName: string
  sheetName: string
  hintServiceId?: string
  rows: any[][]
}

interface RefService {
  id: string
  name: string
}
interface RefSubService {
  id: string
  name: string
  serviceId: string
}
interface RefMealPlan {
  id: string
  name: string
}
interface RefSubMealPlan {
  id: string
  name: string
  mealPlanId: string
}
interface RefMenuItem {
  id: string
  name: string
}

interface BuildingStructureDayService {
  serviceId: string
  subServices?: Array<{
    subServiceId: string
    mealPlans?: Array<{
      mealPlanId: string
      subMealPlans?: Array<{ subMealPlanId: string }>
    }>
  }>
}

function getEnv(name: string): string | undefined {
  const v = process.env[name]
  if (!v) return undefined
  const t = v.trim()
  return t.length ? t : undefined
}

function norm(s: string): string {
  return (s || "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function normTight(s: string): string {
  return (s || "").toUpperCase().replace(/[^A-Z0-9]/g, "")
}

// Convert Excel serial date or various human date formats to YYYY-MM-DD
function parseExcelDateValue(raw: any, monthHint?: string): string | null {
  if (raw === null || raw === undefined) return null

  // Excel serial number (approx 40000 - 55000 for years 2009-2050)
  if (typeof raw === "number" && raw > 40000 && raw < 60000) {
    const utcDays = Math.floor(raw - 25569)
    const d = new Date(utcDays * 86400 * 1000)
    if (!isNaN(d.getTime())) {
      return d.toISOString().split("T")[0]
    }
  }

  const s = String(raw).trim()
  if (!s || s.length < 3) return null

  // Already YYYY-MM-DD
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (iso) {
    const y = Number(iso[1])
    const m = Number(iso[2])
    const d = Number(iso[3])
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
    }
  }

  // DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/)
  if (dmy) {
    let d = Number(dmy[1])
    let m = Number(dmy[2])
    let y = Number(dmy[3])
    if (y < 100) y += 2000
    if (m > 12 && d <= 12) {
      // swap US MM/DD
      const tmp = d
      d = m
      m = tmp
    }
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
    }
  }

  // DD-MMM-YYYY or DD MMM YY or MMM DD or DD-MMM
  const months: Record<string, number> = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12,
  }

  const hintYear = monthHint ? Number(monthHint.split("-")[0]) : new Date().getFullYear()
  const hintMonth = monthHint ? Number(monthHint.split("-")[1]) : new Date().getMonth() + 1

  const dMonY = s.match(/(\d{1,2})[\s\-/.]+([a-zA-Z]{3,9})(?:[\s\-/.]+(\d{2,4}))?/)
  if (dMonY) {
    const d = Number(dMonY[1])
    const m = months[dMonY[2].toLowerCase()]
    let y = dMonY[3] ? Number(dMonY[3]) : hintYear
    if (y < 100) y += 2000
    if (m && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
    }
  }

  const monDY = s.match(/([a-zA-Z]{3,9})[\s\-/.]+(\d{1,2})(?:[\s,\-/.]+(\d{2,4}))?/)
  if (monDY) {
    const m = months[monDY[1].toLowerCase()]
    const d = Number(monDY[2])
    let y = monDY[3] ? Number(monDY[3]) : hintYear
    if (y < 100) y += 2000
    if (m && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
    }
  }

  // Day-of-month only (e.g., "01", "1", "Day 5") when monthHint is provided
  if (monthHint) {
    const justDay = s.match(/^(?:day\s*)?(\d{1,2})(?:st|nd|rd|th)?$/i)
    if (justDay) {
      const d = Number(justDay[1])
      if (d >= 1 && d <= 31) {
        return `${hintYear}-${String(hintMonth).padStart(2, "0")}-${String(d).padStart(2, "0")}`
      }
    }
  }

  return null
}

function getWeekdayLower(dateStr: string): string {
  const dt = new Date(`${dateStr}T00:00:00`)
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
  return days[dt.getDay()] || "monday"
}

// SQL-trained catering dish classifier -> determines best (mealPlanName, subMealPlanName, reasoning)
function inferMealPlanAndSmpFromDish(
  dishName: string,
  categoryHint: string,
  serviceName: string
): { mpHint: string; smpHint: string; reason: string } {
  const d = dishName.toUpperCase()
  const c = (categoryHint || "").toUpperCase()
  const svc = (serviceName || "").toUpperCase()

  // Non-Veg checks first
  if (d.includes("BOILED EGG") || d === "EGG-PC") {
    return { mpHint: "Non Veg", smpHint: "Boiled Egg", reason: "Egg piece rule -> Boiled Egg" }
  }
  if (d.includes("OMELETTE") || d.includes("OMLET") || d.includes("SCRAMBLED EGG") || d.includes("BHURJI")) {
    return { mpHint: "Non Veg", smpHint: "Egg Preparations", reason: "Egg prep rule -> Egg Preparations" }
  }
  if (d.includes("EGG") && (d.includes("CURRY") || d.includes("MASALA") || d.includes("GRAVY"))) {
    return { mpHint: "Non Veg", smpHint: "Indian Egg Gravy", reason: "Egg gravy rule -> Indian Egg Gravy" }
  }
  if (d.includes("MUTTON") || d.includes("KEEMA") || d.includes("GOSHT") || d.includes("ROGAN JOSH")) {
    return { mpHint: "Non Veg", smpHint: "Indian Mutton Gravy", reason: "Mutton dish -> Indian Mutton Gravy" }
  }
  if (d.includes("FISH") || d.includes("BASA") || d.includes("ROHU")) {
    return { mpHint: "Non Veg", smpHint: "Indian Fish Gravy", reason: "Fish dish -> Indian Fish Gravy" }
  }
  if (d.includes("CHICKEN") || d.includes("MURG")) {
    if (d.includes("TIKKA") || d.includes("TANDOORI") || d.includes("ROASTED") || d.includes("DRY") || d.includes("KEBAB")) {
      return { mpHint: "Non Veg", smpHint: "Chicken Tikka Dry", reason: "Dry chicken starter -> Chicken Tikka Dry" }
    }
    if (d.includes("SANDWICH") || d.includes("S/W")) {
      return { mpHint: "Sandwiches", smpHint: "Non Veg Sandwich", reason: "Non-veg sandwich -> Non Veg Sandwich" }
    }
    if (d.includes("BIRYANI")) {
      return { mpHint: "Rice", smpHint: "Non Veg Rice", reason: "Chicken biryani -> Non Veg Rice" }
    }
    return { mpHint: "Non Veg", smpHint: "Indian Chicken Gravy", reason: "Chicken dish -> Indian Chicken Gravy" }
  }

  // Soup & Soup Stick
  if (d.includes("SOUP STICK") || d.includes("BREAD STICK")) {
    return { mpHint: "Soup", smpHint: "Soup Stick", reason: "Soup stick -> Soup Stick (Pcs)" }
  }
  if (d.includes("SOUP") || d.includes("SHORBA") || d.includes("SORBA") || c.includes("SOUP")) {
    if (d.includes("CHICKEN") || d.includes("NON VEG") || d.includes("NONVEG")) {
      return { mpHint: "Soup", smpHint: "Non Veg Soup", reason: "Non-veg soup -> Non Veg Soup" }
    }
    return { mpHint: "Soup", smpHint: "Veg Soup", reason: "Veg soup -> Veg Soup" }
  }

  // Papad & Fryums
  if (d.includes("FRYUM") || c.includes("FRYUM")) {
    return { mpHint: "Papad", smpHint: "Fryums", reason: "Fryums weight rule -> Fryums" }
  }
  if (d.includes("PAPAD") || c.includes("PAPAD")) {
    return { mpHint: "Papad", smpHint: "Papad", reason: "Papad piece rule -> Papad" }
  }

  // Sweets: SQL is_piece rule (Sweet-Pcs vs Sweets)
  if (
    d.includes("GULAB JAMUN") ||
    d.includes("RASGULLA") ||
    d.includes("BURFI") ||
    d.includes("BARFI") ||
    d.includes("LADOO") ||
    d.includes("LADDU") ||
    d.includes("PEDHA") ||
    d.includes("PEDA") ||
    d.includes("RASMALAI") ||
    d.includes("CHAM CHAM") ||
    d.includes("KALAKAND") ||
    d.includes("BALUSHAHI") ||
    d.includes("MUFFIN") ||
    d.includes("PASTRY") ||
    d.includes("BROWNIE") ||
    d.includes("CAKE") ||
    d.includes("GUJIYA") ||
    d.includes("MALPUA") ||
    d.includes("SANDESH") ||
    d.includes("JALEBI")
  ) {
    return { mpHint: "Sweet", smpHint: "Sweet-Pcs", reason: "Piece sweet rule (is_piece=1) -> Sweet-Pcs" }
  }
  if (
    d.includes("HALWA") ||
    d.includes("KHEER") ||
    d.includes("SEVIYAN") ||
    d.includes("SEWIAN") ||
    d.includes("CUSTARD") ||
    d.includes("PHIRNI") ||
    d.includes("FIRNI") ||
    d.includes("PAYASAM") ||
    d.includes("PYSUM") ||
    d.includes("RABRI") ||
    d.includes("SHAHI TUKDA") ||
    d.includes("MOUSSE") ||
    d.includes("PUDDING") ||
    c.includes("SWEET") ||
    c.includes("DESSERT")
  ) {
    return { mpHint: "Sweet", smpHint: "Sweets", reason: "Weight sweet rule (is_piece=0) -> Sweets" }
  }

  // Roti / Parantha / Breads
  if (d.includes("PARANTHA") || d.includes("PARATHA") || c.includes("PARANTHA")) {
    return { mpHint: "Roti", smpHint: "Parantha", reason: "Parantha piece rule -> Parantha" }
  }
  if (d.includes("NAAN") || d.includes("KULCHA") || d.includes("POORI") || d.includes("PURI") || d.includes("BHATURA") || d.includes("MISSI")) {
    return { mpHint: "Roti", smpHint: "Roti 3", reason: "Special Indian bread -> Roti 3" }
  }
  if (d.includes("ROTI") || d.includes("CHAPATI") || d.includes("PHULKA") || c.includes("ROTI")) {
    return { mpHint: "Roti", smpHint: "Tawa Roti", reason: "Tawa roti piece rule -> Tawa Roti" }
  }

  // Raita & Curd
  if (d.includes("RAITA") || d.includes("BOONDI") || c.includes("RAITA")) {
    return { mpHint: "Raita", smpHint: "Raita 1", reason: "Raita category -> Raita 1" }
  }
  if (d.includes("CURD") || d.includes("DAHI")) {
    if (d.includes("FLAVOUR") || d.includes("FLAVOR") || d.includes("SWEET") || d.includes("MANGO") || d.includes("STRAWBERRY")) {
      return { mpHint: "Raita", smpHint: "Flavored Curd", reason: "Flavored curd -> Flavored Curd" }
    }
    return { mpHint: "Raita", smpHint: "Plain Curd", reason: "Plain curd -> Plain Curd" }
  }

  // Rice
  if (d.includes("FRIED RICE") || d.includes("MEXICAN RICE") || d.includes("HERB RICE") || d.includes("CORN RICE") || d.includes("CONTI RICE")) {
    return { mpHint: "Rice", smpHint: "Conti Rice", reason: "Continental/fried rice -> Conti Rice" }
  }
  if (d.includes("RICE") || d.includes("PULAO") || d.includes("KHICHDI") || d.includes("BIRYANI") || c.includes("RICE")) {
    return { mpHint: "Rice", smpHint: "Indian Rice", reason: "Rice category -> Indian Rice" }
  }

  // Dal
  if (
    d.includes("DAL") ||
    d.includes("RAJMA") ||
    d.includes("CHHOLE") ||
    d.includes("CHOLE") ||
    d.includes("KADHI") ||
    d.includes("LOBIYA") ||
    d.includes("SAMBHAR") ||
    d.includes("SAMBAR") ||
    c.includes("DAL")
  ) {
    if (!d.includes("HALWA") && !d.includes("VADA") && !d.includes("CHILLA")) {
      return { mpHint: "Dal", smpHint: "Dal", reason: "Pulses/Dal rule -> Dal" }
    }
  }

  // Paneer Gravy vs Indian Gravy vs Conti Gravy
  if (d.includes("PANEER") && !d.includes("SALAD") && !d.includes("SANDWICH") && !d.includes("PARANTHA") && !d.includes("TIKKA DRY")) {
    return { mpHint: "Gravy", smpHint: "Indian Gravy(Paneer)", reason: "Detected Paneer gravy -> Indian Gravy(Paneer)" }
  }
  if (
    c.includes("GRAVY") ||
    d.includes("CURRY") ||
    d.includes("KOFTA") ||
    d.includes("KORMA") ||
    d.includes("MASALA") ||
    d.includes("MAKHANI") ||
    d.includes("LABABDAR") ||
    d.includes("RASSA") ||
    d.includes("CHANA") ||
    d.includes("GRAVY")
  ) {
    if (d.includes("MANCHURIAN") || d.includes("WHITE SAUCE") || d.includes("RED SAUCE") || d.includes("PASTA") || d.includes("AU GRATIN") || c.includes("CONTI")) {
      return { mpHint: "Gravy", smpHint: "Conti Veg", reason: "Continental/Chinese gravy -> Conti Veg" }
    }
    return { mpHint: "Gravy", smpHint: "Indian Gravy", reason: "Veg gravy -> Indian Gravy" }
  }

  // Salad
  if (d.includes("SPROUT")) {
    return { mpHint: "Salad", smpHint: "Sprouts Bar", reason: "Sprouts -> Sprouts Bar" }
  }
  if (d.includes("SALAD") || c.includes("SALAD") || d.includes("KACHUMBER") || d.includes("KIMCHI") || d.includes("COLESLAW")) {
    if (d.includes("GREEK") || d.includes("CAESAR") || d.includes("RUSSIAN") || d.includes("PASTA SALAD") || d.includes("WALDORF") || c.includes("CONTI")) {
      return { mpHint: "Salad", smpHint: "Conti Veg Salad", reason: "Continental salad -> Conti Veg Salad" }
    }
    if (d.includes("HEALTHY") || d.includes("CHANA") || d.includes("CORN") || d.includes("BEAN")) {
      return { mpHint: "Salad", smpHint: "Healthy Salad", reason: "Protein/bean salad -> Healthy Salad" }
    }
    return { mpHint: "Salad", smpHint: "Green Salad", reason: "Standard salad -> Green Salad" }
  }

  // Achar / Chutney / Dips
  if (d.includes("CHUTNEY") || d.includes("CHUTNI")) {
    return { mpHint: "Achar & Chutney", smpHint: "Chutney 1", reason: "Chutney -> Chutney 1" }
  }
  if (d.includes("ACHAR") || d.includes("PICKLE")) {
    return { mpHint: "Achar & Chutney", smpHint: "Achar", reason: "Pickle/Achar -> Achar" }
  }

  // Drinks
  if (d.includes("LASSI") || d.includes("CHAAS") || d.includes("CHHACH") || d.includes("BUTTERMILK")) {
    return { mpHint: "Drinks", smpHint: "Lassi", reason: "Lassi/Chaas -> Lassi" }
  }
  if (d.includes("JUICE") || d.includes("SHAKE") || d.includes("JALJEERA") || d.includes("SHIKANJI") || d.includes("AAM PANNA") || d.includes("NIMBU") || c.includes("DRINK") || c.includes("BEVERAGE")) {
    return { mpHint: "Drinks", smpHint: "Prepared Drink", reason: "Beverage -> Prepared Drink" }
  }
  if (d.includes("TEA") || d.includes("CHAI") || d.includes("COFFEE")) {
    return { mpHint: "Tea", smpHint: "Tea", reason: "Tea/Coffee -> Tea" }
  }
  if (d.includes("MILK")) {
    return { mpHint: "Milk", smpHint: "Milk", reason: "Milk -> Milk" }
  }

  // Fruits
  if (d.includes("BANANA")) {
    return { mpHint: "Fruit", smpHint: "Banana", reason: "Banana -> Banana" }
  }
  if (d.includes("CUT FRUIT") || d.includes("PAPAYA") || d.includes("WATERMELON") || d.includes("MELON") || d.includes("PINEAPPLE")) {
    return { mpHint: "Fruit", smpHint: "Cut 1", reason: "Cut fruit -> Cut 1" }
  }
  if (d.includes("APPLE") || d.includes("ORANGE") || d.includes("PEAR") || d.includes("GUAVA") || d.includes("FRUIT") || c.includes("FRUIT")) {
    return { mpHint: "Fruit", smpHint: "Fruits", reason: "Fruit -> Fruits" }
  }

  // Breakfast & Snacks specific
  if (d.includes("SANDWICH") || d.includes("S/W") || c.includes("SANDWICH")) {
    return { mpHint: "Sandwiches", smpHint: "Veg Sandwich", reason: "Veg sandwich -> Veg Sandwich" }
  }
  if (d.includes("BREAD")) {
    if (d.includes("BROWN")) return { mpHint: "Breads", smpHint: "Brown Bread", reason: "Brown bread -> Brown Bread" }
    if (d.includes("MULTI")) return { mpHint: "Breads", smpHint: "Multigrain Bread", reason: "Multigrain bread -> Multigrain Bread" }
    return { mpHint: "Breads", smpHint: "White Bread", reason: "White bread -> White Bread" }
  }
  if (d.includes("BUTTER") || d.includes("JAM")) {
    return { mpHint: "Breads", smpHint: "Butter & Jam", reason: "Butter & Jam -> Butter & Jam" }
  }
  if (d.includes("CORNFLAKE") || d.includes("CHOCOS") || d.includes("MUESLI") || d.includes("OATS")) {
    const smp = d.includes("CHOCOS") ? "Chocos" : d.includes("MUESLI") ? "Muesli" : d.includes("OATS") ? "Oats" : "Cornflakes"
    return { mpHint: "Cereals", smpHint: smp, reason: `Cereal -> ${smp}` }
  }
  if (d.includes("IDLI") || d.includes("DOSA") || d.includes("VADA") || d.includes("WADA") || d.includes("UTTAPAM") || d.includes("APPE") || c.includes("SOUTH INDIAN")) {
    return { mpHint: "Main Item", smpHint: "South Indian Dish", reason: "South Indian breakfast -> South Indian Dish" }
  }
  if (d.includes("POHA") || d.includes("UPMA") || d.includes("DALIA") || d.includes("VERMICELLI") || d.includes("SEVIYAN NAMKEEN")) {
    return { mpHint: "Main Item", smpHint: "Light Dish", reason: "Light breakfast dish -> Light Dish" }
  }
  if (d.includes("PASTA") || d.includes("MACARONI") || d.includes("MACRONI") || d.includes("NOODLE") || d.includes("HASH BROWN")) {
    return { mpHint: "Main Item", smpHint: "Western Dish", reason: "Western dish -> Western Dish" }
  }
  if (svc.includes("SNACK") || c.includes("SNACK") || c.includes("STARTER")) {
    return { mpHint: "Snacks", smpHint: "Veg Snacks", reason: "Snacks section -> Veg Snacks" }
  }

  // Dry Veg fallback
  if (
    c.includes("DRY") ||
    c.includes("SABZI") ||
    c.includes("SUBZI") ||
    c.includes("VEG") ||
    d.includes("ALOO") ||
    d.includes("GOBHI") ||
    d.includes("BHINDI") ||
    d.includes("BAINGAN") ||
    d.includes("CABBAGE") ||
    d.includes("MIX VEG") ||
    d.includes("BEANS") ||
    d.includes("TORI") ||
    d.includes("LAUKI") ||
    d.includes("KARELA") ||
    d.includes("GAJAR") ||
    d.includes("MATAR") ||
    d.includes("SHIMLA") ||
    d.includes("JEERA ALOO")
  ) {
    return { mpHint: "Dry", smpHint: "Indian Dry", reason: "Dry Sabzi rule -> Indian Dry" }
  }

  if (svc.includes("BREAKFAST")) {
    return { mpHint: "Main Item", smpHint: "Indian Dish", reason: "Breakfast main item -> Indian Dish" }
  }

  return { mpHint: "Dry", smpHint: "Indian Dry", reason: "Default catering fallback -> Indian Dry" }
}

// Resolve extracted entry to the building's exact MealPlanStructure (serviceId, subServiceId, mealPlanId, subMealPlanId)
function resolveStructureSlot(params: {
  date: string
  rawService: string
  hintServiceId?: string
  rawSubService?: string
  rawMealPlan?: string
  rawSubMealPlan?: string
  dishName: string
  buildingStructure: Record<string, BuildingStructureDayService[]> | null
  services: RefService[]
  subServices: RefSubService[]
  mealPlans: RefMealPlan[]
  subMealPlans: RefSubMealPlan[]
  selectedServiceIds: string[]
}): {
  serviceId: string
  subServiceId: string
  mealPlanId: string
  subMealPlanId: string
  reasoning: string
} | null {
  const {
    date,
    rawService,
    hintServiceId,
    rawSubService,
    rawMealPlan,
    rawSubMealPlan,
    dishName,
    buildingStructure,
    services,
    subServices,
    mealPlans,
    subMealPlans,
    selectedServiceIds,
  } = params

  // 1. Resolve Service ID
  let serviceId = hintServiceId || ""
  const rsNorm = norm(rawService)
  if (!serviceId && rsNorm) {
    const matchedSvc = services.find((s) => {
      const sn = norm(s.name)
      if (sn === rsNorm || rsNorm.includes(sn) || sn.includes(rsNorm)) return true
      if ((rsNorm === "BF" || rsNorm.includes("BREAKFAST")) && sn.includes("BREAKFAST")) return true
      if ((rsNorm.includes("HIGH TEA") || rsNorm.includes("SNACK")) && sn.includes("SNACK")) return true
      return false
    })
    if (matchedSvc) serviceId = matchedSvc.id
  }
  if (!serviceId || (selectedServiceIds.length > 0 && !selectedServiceIds.includes(serviceId))) {
    if (selectedServiceIds.length === 1) {
      serviceId = selectedServiceIds[0]
    } else if (selectedServiceIds.length > 0 && !serviceId) {
      serviceId = selectedServiceIds[0]
    } else if (services.length > 0 && !serviceId) {
      serviceId = services[0].id
    }
  }
  const svcObj = services.find((s) => s.id === serviceId)
  const svcName = svcObj?.name || rawService || "Lunch"

  // 2. Infer catering MealPlan & SubMealPlan from dish + Excel category label
  const inferred = inferMealPlanAndSmpFromDish(
    dishName,
    [rawMealPlan, rawSubMealPlan].filter(Boolean).join(" "),
    svcName
  )

  const candidateMpName = rawMealPlan || inferred.mpHint
  const candidateSmpName = rawSubMealPlan || inferred.smpHint

  // 3. Look up allowed slots in buildingStructure for that weekday (or across any day for that service)
  const dayKey = getWeekdayLower(date)
  const dayServices = buildingStructure?.[dayKey] || []
  let svcStruct = dayServices.find((s) => s.serviceId === serviceId)
  if (!svcStruct && buildingStructure) {
    for (const d of Object.keys(buildingStructure)) {
      const found = (buildingStructure[d] || []).find((s) => s.serviceId === serviceId)
      if (found) {
        svcStruct = found
        break
      }
    }
  }

  // Helper to score a (subServiceId, mealPlanId, subMealPlanId) candidate
  const scoreSlot = (ssId: string, mpId: string, smpId: string): number => {
    let score = 0
    const ssName = subServices.find((x) => x.id === ssId)?.name || ""
    const mpName = mealPlans.find((x) => x.id === mpId)?.name || ""
    const smpName = subMealPlans.find((x) => x.id === smpId)?.name || ""

    if (rawSubService) {
      if (norm(ssName) === norm(rawSubService)) score += 30
      else if (norm(ssName).includes(norm(rawSubService)) || norm(rawSubService).includes(norm(ssName))) score += 18
    } else if (norm(ssName).includes("BUFFET")) {
      score += 12 // Prefer Buffet when sub-service not specified
    }

    // SubMealPlan match (highest priority: inferred SMP from dish name!)
    if (norm(smpName) === norm(inferred.smpHint)) score += 60
    else if (norm(smpName) === norm(candidateSmpName)) score += 45
    else if (norm(smpName).includes(norm(inferred.smpHint)) || norm(inferred.smpHint).includes(norm(smpName))) score += 28

    // MealPlan match
    if (norm(mpName) === norm(inferred.mpHint)) score += 35
    else if (norm(mpName) === norm(candidateMpName)) score += 25
    else if (norm(mpName).includes(norm(inferred.mpHint)) || norm(inferred.mpHint).includes(norm(mpName))) score += 15

    return score
  }

  if (svcStruct && svcStruct.subServices && svcStruct.subServices.length > 0) {
    let best: { ssId: string; mpId: string; smpId: string; score: number } | null = null
    for (const ss of svcStruct.subServices) {
      for (const mp of ss.mealPlans || []) {
        for (const smp of mp.subMealPlans || []) {
          const sc = scoreSlot(ss.subServiceId, mp.mealPlanId, smp.subMealPlanId)
          if (!best || sc > best.score) {
            best = { ssId: ss.subServiceId, mpId: mp.mealPlanId, smpId: smp.subMealPlanId, score: sc }
          }
        }
      }
    }
    if (best && best.score > 0) {
      return {
        serviceId,
        subServiceId: best.ssId,
        mealPlanId: best.mpId,
        subMealPlanId: best.smpId,
        reasoning: inferred.reason,
      }
    }
  }

  // 4. Fallback to global Services / SubServices / MealPlans / SubMealPlans catalogs
  const fallbackSs =
    subServices.find((ss) => ss.serviceId === serviceId && norm(ss.name).includes(norm(rawSubService || "BUFFET"))) ||
    subServices.find((ss) => ss.serviceId === serviceId) ||
    subServices[0]

  const matchedSmp =
    subMealPlans.find((s) => norm(s.name) === norm(inferred.smpHint)) ||
    subMealPlans.find((s) => norm(s.name) === norm(candidateSmpName)) ||
    subMealPlans.find((s) => norm(s.name).includes(norm(inferred.smpHint))) ||
    subMealPlans.find((s) => {
      const mp = mealPlans.find((m) => m.id === s.mealPlanId)
      return mp && norm(mp.name) === norm(inferred.mpHint)
    }) ||
    subMealPlans[0]

  if (!fallbackSs || !matchedSmp) return null

  return {
    serviceId,
    subServiceId: fallbackSs.id,
    mealPlanId: matchedSmp.mealPlanId,
    subMealPlanId: matchedSmp.id,
    reasoning: `${inferred.reason} (Catalog fallback)`,
  }
}

// Match dish string to existing menuItems
function matchMenuItem(
  dishName: string,
  menuItems: RefMenuItem[],
  tightMap: Map<string, RefMenuItem>,
  normMap: Map<string, RefMenuItem>
): { menuItemId: string | null; menuItemName: string; isNewItem: boolean; confidence: "exact" | "fuzzy" | "new" } {
  const clean = dishName.trim()
  const t = normTight(clean)
  const n = norm(clean)

  if (tightMap.has(t)) {
    const m = tightMap.get(t)!
    return { menuItemId: m.id, menuItemName: m.name, isNewItem: false, confidence: "exact" }
  }
  if (normMap.has(n)) {
    const m = normMap.get(n)!
    return { menuItemId: m.id, menuItemName: m.name, isNewItem: false, confidence: "exact" }
  }

  // Token overlap fuzzy match (strict threshold >= 0.78 to prevent false merges like "ALOO GOBHI" -> "ALOO MATAR")
  const tokens = n.split(" ").filter((w) => w.length >= 2)
  if (tokens.length > 0) {
    let bestItem: RefMenuItem | null = null
    let bestScore = 0
    for (const mi of menuItems) {
      const mn = norm(mi.name)
      const mTokens = mn.split(" ").filter((w) => w.length >= 2)
      if (mTokens.length === 0) continue
      const overlap = tokens.filter((w) => mTokens.includes(w)).length
      const score = (2 * overlap) / (tokens.length + mTokens.length)
      if (score > bestScore) {
        bestScore = score
        bestItem = mi
      }
    }
    if (bestItem && bestScore >= 0.8) {
      return { menuItemId: bestItem.id, menuItemName: bestItem.name, isNewItem: false, confidence: "fuzzy" }
    }
  }

  return { menuItemId: null, menuItemName: clean.toUpperCase(), isNewItem: true, confidence: "new" }
}

function splitDishesInCell(cellVal: any): string[] {
  if (cellVal === null || cellVal === undefined) return []
  const s = String(cellVal).trim()
  if (!s || s === "-" || s === "—" || /^nil$/i.test(s) || /^n\/a$/i.test(s) || /^holiday$/i.test(s) || /^closed$/i.test(s)) {
    return []
  }
  // Split by newline, comma, pipe, plus, or spaced slash (" / ") — keep "S/W" intact!
  return s
    .split(/\r?\n|,|\||\s+\/\s+|\s+\+\s+/)
    .map((p) => p.replace(/^[\d.\-*•]+\s*/, "").trim())
    .filter((p) => p.length >= 2 && !/^\d+(\.\d+)?$/.test(p))
}

// Deterministic fallback Excel grid parser when AI is unavailable or fails
function deterministicParseSheet(sheet: SheetInput, monthHint?: string): Array<{
  date: string
  rawService: string
  rawCategory: string
  dishes: string[]
}> {
  const rows = sheet.rows || []
  const extracted: Array<{ date: string; rawService: string; rawCategory: string; dishes: string[] }> = []

  // Case 1: Horizontal dates across a header row
  let dateHeaderRowIdx = -1
  let dateCols: Array<{ col: number; date: string }> = []
  for (let r = 0; r < Math.min(15, rows.length); r++) {
    const found: Array<{ col: number; date: string }> = []
    for (let c = 0; c < (rows[r]?.length || 0); c++) {
      const dt = parseExcelDateValue(rows[r][c], monthHint)
      if (dt) found.push({ col: c, date: dt })
    }
    if (found.length >= 2) {
      dateHeaderRowIdx = r
      dateCols = found
      break
    }
  }

  if (dateHeaderRowIdx >= 0 && dateCols.length >= 2) {
    let currentService = sheet.sheetName || "Lunch"
    const firstDateCol = dateCols[0].col
    for (let r = dateHeaderRowIdx + 1; r < rows.length; r++) {
      const row = rows[r] || []
      const labelParts = row.slice(0, firstDateCol).map((x) => String(x || "").trim()).filter(Boolean)
      const label = labelParts.join(" ").trim()
      if (!label) continue

      // Check if this row is a section header (e.g., "BREAKFAST", "LUNCH", "DINNER", "SNACKS") with empty dish cells
      const hasDishesInDates = dateCols.some((dc) => splitDishesInCell(row[dc.col]).length > 0)
      const upperL = label.toUpperCase()
      if (!hasDishesInDates && /(BREAKFAST|LUNCH|DINNER|SNACK|HIGH TEA|TUCK)/i.test(upperL)) {
        currentService = label
        continue
      }

      for (const dc of dateCols) {
        const dishes = splitDishesInCell(row[dc.col])
        if (dishes.length > 0) {
          extracted.push({
            date: dc.date,
            rawService: currentService,
            rawCategory: label,
            dishes,
          })
        }
      }
    }
    return extracted
  }

  // Case 2: Vertical dates down a column
  let dateColIdx = -1
  let colHeaderIdx = -1
  for (let r = 0; r < Math.min(10, rows.length); r++) {
    for (let c = 0; c < Math.min(5, rows[r]?.length || 0); c++) {
      let validDatesBelow = 0
      for (let rr = r + 1; rr < Math.min(rows.length, r + 10); rr++) {
        if (parseExcelDateValue(rows[rr]?.[c], monthHint)) validDatesBelow++
      }
      if (validDatesBelow >= 2) {
        colHeaderIdx = r
        dateColIdx = c
        break
      }
    }
    if (dateColIdx >= 0) break
  }

  if (dateColIdx >= 0) {
    const headers = rows[colHeaderIdx] || []
    for (let r = colHeaderIdx + 1; r < rows.length; r++) {
      const dt = parseExcelDateValue(rows[r]?.[dateColIdx], monthHint)
      if (!dt) continue
      for (let c = 0; c < (rows[r]?.length || 0); c++) {
        if (c === dateColIdx) continue
        const hdr = String(headers[c] || "").trim()
        if (!hdr || /^(day|date|s\.?no|sr)/i.test(hdr)) continue
        const dishes = splitDishesInCell(rows[r][c])
        if (dishes.length > 0) {
          extracted.push({
            date: dt,
            rawService: sheet.sheetName || hdr,
            rawCategory: hdr,
            dishes,
          })
        }
      }
    }
  }

  return extracted
}

function getAiCandidates() {
  const geminiKey = getEnv("GEMINI_API_KEY") || getEnv("GOOGLE_API_KEY")
  const bedrockKey = getEnv("AWS_BEARER_TOKEN_BEDROCK") || getEnv("OPENAI_API_KEY")
  const bedrockUrl = getEnv("OPENAI_BASE_URL") || "https://bedrock-mantle.ap-south-1.api.aws/v1"
  const bedrockModel = getEnv("BEDROCK_MANTLE_MODEL") || "openai.gpt-oss-120b"
  const naraKey = getEnv("NARA_API_KEY")

  const out: Array<{ apiKey: string; baseURL: string; model: string }> = []
  if (geminiKey) {
    out.push({ apiKey: geminiKey, baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/", model: "gemini-2.5-flash" })
    out.push({ apiKey: geminiKey, baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/", model: "gemini-flash-latest" })
  }
  if (bedrockKey) {
    out.push({ apiKey: bedrockKey, baseURL: bedrockUrl, model: bedrockModel })
  }
  if (naraKey) {
    out.push({ apiKey: naraKey, baseURL: "https://router.bynara.id/v1", model: "claude-sonnet-5" })
  }
  return out
}

async function aiExtractFromSheet(
  sheet: SheetInput,
  contextInfo: {
    companyName: string
    buildingName: string
    monthHint?: string
    selectedServices: RefService[]
    allowedSmpNames: string[]
  }
): Promise<{
  entries: Array<{ date: string; rawService: string; rawSubService?: string; rawCategory: string; rawSmp?: string; dishes: string[] }>
  usedAi: boolean
  aiModelUsed?: string
}> {
  const candidates = getAiCandidates()
  if (candidates.length === 0) {
    return { entries: deterministicParseSheet(sheet, contextInfo.monthHint), usedAi: false }
  }

  // Format sheet rows compactly (trim trailing empty cells & truncate absurdly long empty tails)
  const nonEmptyRows = (sheet.rows || [])
    .map((r, idx) => {
      const trimmed = (r || []).map((cell) => {
        if (cell === null || cell === undefined) return ""
        if (typeof cell === "number" && cell > 40000 && cell < 60000) {
          return parseExcelDateValue(cell, contextInfo.monthHint) || String(cell)
        }
        return String(cell).trim()
      })
      while (trimmed.length > 0 && trimmed[trimmed.length - 1] === "") trimmed.pop()
      return { rowIdx: idx + 1, cells: trimmed }
    })
    .filter((r) => r.cells.some((c) => c !== ""))
    .slice(0, 140)

  if (nonEmptyRows.length === 0) {
    return { entries: [], usedAi: false }
  }

  const hintService = contextInfo.selectedServices.find((s) => s.id === sheet.hintServiceId)?.name

  const systemPrompt = `You are an expert Indian corporate catering Menu Extraction AI Agent for Cookhouse.
Your task is to read an uploaded Excel spreadsheet grid (which may NOT explicitly contain Sub-Meal-Plan names) and extract EVERY scheduled food item along with its normalized ISO date (YYYY-MM-DD), Service (Meal Time), Meal Plan, and Sub-Meal-Plan.

Target Context:
- Company: ${contextInfo.companyName} | Building: ${contextInfo.buildingName}
- Selected Services (Meal Times): ${contextInfo.selectedServices.map((s) => s.name).join(", ")}
${hintService ? `- This specific sheet was uploaded under Meal Time: "${hintService}"` : ""}
- Year/Month Hint for ambiguous dates (e.g. "01-Dec" or "Day 1"): ${contextInfo.monthHint || "Current Year"}
- Valid Sub-Meal-Plans in this building's structure: ${contextInfo.allowedSmpNames.join(", ")}

Catering Sub-Meal-Plan Classification Rules (when SMP is missing from Excel):
- Paneer curries/gravies (Shahi Paneer, Kadhai Paneer, Matar Paneer) -> MealPlan: "Gravy", SubMealPlan: "Indian Gravy(Paneer)"
- Non-paneer Indian Veg Gravies (Aloo Matar, Kofta, Rajma/Chole if Gravy, Veg Curry) -> MealPlan: "Gravy", SubMealPlan: "Indian Gravy"
- Dals/Kadhi/Rajma/Chhole -> MealPlan: "Dal", SubMealPlan: "Dal"
- Dry Sabzi (Aloo Gobhi, Bhindi, Mix Veg, Jeera Aloo) -> MealPlan: "Dry", SubMealPlan: "Indian Dry"
- Rice/Pulao/Biryani Veg -> MealPlan: "Rice", SubMealPlan: "Indian Rice"
- Roti/Chapati/Phulka -> MealPlan: "Roti", SubMealPlan: "Tawa Roti"; Parantha -> "Parantha"; Naan/Kulcha/Poori -> "Roti 3"
- Piece Sweets (Gulab Jamun, Rasgulla, Ladoo, Burfi, Rasmalai, Jalebi, Muffin, Cake) -> MealPlan: "Sweet", SubMealPlan: "Sweet-Pcs"
- Weight Sweets (Halwa, Kheer, Seviyan, Custard, Phirni, Rabri) -> MealPlan: "Sweet", SubMealPlan: "Sweets"
- Salads -> MealPlan: "Salad", SubMealPlan: "Green Salad" / "Conti Veg Salad" / "Healthy Salad"
- Raita/Curd -> MealPlan: "Raita", SubMealPlan: "Raita 1" / "Plain Curd"
- Papad -> "Papad"; Fryums -> "Fryums"; Veg Soup -> "Veg Soup"; Soup Stick -> "Soup Stick"
- Non-Veg Chicken Curry/Gravy -> "Indian Chicken Gravy"; Boiled Egg -> "Boiled Egg"; Omelette/Bhurji -> "Egg Preparations"; Egg Curry -> "Indian Egg Gravy"
- Breakfast: Idli/Dosa/Vada/Uttapam -> "South Indian Dish"; Poha/Upma/Dalia -> "Light Dish"; Sandwich -> "Veg Sandwich"; Bread -> "White Bread"/"Brown Bread"; Cornflakes/Chocos/Oats -> Cereals

Instructions:
1. Inspect headers carefully (whether dates are across columns OR down rows).
2. Extract EVERY valid food dish cell; split multiple dishes in one cell into separate strings in "dishes".
3. Ignore non-food notes, holidays, blank cells, or "Weekly Off".
4. Return ONLY valid JSON object:
{
  "entries": [
    {
      "date": "YYYY-MM-DD",
      "service": "Breakfast|Lunch|Snacks|Dinner",
      "subService": "Buffet|Veg Combo|Non Veg Combo|Thali|High Tea|...",
      "mealPlan": "Gravy|Dal|Dry|Rice|Roti|Sweet|Salad|Raita|Non Veg|...",
      "subMealPlan": "exact or closest valid Sub-Meal-Plan name",
      "dishes": ["DISH NAME 1", "DISH NAME 2"]
    }
  ]
}`

  const userContent = `File: ${sheet.fileName} | Sheet: ${sheet.sheetName}\nRows (JSON array of {rowIdx, cells}):\n${JSON.stringify(nonEmptyRows)}`

  for (const cand of candidates) {
    try {
      const client = new OpenAI({ apiKey: cand.apiKey, baseURL: cand.baseURL })
      const resp = await client.chat.completions.create({
        model: cand.model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent },
        ],
        temperature: 0.1,
      })
      const text = resp.choices?.[0]?.message?.content || ""
      const jsonMatch = text.match(/\{[\s\S]*\}/)
      if (!jsonMatch) continue
      const parsed = JSON.parse(jsonMatch[0])
      if (Array.isArray(parsed.entries) && parsed.entries.length > 0) {
        const cleanEntries = parsed.entries
          .map((e: any) => {
            const normDate = parseExcelDateValue(e.date, contextInfo.monthHint) || (typeof e.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : null)
            if (!normDate) return null
            const dishes = Array.isArray(e.dishes)
              ? e.dishes.flatMap((d: any) => splitDishesInCell(d))
              : splitDishesInCell(e.dishes || e.dish || "")
            if (dishes.length === 0) return null
            return {
              date: normDate,
              rawService: String(e.service || hintService || sheet.sheetName || "Lunch"),
              rawSubService: e.subService ? String(e.subService) : undefined,
              rawCategory: String(e.mealPlan || ""),
              rawSmp: e.subMealPlan ? String(e.subMealPlan) : undefined,
              dishes,
            }
          })
          .filter(Boolean) as any[]

        if (cleanEntries.length > 0) {
          return { entries: cleanEntries, usedAi: true, aiModelUsed: cand.model }
        }
      }
    } catch (err) {
      console.warn(`AI Excel parse candidate ${cand.model} failed, trying next:`, err)
    }
  }

  return { entries: deterministicParseSheet(sheet, contextInfo.monthHint), usedAi: false }
}

export async function POST(req: Request) {
  try {
    const body = await req.json()
    const {
      sheets = [],
      companyId,
      companyName = "",
      buildingId,
      buildingName = "",
      selectedServiceIds = [],
      monthHint,
      buildingStructure = null,
      services = [],
      subServices = [],
      mealPlans = [],
      subMealPlans = [],
      menuItems = [],
    } = body as {
      sheets: SheetInput[]
      companyId: string
      companyName: string
      buildingId: string
      buildingName: string
      selectedServiceIds: string[]
      monthHint?: string
      buildingStructure: Record<string, BuildingStructureDayService[]> | null
      services: RefService[]
      subServices: RefSubService[]
      mealPlans: RefMealPlan[]
      subMealPlans: RefSubMealPlan[]
      menuItems: RefMenuItem[]
    }

    if (!sheets || sheets.length === 0) {
      return NextResponse.json({ error: "No Excel sheets provided" }, { status: 400 })
    }

    // Build fast MenuItem lookup maps
    const tightMap = new Map<string, RefMenuItem>()
    const normMap = new Map<string, RefMenuItem>()
    for (const mi of menuItems) {
      if (!mi?.name) continue
      const t = normTight(mi.name)
      const n = norm(mi.name)
      if (!tightMap.has(t)) tightMap.set(t, mi)
      if (!normMap.has(n)) normMap.set(n, mi)
    }

    // Collect valid SubMealPlan names for this building
    const allowedSmpSet = new Set<string>()
    if (buildingStructure) {
      Object.values(buildingStructure).forEach((dayArr) => {
        if (!Array.isArray(dayArr)) return
        dayArr.forEach((s) => {
          if (selectedServiceIds.length > 0 && !selectedServiceIds.includes(s.serviceId)) return
          s.subServices?.forEach((ss) => {
            ss.mealPlans?.forEach((mp) => {
              mp.subMealPlans?.forEach((smp) => {
                const name = subMealPlans.find((x) => x.id === smp.subMealPlanId)?.name
                if (name) allowedSmpSet.add(name)
              })
            })
          })
        })
      })
    }
    const allowedSmpNames = allowedSmpSet.size > 0 ? Array.from(allowedSmpSet) : subMealPlans.map((s) => s.name)
    const selectedServices =
      selectedServiceIds.length > 0 ? services.filter((s) => selectedServiceIds.includes(s.id)) : services

    // Extract across all sheets
    const parsedItems: Array<{
      tempId: string
      date: string
      serviceId: string
      serviceName: string
      subServiceId: string
      subServiceName: string
      mealPlanId: string
      mealPlanName: string
      subMealPlanId: string
      subMealPlanName: string
      rawDishName: string
      matchedMenuItemId: string | null
      matchedMenuItemName: string
      isNewItem: boolean
      confidence: "exact" | "fuzzy" | "new"
      reasoning: string
      sourceSheet: string
    }> = []

    let aiModelsUsed: string[] = []
    let fallbackUsedCount = 0

    for (const sheet of sheets) {
      const { entries, usedAi, aiModelUsed } = await aiExtractFromSheet(sheet, {
        companyName,
        buildingName,
        monthHint,
        selectedServices,
        allowedSmpNames,
      })

      if (usedAi && aiModelUsed) aiModelsUsed.push(aiModelUsed)
      else fallbackUsedCount++

      for (const entry of entries) {
        for (const dish of entry.dishes) {
          const resolved = resolveStructureSlot({
            date: entry.date,
            rawService: entry.rawService,
            hintServiceId: sheet.hintServiceId,
            rawSubService: entry.rawSubService,
            rawMealPlan: entry.rawCategory,
            rawSubMealPlan: entry.rawSmp,
            dishName: dish,
            buildingStructure,
            services,
            subServices,
            mealPlans,
            subMealPlans,
            selectedServiceIds,
          })
          if (!resolved) continue

          const match = matchMenuItem(dish, menuItems, tightMap, normMap)
          const svcName = services.find((s) => s.id === resolved.serviceId)?.name || resolved.serviceId
          const ssName = subServices.find((s) => s.id === resolved.subServiceId)?.name || resolved.subServiceId
          const mpName = mealPlans.find((m) => m.id === resolved.mealPlanId)?.name || resolved.mealPlanId
          const smpName = subMealPlans.find((s) => s.id === resolved.subMealPlanId)?.name || resolved.subMealPlanId

          parsedItems.push({
            tempId: `${entry.date}_${resolved.serviceId}_${resolved.subMealPlanId}_${parsedItems.length}`,
            date: entry.date,
            serviceId: resolved.serviceId,
            serviceName: svcName,
            subServiceId: resolved.subServiceId,
            subServiceName: ssName,
            mealPlanId: resolved.mealPlanId,
            mealPlanName: mpName,
            subMealPlanId: resolved.subMealPlanId,
            subMealPlanName: smpName,
            rawDishName: dish,
            matchedMenuItemId: match.menuItemId,
            matchedMenuItemName: match.menuItemName,
            isNewItem: match.isNewItem,
            confidence: match.confidence,
            reasoning: resolved.reasoning,
            sourceSheet: `${sheet.fileName} › ${sheet.sheetName}`,
          })
        }
      }
    }

    const dates = Array.from(new Set(parsedItems.map((p) => p.date))).sort()

    return NextResponse.json({
      ok: true,
      companyId,
      buildingId,
      dates,
      startDate: dates[0] || "",
      endDate: dates[dates.length - 1] || "",
      items: parsedItems,
      meta: {
        totalParsed: parsedItems.length,
        matchedCount: parsedItems.filter((p) => !p.isNewItem).length,
        newItemsCount: parsedItems.filter((p) => p.isNewItem).length,
        aiModelsUsed: Array.from(new Set(aiModelsUsed)),
        usedDeterministicFallback: fallbackUsedCount > 0,
      },
    })
  } catch (err: any) {
    console.error("parse-company-menu-excel error:", err)
    return NextResponse.json(
      { error: err?.message || "Failed to parse Excel menu" },
      { status: 500 }
    )
  }
}
