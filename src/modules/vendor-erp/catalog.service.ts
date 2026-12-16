import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ConflictError, NotFoundError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";

/**
 * VND-04 / VND-05 / VND-06 / VND-07:
 * Ingredient Master, 3-Way Data Reconciliation (Legacy SQL / Store Rate / Immutable Master),
 * Versioned Recipes + BOM, Nutrition/Allergens & Multi-Rate Costing Engine.
 */

export function resolvePackUomFactor(
  baseUom: "g" | "ml" | "pcs",
  explicitFactor?: number,
  packNetQty?: number,
  packNetUnit?: "Kg" | "Gm" | "Ltr" | "Ml" | "Pcs"
): number {
  if (explicitFactor && explicitFactor > 0) return explicitFactor;
  if (packNetQty && packNetQty > 0) {
    const u = (packNetUnit || (baseUom === "ml" ? "Ml" : baseUom === "pcs" ? "Pcs" : "Gm")).toLowerCase();
    if (baseUom === "g") {
      if (u === "kg") return packNetQty * 1000;
      return packNetQty;
    }
    if (baseUom === "ml") {
      if (u === "ltr") return packNetQty * 1000;
      return packNetQty;
    }
    return packNetQty;
  }
  return baseUom === "pcs" ? 1 : 1000;
}

export const CreateIngredientSchema = z.object({
  canonicalName: z.string().min(2).max(160),
  category: z.string().min(2).max(80),
  hsnCode: z.string().max(10).optional(),
  gstRatePct: z.number().min(0).max(28).default(0),
  baseUom: z.enum(["g", "ml", "pcs"]),
  purchaseUom: z.string().min(1).max(16),
  uomFactor: z.number().positive().optional(),
  packNetQty: z.number().positive().optional(),
  packNetUnit: z.enum(["Kg", "Gm", "Ltr", "Ml", "Pcs"]).optional(),
  storageCondition: z.enum(["AMBIENT", "CHILLER", "DEEP_FREEZE"]),
  shelfLifeDays: z.number().int().positive().optional(),
  allergens: z.array(z.string()).default([]),
  legacyFsId: z.string().optional(),
});

export async function createCanonicalIngredient(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateIngredientSchema>
) {
  authorize(ctx, "erp.ingredient:manage", { tenantId: ctx.tenantId });
  const input = CreateIngredientSchema.parse(rawInput);
  const resolvedFactor = resolvePackUomFactor(input.baseUom, input.uomFactor, input.packNetQty, input.packNetUnit);

  return withTenantTx(ctx, async (tx) => {
    const dup = await tx.query(
      "SELECT id FROM erp_catalog.ingredients WHERE tenant_id = $1 AND lower(canonical_name) = lower($2)",
      [ctx.tenantId, input.canonicalName]
    );
    if (dup.rowCount > 0) {
      throw new ConflictError(`Ingredient '${input.canonicalName}' already exists.`);
    }

    const id = uuidv7();
    await tx.query(
      `INSERT INTO erp_catalog.ingredients (
         id, tenant_id, canonical_name, category, hsn_code, gst_rate_pct,
         base_uom, purchase_uom, uom_factor, pack_net_qty, pack_net_unit,
         storage_condition, shelf_life_days, allergens, legacy_fs_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::text[], $15)`,
      [
        id,
        ctx.tenantId,
        input.canonicalName,
        input.category,
        input.hsnCode ?? null,
        input.gstRatePct,
        input.baseUom,
        input.purchaseUom,
        resolvedFactor,
        input.packNetQty ?? null,
        input.packNetUnit ?? null,
        input.storageCondition,
        input.shelfLifeDays ?? null,
        input.allergens,
        input.legacyFsId ?? null,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "erp.ingredient_created",
      resourceType: "ingredient",
      resourceId: id,
      diff: { canonicalName: input.canonicalName, uomFactor: resolvedFactor, packNetQty: input.packNetQty ?? null },
    });

    return { id, ...input, uomFactor: resolvedFactor };
  });
}

export const UpsertExternalMappingSchema = z.object({
  ingredientId: z.string().uuid(),
  sourceSystem: z.enum(["LEGACY_SQL", "STORE_RATE_LIST", "SUPPLIER_SKU"]),
  externalCode: z.string().min(1).max(80),
  externalName: z.string().min(1).max(200),
  externalUom: z.string().max(24).optional(),
  unitRate: z.number().nonnegative().optional(),
  rateValidFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  confidence: z.string().default("MANUAL"),
});

/**
 * Maps Legacy SQL Item OR 01-Nov Store Rate List Item onto an Immutable Master Ingredient
 * without ever mutating `ingredients.canonical_name`.
 */
export async function upsertThreeWayMapping(
  ctx: TenantContext,
  rawInput: z.input<typeof UpsertExternalMappingSchema>
) {
  authorize(ctx, "erp.ingredient:manage", { tenantId: ctx.tenantId });
  const input = UpsertExternalMappingSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const ingCheck = await tx.query(
      "SELECT id, canonical_name FROM erp_catalog.ingredients WHERE id = $1 AND tenant_id = $2",
      [input.ingredientId, ctx.tenantId]
    );
    if (ingCheck.rowCount === 0) throw new NotFoundError("Master ingredient not found.");

    const id = uuidv7();
    await tx.query(
      `INSERT INTO erp_catalog.ingredient_external_mappings (
         id, tenant_id, ingredient_id, source_system, external_code, external_name,
         external_uom, unit_rate, rate_valid_from, confidence, mapped_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11)
       ON CONFLICT (tenant_id, source_system, external_code) DO UPDATE SET
         ingredient_id = EXCLUDED.ingredient_id,
         external_name = EXCLUDED.external_name,
         external_uom = EXCLUDED.external_uom,
         unit_rate = EXCLUDED.unit_rate,
         rate_valid_from = EXCLUDED.rate_valid_from,
         confidence = EXCLUDED.confidence,
         mapped_by = EXCLUDED.mapped_by,
         mapped_at = now()`,
      [
        id,
        ctx.tenantId,
        input.ingredientId,
        input.sourceSystem,
        input.externalCode,
        input.externalName,
        input.externalUom ?? null,
        input.unitRate ?? null,
        input.rateValidFrom ?? null,
        input.confidence,
        ctx.userId,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "erp.three_way_mapping_saved",
      resourceType: "ingredient",
      resourceId: input.ingredientId,
      diff: { sourceSystem: input.sourceSystem, externalCode: input.externalCode, externalName: input.externalName },
    });

    return { ...input, masterName: ingCheck.rows[0].canonical_name };
  });
}

export async function getThreeWayReconciliationView(
  ctx: TenantContext,
  displayMode: "MASTER" | "LEGACY_SQL" | "STORE_RATE_LIST" = "MASTER"
) {
  authorize(ctx, "erp.ingredient:manage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{
      id: string;
      canonical_name: string;
      category: string;
      base_uom: string;
      purchase_uom: string;
      uom_factor: string;
      storage_condition: string;
      legacy_sql_name: string | null;
      legacy_sql_code: string | null;
      store_rate_name: string | null;
      store_rate_code: string | null;
      store_unit_rate: string | null;
    }>(
      `SELECT
         i.id,
         i.canonical_name,
         i.category,
         i.base_uom,
         i.purchase_uom,
         i.uom_factor::text,
         i.storage_condition,
         sqlm.external_name AS legacy_sql_name,
         sqlm.external_code AS legacy_sql_code,
         rtm.external_name AS store_rate_name,
         rtm.external_code AS store_rate_code,
         rtm.unit_rate::text AS store_unit_rate
       FROM erp_catalog.ingredients i
       LEFT JOIN erp_catalog.ingredient_external_mappings sqlm
         ON sqlm.ingredient_id = i.id AND sqlm.source_system = 'LEGACY_SQL'
       LEFT JOIN erp_catalog.ingredient_external_mappings rtm
         ON rtm.ingredient_id = i.id AND rtm.source_system = 'STORE_RATE_LIST'
       ORDER BY i.canonical_name`
    );

    return res.rows.map((r) => ({
      ...r,
      toggledDisplayName:
        displayMode === "LEGACY_SQL"
          ? r.legacy_sql_name ?? r.canonical_name
          : displayMode === "STORE_RATE_LIST"
          ? r.store_rate_name ?? r.canonical_name
          : r.canonical_name,
    }));
  });
}

export const CreateRecipeVersionSchema = z.object({
  recipeCode: z.string().min(2).max(40),
  name: z.string().min(2).max(160),
  legacySqlName: z.string().max(160).optional(),
  dietaryTag: z.enum(["VEG", "NON_VEG", "EGG", "VEGAN", "JAIN"]),
  standardPortions: z.number().positive(),
  portionWeightG: z.number().positive().optional(),
  yieldPct: z.number().positive().max(100).default(100),
  sopMarkdown: z.string().optional(),
  bomLines: z
    .array(
      z.object({
        ingredientId: z.string().uuid(),
        qtyBaseUom: z.number().positive(),
        prepLossPct: z.number().min(0).max(99).default(0),
      })
    )
    .min(1),
});

export async function createRecipeWithBom(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateRecipeVersionSchema>
) {
  authorize(ctx, "erp.recipe:manage", { tenantId: ctx.tenantId });
  const input = CreateRecipeVersionSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const existingRecipe = await tx.query<{ id: string }>(
      "SELECT id FROM erp_catalog.recipes WHERE tenant_id = $1 AND recipe_code = $2",
      [ctx.tenantId, input.recipeCode]
    );
    const recipeId = existingRecipe.rows[0]?.id ?? uuidv7();

    if (existingRecipe.rowCount === 0) {
      await tx.query(
        `INSERT INTO erp_catalog.recipes (id, tenant_id, recipe_code, name, legacy_sql_name, dietary_tag)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [recipeId, ctx.tenantId, input.recipeCode, input.name, input.legacySqlName ?? null, input.dietaryTag]
      );
    }

    const maxVer = await tx.query<{ max_v: number | null }>(
      "SELECT MAX(version_no) AS max_v FROM erp_catalog.recipe_versions WHERE recipe_id = $1",
      [recipeId]
    );
    const nextVersionNo = (maxVer.rows[0]?.max_v ?? 0) + 1;
    const versionId = uuidv7();

    await tx.query(
      `INSERT INTO erp_catalog.recipe_versions (
         id, tenant_id, recipe_id, version_no, standard_portions, portion_weight_g, yield_pct, sop_markdown, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'APPROVED')`,
      [
        versionId,
        ctx.tenantId,
        recipeId,
        nextVersionNo,
        input.standardPortions,
        input.portionWeightG ?? null,
        input.yieldPct,
        input.sopMarkdown ?? null,
      ]
    );

    for (const line of input.bomLines) {
      await tx.query(
        `INSERT INTO erp_catalog.recipe_bom_lines (
           id, tenant_id, recipe_version_id, ingredient_id, qty_base_uom, prep_loss_pct
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [uuidv7(), ctx.tenantId, versionId, line.ingredientId, line.qtyBaseUom, line.prepLossPct]
      );
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "erp.recipe_version_created",
      resourceType: "recipe_version",
      resourceId: versionId,
      diff: { recipeCode: input.recipeCode, versionNo: nextVersionNo, lineCount: input.bomLines.length },
    });

    return { recipeId, recipeVersionId: versionId, versionNo: nextVersionNo };
  });
}

/**
 * Computes deterministic Recipe Food Costing (per batch & per portion) and aggregated Allergens
 * using mapped `STORE_RATE_LIST` purchase rates converted safely via `uom_factor` and `prep_loss_pct`.
 */
export async function computeRecipeCostingAndAllergens(ctx: TenantContext, recipeVersionId: string) {
  authorize(ctx, "erp.costing:read", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const ver = await tx.query<{
      id: string;
      recipe_name: string;
      recipe_code: string;
      version_no: number;
      standard_portions: string;
    }>(
      `SELECT rv.id, r.name AS recipe_name, r.recipe_code, rv.version_no, rv.standard_portions::text
       FROM erp_catalog.recipe_versions rv
       JOIN erp_catalog.recipes r ON r.id = rv.recipe_id
       WHERE rv.id = $1`,
      [recipeVersionId]
    );
    if (ver.rowCount === 0) throw new NotFoundError("Recipe version not found.");

    const lines = await tx.query<{
      ingredient_id: string;
      canonical_name: string;
      base_uom: string;
      purchase_uom: string;
      uom_factor: string;
      qty_base_uom: string;
      prep_loss_pct: string;
      allergens: string[];
      store_rate_per_purchase_uom: string | null;
    }>(
      `SELECT
         i.id AS ingredient_id,
         i.canonical_name,
         i.base_uom,
         i.purchase_uom,
         i.uom_factor::text,
         b.qty_base_uom::text,
         b.prep_loss_pct::text,
         i.allergens,
         rtm.unit_rate::text AS store_rate_per_purchase_uom
       FROM erp_catalog.recipe_bom_lines b
       JOIN erp_catalog.ingredients i ON i.id = b.ingredient_id
       LEFT JOIN erp_catalog.ingredient_external_mappings rtm
         ON rtm.ingredient_id = i.id AND rtm.source_system = 'STORE_RATE_LIST'
       WHERE b.recipe_version_id = $1`,
      [recipeVersionId]
    );

    const allergenSet = new Set<string>();
    let totalBatchCostInr = 0;

    const breakdown = lines.rows.map((l) => {
      for (const a of l.allergens ?? []) allergenSet.add(a);
      const uomFactor = Number(l.uom_factor);
      const netQty = Number(l.qty_base_uom);
      const lossPct = Number(l.prep_loss_pct);
      const grossQtyBase = netQty / (1 - lossPct / 100);
      const purchaseRate = l.store_rate_per_purchase_uom ? Number(l.store_rate_per_purchase_uom) : 0;
      const costPerBaseUnit = purchaseRate / uomFactor;
      const lineCostInr = Number((grossQtyBase * costPerBaseUnit).toFixed(4));
      totalBatchCostInr += lineCostInr;
      return {
        ingredientId: l.ingredient_id,
        canonicalName: l.canonical_name,
        netQtyBase: netQty,
        grossQtyBase: Number(grossQtyBase.toFixed(4)),
        purchaseRate,
        lineCostInr,
      };
    });

    const portions = Number(ver.rows[0].standard_portions);
    return {
      recipeVersionId,
      recipeCode: ver.rows[0].recipe_code,
      recipeName: ver.rows[0].recipe_name,
      versionNo: ver.rows[0].version_no,
      standardPortions: portions,
      totalBatchCostInr: Number(totalBatchCostInr.toFixed(2)),
      costPerPortionInr: Number((totalBatchCostInr / portions).toFixed(2)),
      allergens: [...allergenSet].sort(),
      breakdown,
    };
  });
}
