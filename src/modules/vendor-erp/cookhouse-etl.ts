import type { TenantContext } from "@/src/core/db/types";
import { createCanonicalIngredient, upsertThreeWayMapping } from "@/src/modules/vendor-erp/catalog.service";

export interface CookhouseFirestoreIngredient {
  id: string;
  name: string;
  category?: string;
  hsnCode?: string;
  baseUnit?: string;
  unit?: string;
  storageCondition?: string;
  allergens?: string[];
}

export interface CookhouseSheetMapping {
  sheetItemId: string;
  sheetItemName: string;
  sheetRate: number;
  masterIngredientId: string;
  masterIngredientName: string;
}

export interface CookhouseSqlLink {
  sqlKey: string;
  sqlName: string;
  masterIngredientId: string;
}

/**
 * Pure non-destructive Strangler-Fig ETL transformer migrating Cookhouse Firestore
 * master ingredients, 01-Nov Store Rate Sheet (`novRatesData`) links, and Old SQL names
 * into INhouseFM PostgreSQL canonical + 3-Way mapping tables.
 */
export function normalizeCookhouseUom(rawUnit?: string): {
  baseUom: "g" | "ml" | "pcs";
  purchaseUom: string;
  uomFactor: number;
} {
  const u = (rawUnit ?? "kg").trim().toLowerCase();
  if (u === "kg" || u === "kgs") return { baseUom: "g", purchaseUom: "kg", uomFactor: 1000 };
  if (u === "g" || u === "gm" || u === "gms") return { baseUom: "g", purchaseUom: "g", uomFactor: 1 };
  if (u === "l" || u === "ltr" || u === "litre") return { baseUom: "ml", purchaseUom: "ltr", uomFactor: 1000 };
  if (u === "ml") return { baseUom: "ml", purchaseUom: "ml", uomFactor: 1 };
  return { baseUom: "pcs", purchaseUom: u || "pcs", uomFactor: 1 };
}

export async function importCookhouseThreeWaySnapshot(
  ctx: TenantContext,
  payload: {
    ingredients: CookhouseFirestoreIngredient[];
    rateMappings: CookhouseSheetMapping[];
    sqlLinks: CookhouseSqlLink[];
  }
): Promise<{ importedIngredients: number; linkedRates: number; linkedSql: number }> {
  const legacyIdToPgId = new Map<string, string>();
  let importedIngredients = 0;

  for (const ing of payload.ingredients) {
    const uom = normalizeCookhouseUom(ing.unit ?? ing.baseUnit);
    const storageRaw = (ing.storageCondition ?? "AMBIENT").toUpperCase();
    const storageCondition =
      storageRaw === "CHILLER" || storageRaw === "DEEP_FREEZE" ? storageRaw : "AMBIENT";

    const created = await createCanonicalIngredient(ctx, {
      canonicalName: ing.name.trim(),
      category: ing.category?.trim() || "General",
      hsnCode: ing.hsnCode?.slice(0, 10),
      baseUom: uom.baseUom,
      purchaseUom: uom.purchaseUom,
      uomFactor: uom.uomFactor,
      storageCondition,
      allergens: ing.allergens ?? [],
      legacyFsId: ing.id,
    });
    legacyIdToPgId.set(ing.id, created.id);
    importedIngredients++;
  }

  let linkedRates = 0;
  for (const rm of payload.rateMappings) {
    const pgId = legacyIdToPgId.get(rm.masterIngredientId);
    if (!pgId) continue;
    await upsertThreeWayMapping(ctx, {
      ingredientId: pgId,
      sourceSystem: "STORE_RATE_LIST",
      externalCode: rm.sheetItemId,
      externalName: rm.sheetItemName,
      unitRate: rm.sheetRate,
      confidence: "MIGRATED_FIRESTORE",
    });
    linkedRates++;
  }

  let linkedSql = 0;
  for (const sl of payload.sqlLinks) {
    const pgId = legacyIdToPgId.get(sl.masterIngredientId);
    if (!pgId) continue;
    await upsertThreeWayMapping(ctx, {
      ingredientId: pgId,
      sourceSystem: "LEGACY_SQL",
      externalCode: sl.sqlKey,
      externalName: sl.sqlName,
      confidence: "MIGRATED_SQL",
    });
    linkedSql++;
  }

  return { importedIngredients, linkedRates, linkedSql };
}
