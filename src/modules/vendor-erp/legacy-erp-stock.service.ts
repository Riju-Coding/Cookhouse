import {
  createTrackedSystemTx,
  legacyListScopeKey,
  noteLegacyWrite,
  readLegacyListCached,
  type LegacyListResult,
} from "@/src/core/cache/legacy-collection-cache";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { ForbiddenError, NotFoundError, ValidationError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { assertCallerCan, type LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { newEntryIds, toIsoDate, toNum, type StockEntryKind } from "./stock-entry-sql";
import { runStockWrite, type StockWriteOptions, type StockWriteResult } from "./stock-change-audit.service";

export type { StockWriteOptions, StockWriteResult } from "./stock-change-audit.service";

// Same as withSystemTx, but clears the read cache for catalog/ingredient/recipe lists the transaction wrote to, after it commits.
const withSystemTx = createTrackedSystemTx("phase2");

export const LEGACY_CATALOG_TYPES = new Set([
  "templates",
  "brands",
  "subBrands",
  "types",
  "defaults",
  "gps",
  "subgps",
  "typeDefaults",
  "taxTemplates",
  "suppliers",
  "services",
  "subServices",
] as const);

export type LegacyCatalogEntityType =
  | "templates"
  | "brands"
  | "subBrands"
  | "types"
  | "defaults"
  | "gps"
  | "subgps"
  | "typeDefaults"
  | "taxTemplates"
  | "suppliers"
  | "services"
  | "subServices";

function assertCatalogType(entityType: string): LegacyCatalogEntityType {
  if (!LEGACY_CATALOG_TYPES.has(entityType as LegacyCatalogEntityType)) {
    throw new ValidationError(`Unsupported legacy catalog entity type: ${entityType}`);
  }
  return entityType as LegacyCatalogEntityType;
}

function assertErpWriteAccess(caller: LegacyCallerContext): void {
  if (
    caller.isSuperAdmin ||
    caller.isAdminManager ||
    caller.userType === "vendor_staff" ||
    caller.userType === "super_admin"
  ) {
    return;
  }
  throw new ForbiddenError("Vendor or Super Admin permissions are required to modify ERP / Stock data.");
}

function mapDateStr(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val ?? "").slice(0, 10);
}

// ─── 1. Legacy Catalog Entities (12 lookup collections) ──────────────────────

export async function listLegacyCatalog(entityType: string): Promise<Array<Record<string, any>>> {
  return (await listLegacyCatalogWithCacheMeta(entityType)).items;
}

/** Same rows as listLegacyCatalog, read through the Redis/memory cache, plus where they came from. */
export async function listLegacyCatalogWithCacheMeta(entityType: string): Promise<LegacyListResult<Record<string, any>>> {
  const validType = assertCatalogType(entityType);
  await ensureCoreDbReady();
  return readLegacyListCached("phase2", validType, legacyListScopeKey({}), () => withSystemTx(async (client) => {
    const res = await client.query(
      `SELECT legacy_fs_id, name, status, sort_order, payload, created_at, updated_at
       FROM erp_catalog.legacy_catalog_entities
       WHERE entity_type = $1
       ORDER BY created_at DESC`,
      [validType]
    );
    return res.rows.map((r: any) => ({
      ...(r.payload || {}),
      id: r.legacy_fs_id,
      name: (r.payload && r.payload.name) ?? r.name,
      status: (r.payload && r.payload.status) ?? r.status,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
    }));
  }));
}

export async function createLegacyCatalogItem(
  caller: LegacyCallerContext,
  entityType: string,
  data: Record<string, unknown>
): Promise<Record<string, any>> {
  assertErpWriteAccess(caller);
  const validType = assertCatalogType(entityType);
  await ensureCoreDbReady();
  const id = typeof data.id === "string" && data.id.trim() ? data.id.trim() : uuidv7().replace(/-/g, "").slice(0, 20);
  const cleanPayload = { ...data };
  delete cleanPayload.id;
  delete cleanPayload.createdAt;
  delete cleanPayload.updatedAt;

  return withSystemTx(async (client) => {
    noteLegacyWrite(client, validType);
    const res = await client.query(
      `INSERT INTO erp_catalog.legacy_catalog_entities (
         entity_type, legacy_fs_id, name, status, sort_order, payload
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (entity_type, legacy_fs_id) DO UPDATE SET
         name = EXCLUDED.name,
         status = EXCLUDED.status,
         sort_order = EXCLUDED.sort_order,
         payload = erp_catalog.legacy_catalog_entities.payload || EXCLUDED.payload,
         updated_at = now()
       RETURNING legacy_fs_id, payload, created_at, updated_at`,
      [
        validType,
        id,
        String(data.name || id),
        String(data.status || "active"),
        data.order !== undefined && Number.isFinite(Number(data.order)) ? Math.round(Number(data.order)) : null,
        JSON.stringify(cleanPayload),
      ]
    );
    const row = res.rows[0];
    return {
      ...(row.payload || {}),
      id: row.legacy_fs_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export async function updateLegacyCatalogItem(
  caller: LegacyCallerContext,
  entityType: string,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  assertErpWriteAccess(caller);
  const validType = assertCatalogType(entityType);
  await ensureCoreDbReady();
  const cleanPatch = { ...data };
  delete cleanPatch.id;
  delete cleanPatch.createdAt;
  delete cleanPatch.updatedAt;

  await withSystemTx(async (client) => {
    noteLegacyWrite(client, validType);
    const res = await client.query(
      `UPDATE erp_catalog.legacy_catalog_entities
       SET name = COALESCE($3, name),
           status = COALESCE($4, status),
           sort_order = COALESCE($5, sort_order),
           payload = payload || $6::jsonb,
           updated_at = now()
       WHERE entity_type = $1 AND legacy_fs_id = $2`,
      [
        validType,
        id,
        data.name !== undefined ? String(data.name) : null,
        data.status !== undefined ? String(data.status) : null,
        data.order !== undefined && Number.isFinite(Number(data.order)) ? Math.round(Number(data.order)) : null,
        JSON.stringify(cleanPatch),
      ]
    );
    if (res.rowCount === 0) throw new NotFoundError(`Catalog item ${entityType}/${id} not found`);
  });
}

export async function deleteLegacyCatalogItem(
  caller: LegacyCallerContext,
  entityType: string,
  id: string
): Promise<void> {
  assertErpWriteAccess(caller);
  const validType = assertCatalogType(entityType);
  await ensureCoreDbReady();
  await withSystemTx(async (client) => {
    noteLegacyWrite(client, validType);
    await client.query(
      `DELETE FROM erp_catalog.legacy_catalog_entities WHERE entity_type = $1 AND legacy_fs_id = $2`,
      [validType, id]
    );
  });
}

// ─── 2. Legacy Master Ingredients ────────────────────────────────────────────

function mapIngredientRow(r: any): Record<string, any> {
  return {
    ...(r.payload || {}),
    id: r.legacy_fs_id,
    name: (r.payload && r.payload.name) ?? r.name,
    templateId: (r.payload && r.payload.templateId) ?? r.template_id,
    brandId: (r.payload && r.payload.brandId) ?? r.brand_id,
    u1: (r.payload && r.payload.u1) ?? r.u1,
    u1Price: (r.payload && r.payload.u1Price) ?? (r.u1_price !== null && r.u1_price !== undefined ? Number(r.u1_price) : undefined),
    maintainStock: (r.payload && r.payload.maintainStock) ?? r.maintain_stock,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
  };
}

export async function listLegacyIngredients(): Promise<Array<Record<string, any>>> {
  return (await listLegacyIngredientsWithCacheMeta()).items;
}

/** Same rows as listLegacyIngredients, read through the Redis/memory cache, plus where they came from. */
export async function listLegacyIngredientsWithCacheMeta(): Promise<LegacyListResult<Record<string, any>>> {
  await ensureCoreDbReady();
  return readLegacyListCached("phase2", "ingredients", legacyListScopeKey({}), () => withSystemTx(async (client) => {
    const res = await client.query(
      `SELECT legacy_fs_id, name, template_id, brand_id, u1, u1_price, maintain_stock, payload, created_at, updated_at
       FROM erp_catalog.legacy_ingredients
       ORDER BY created_at DESC`
    );
    return res.rows.map(mapIngredientRow);
  }));
}

export async function createLegacyIngredient(
  caller: LegacyCallerContext,
  data: Record<string, unknown>
): Promise<Record<string, any>> {
  assertErpWriteAccess(caller);
  await ensureCoreDbReady();
  const id = typeof data.id === "string" && data.id.trim() ? data.id.trim() : uuidv7().replace(/-/g, "").slice(0, 20);
  const cleanPayload = { ...data };
  delete cleanPayload.id;
  delete cleanPayload.createdAt;
  delete cleanPayload.updatedAt;

  return withSystemTx(async (client) => {
    noteLegacyWrite(client, "ingredients");
    const res = await client.query(
      `INSERT INTO erp_catalog.legacy_ingredients (
         legacy_fs_id, name, template_id, brand_id, u1, u1_price, maintain_stock, payload
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       ON CONFLICT (legacy_fs_id) DO UPDATE SET
         name = EXCLUDED.name,
         template_id = EXCLUDED.template_id,
         brand_id = EXCLUDED.brand_id,
         u1 = EXCLUDED.u1,
         u1_price = EXCLUDED.u1_price,
         maintain_stock = EXCLUDED.maintain_stock,
         payload = erp_catalog.legacy_ingredients.payload || EXCLUDED.payload,
         updated_at = now()
       RETURNING *`,
      [
        id,
        String(data.name || ""),
        String(data.templateId || ""),
        String(data.brandId || ""),
        String(data.u1 || ""),
        data.u1Price !== undefined && data.u1Price !== null ? toNum(data.u1Price, 0) : null,
        data.maintainStock !== false,
        JSON.stringify(cleanPayload),
      ]
    );
    return mapIngredientRow(res.rows[0]);
  });
}

export async function updateLegacyIngredient(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  assertErpWriteAccess(caller);
  await ensureCoreDbReady();
  const cleanPatch = { ...data };
  delete cleanPatch.id;
  delete cleanPatch.createdAt;
  delete cleanPatch.updatedAt;

  await withSystemTx(async (client) => {
    noteLegacyWrite(client, "ingredients");
    const res = await client.query(
      `UPDATE erp_catalog.legacy_ingredients
       SET name = COALESCE($2, name),
           template_id = COALESCE($3, template_id),
           brand_id = COALESCE($4, brand_id),
           u1 = COALESCE($5, u1),
           u1_price = COALESCE($6, u1_price),
           maintain_stock = COALESCE($7, maintain_stock),
           payload = payload || $8::jsonb,
           updated_at = now()
       WHERE legacy_fs_id = $1`,
      [
        id,
        data.name !== undefined ? String(data.name) : null,
        data.templateId !== undefined ? String(data.templateId) : null,
        data.brandId !== undefined ? String(data.brandId) : null,
        data.u1 !== undefined ? String(data.u1) : null,
        data.u1Price !== undefined && data.u1Price !== null ? toNum(data.u1Price, 0) : null,
        data.maintainStock !== undefined ? Boolean(data.maintainStock) : null,
        JSON.stringify(cleanPatch),
      ]
    );
    if (res.rowCount === 0) throw new NotFoundError(`Ingredient ${id} not found`);
  });
}

export async function deleteLegacyIngredient(caller: LegacyCallerContext, id: string): Promise<void> {
  assertErpWriteAccess(caller);
  await ensureCoreDbReady();
  await withSystemTx(async (client) => {
    noteLegacyWrite(client, "ingredients");
    await client.query(`DELETE FROM erp_catalog.legacy_ingredients WHERE legacy_fs_id = $1`, [id]);
  });
}

// ─── 3. Store Rate List 3-Way Mappings (`nov_2026_rate_mappings`) ─────────────

export async function getLegacyRateMappings(): Promise<Record<string, any>> {
  await ensureCoreDbReady();
  return withSystemTx(async (client) => {
    const res = await client.query(`SELECT sheet_key, payload FROM erp_catalog.legacy_rate_mappings`);
    const out: Record<string, any> = {};
    for (const r of res.rows as any[]) {
      out[r.sheet_key] = r.payload;
    }
    return out;
  });
}

export async function saveLegacyRateMappings(
  caller: LegacyCallerContext,
  params: { singleKey?: string; mapping?: Record<string, unknown>; mappings?: Record<string, any> }
): Promise<number> {
  assertErpWriteAccess(caller);
  await ensureCoreDbReady();

  const entries: Array<[string, Record<string, unknown>]> =
    params.singleKey && params.mapping
      ? [[params.singleKey, params.mapping]]
      : params.mappings
      ? Object.entries(params.mappings).filter(([, v]) => v && typeof v === "object")
      : [];

  if (entries.length === 0) return 0;

  return withSystemTx(async (client) => {
    await client.query(
      `INSERT INTO erp_catalog.legacy_rate_mappings (
         sheet_key, sheet_item_name, master_id, master_name, status, payload, updated_at
       )
       SELECT * FROM UNNEST(
         $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[]
       )
       ON CONFLICT (sheet_key) DO UPDATE SET
         sheet_item_name = EXCLUDED.sheet_item_name,
         master_id = EXCLUDED.master_id,
         master_name = EXCLUDED.master_name,
         status = EXCLUDED.status,
         payload = EXCLUDED.payload,
         updated_at = now()`,
      [
        entries.map(([k]) => k),
        entries.map(([, v]) => String(v.sheetItemName || "")),
        entries.map(([, v]) => (v.masterId ? String(v.masterId) : null)),
        entries.map(([, v]) => (v.masterName ? String(v.masterName) : null)),
        entries.map(([, v]) => String(v.status || (v.masterId ? "MATCHED" : "UNMATCHED"))),
        entries.map(([, v]) => JSON.stringify(v)),
        entries.map(() => new Date().toISOString()),
      ]
    );
    return entries.length;
  });
}

// ─── 4. Legacy Recipes (`recipeMaster` / `recipes`) ──────────────────────────

function mapRecipeRow(r: any): Record<string, any> {
  return {
    ...(r.payload || {}),
    id: r.legacy_fs_id,
    sourceCollection: r.source_collection,
    name: (r.payload && r.payload.name) ?? r.name,
    menuItemId: (r.payload && r.payload.menuItemId) ?? r.menu_item_id,
    oldSqlId: (r.payload && r.payload.oldSqlId) ?? r.old_sql_id,
    ingredients: Array.isArray(r.ingredients) ? r.ingredients : r.payload?.ingredients || [],
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
  };
}

export async function listLegacyRecipes(
  sourceCollection: "recipeMaster" | "recipes" | "all" = "recipeMaster"
): Promise<Array<Record<string, any>>> {
  return (await listLegacyRecipesWithCacheMeta(sourceCollection)).items;
}

/** Same rows as listLegacyRecipes, read through the Redis/memory cache, plus where they came from. */
export async function listLegacyRecipesWithCacheMeta(
  sourceCollection: "recipeMaster" | "recipes" | "all" = "recipeMaster"
): Promise<LegacyListResult<Record<string, any>>> {
  await ensureCoreDbReady();
  return readLegacyListCached("phase2", "recipes", legacyListScopeKey({ source: sourceCollection }), () => withSystemTx(async (client) => {
    const res =
      sourceCollection === "all"
        ? await client.query(`SELECT * FROM erp_catalog.legacy_recipes ORDER BY lower(name) ASC`)
        : await client.query(
            `SELECT * FROM erp_catalog.legacy_recipes WHERE source_collection = $1 ORDER BY lower(name) ASC`,
            [sourceCollection]
          );
    return res.rows.map(mapRecipeRow);
  }));
}

export async function updateLegacyRecipe(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, unknown>,
  sourceCollection: "recipeMaster" | "recipes" = "recipeMaster"
): Promise<void> {
  assertErpWriteAccess(caller);
  await ensureCoreDbReady();
  const cleanPatch = { ...data };
  delete cleanPatch.id;
  delete cleanPatch.sourceCollection;
  delete cleanPatch.createdAt;
  delete cleanPatch.updatedAt;

  await withSystemTx(async (client) => {
    noteLegacyWrite(client, "recipes");
    const res = await client.query(
      `UPDATE erp_catalog.legacy_recipes
       SET name = COALESCE($3, name),
           menu_item_id = COALESCE($4, menu_item_id),
           old_sql_id = COALESCE($5, old_sql_id),
           ingredients = COALESCE($6::jsonb, ingredients),
           payload = payload || $7::jsonb,
           updated_at = now()
       WHERE source_collection = $1 AND legacy_fs_id = $2`,
      [
        sourceCollection,
        id,
        data.name !== undefined ? String(data.name) : null,
        data.menuItemId !== undefined ? String(data.menuItemId || "") : null,
        data.oldSqlId !== undefined ? String(data.oldSqlId || "") : null,
        Array.isArray(data.ingredients) ? JSON.stringify(data.ingredients) : null,
        JSON.stringify(cleanPatch),
      ]
    );
    if (res.rowCount === 0) throw new NotFoundError(`Recipe ${sourceCollection}/${id} not found`);
  });
}

export async function updateLegacyRecipesBatch(
  caller: LegacyCallerContext,
  updates: Array<{ id: string; sourceCollection?: "recipeMaster" | "recipes"; data: Record<string, unknown> }>
): Promise<number> {
  assertErpWriteAccess(caller);
  await ensureCoreDbReady();
  if (!updates.length) return 0;

  return withSystemTx(async (client) => {
    noteLegacyWrite(client, "recipes");
    let count = 0;
    for (const u of updates) {
      const src = u.sourceCollection || "recipeMaster";
      const cleanPatch = { ...u.data };
      delete cleanPatch.id;
      delete cleanPatch.sourceCollection;
      delete cleanPatch.createdAt;
      delete cleanPatch.updatedAt;

      const res = await client.query(
        `UPDATE erp_catalog.legacy_recipes
         SET name = COALESCE($3, name),
             menu_item_id = COALESCE($4, menu_item_id),
             old_sql_id = COALESCE($5, old_sql_id),
             ingredients = COALESCE($6::jsonb, ingredients),
             payload = payload || $7::jsonb,
             updated_at = now()
         WHERE source_collection = $1 AND legacy_fs_id = $2`,
        [
          src,
          u.id,
          u.data.name !== undefined ? String(u.data.name) : null,
          u.data.menuItemId !== undefined ? String(u.data.menuItemId || "") : null,
          u.data.oldSqlId !== undefined ? String(u.data.oldSqlId || "") : null,
          Array.isArray(u.data.ingredients) ? JSON.stringify(u.data.ingredients) : null,
          JSON.stringify(cleanPatch),
        ]
      );
      count += res.rowCount ?? 0;
    }
    return count;
  });
}

// ─── 5. Legacy Stock Departments & Ledgers ────────────────────────────────────

export async function listLegacyStockDepartments(): Promise<Array<Record<string, any>>> {
  await ensureCoreDbReady();
  return withSystemTx(async (client) => {
    const res = await client.query(
      `SELECT * FROM erp_supply.legacy_stock_departments ORDER BY sort_order ASC, name ASC`
    );
    return res.rows.map((r) => ({
      ...(r.payload || {}),
      id: r.legacy_fs_id,
      name: r.name,
      code: r.code,
      type: r.type,
      isActive: r.is_active,
      sortOrder: r.sort_order,
    }));
  });
}

export async function createLegacyStockDepartment(
  caller: LegacyCallerContext,
  data: Record<string, unknown>
): Promise<Record<string, any>> {
  assertCallerCan(caller, "stock.department:manage");
  await ensureCoreDbReady();
  const id = typeof data.id === "string" && data.id.trim() ? data.id.trim() : uuidv7().replace(/-/g, "").slice(0, 20);
  const cleanPayload = { ...data };
  delete cleanPayload.id;
  return withSystemTx(async (client) => {
    await client.query(
      `INSERT INTO erp_supply.legacy_stock_departments (
         legacy_fs_id, name, code, type, is_active, sort_order, payload
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (legacy_fs_id) DO UPDATE SET
         name = EXCLUDED.name,
         code = EXCLUDED.code,
         type = EXCLUDED.type,
         is_active = EXCLUDED.is_active,
         sort_order = EXCLUDED.sort_order,
         payload = erp_supply.legacy_stock_departments.payload || EXCLUDED.payload,
         updated_at = now()`,
      [
        id,
        String(data.name || id),
        data.code ? String(data.code) : null,
        String(data.type || "kitchen_section"),
        data.isActive !== false,
        Math.round(toNum(data.sortOrder, 100)),
        JSON.stringify(cleanPayload),
      ]
    );
    return { ...cleanPayload, id };
  });
}

export async function updateLegacyStockDepartment(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  assertCallerCan(caller, "stock.department:manage");
  await ensureCoreDbReady();
  const cleanPatch = { ...data };
  delete cleanPatch.id;
  await withSystemTx(async (client) => {
    const res = await client.query(
      `UPDATE erp_supply.legacy_stock_departments
       SET name = COALESCE($2, name),
           code = COALESCE($3, code),
           type = COALESCE($4, type),
           is_active = COALESCE($5, is_active),
           sort_order = COALESCE($6, sort_order),
           payload = payload || $7::jsonb,
           updated_at = now()
       WHERE legacy_fs_id = $1`,
      [
        id,
        data.name !== undefined ? String(data.name) : null,
        data.code !== undefined ? String(data.code) : null,
        data.type !== undefined ? String(data.type) : null,
        data.isActive !== undefined ? Boolean(data.isActive) : null,
        data.sortOrder !== undefined ? Math.round(toNum(data.sortOrder, 100)) : null,
        JSON.stringify(cleanPatch),
      ]
    );
    if (res.rowCount === 0) throw new NotFoundError(`Department ${id} not found`);
  });
}

export async function deleteLegacyStockDepartment(caller: LegacyCallerContext, id: string): Promise<void> {
  assertCallerCan(caller, "stock.department:manage");
  await ensureCoreDbReady();
  await withSystemTx(async (client) => {
    await client.query(`DELETE FROM erp_supply.legacy_stock_departments WHERE legacy_fs_id = $1`, [id]);
  });
}

// ─── Stock entries: opening snapshots, purchases, consumptions, issues ──────
// Every write goes through runStockWrite (stock-change-audit.service): the back-date approval
// rule, the reason check and the change log apply to all of them.

/** Adds a batch of entries (an id that already exists is overwritten). */
async function addStockEntries(
  caller: LegacyCallerContext,
  kind: StockEntryKind,
  entries: Array<Record<string, any>>,
  options: StockWriteOptions
): Promise<StockWriteResult> {
  if (!entries.length) return { applied: true, count: 0, ids: [], flaggedForReview: 0 };
  const ids = newEntryIds(kind, entries);
  return runStockWrite(caller, [{ op: "add", kind, entries, ids }], options);
}

export async function upsertLegacyOpeningSnapshots(
  caller: LegacyCallerContext,
  entries: Array<Record<string, any>>,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.opening:edit");
  return addStockEntries(caller, "opening", entries, options);
}

export async function updateLegacyOpeningSnapshot(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, any>,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.opening:edit");
  return runStockWrite(caller, [{ op: "update", kind: "opening", id, data }], options);
}

export async function deleteLegacyOpeningSnapshot(
  caller: LegacyCallerContext,
  id: string,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.opening:edit");
  return runStockWrite(caller, [{ op: "delete", kind: "opening", id }], options);
}

export async function addLegacyPurchasesBatch(
  caller: LegacyCallerContext,
  entries: Array<Record<string, any>>,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.purchase:create");
  return addStockEntries(caller, "purchase", entries, options);
}

export async function updateLegacyPurchase(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, any>,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.purchase:edit");
  return runStockWrite(caller, [{ op: "update", kind: "purchase", id, data }], options);
}

export async function deleteLegacyPurchase(
  caller: LegacyCallerContext,
  id: string,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.purchase:delete");
  return runStockWrite(caller, [{ op: "delete", kind: "purchase", id }], options);
}

export async function addLegacyConsumptionsBatch(
  caller: LegacyCallerContext,
  entries: Array<Record<string, any>>,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.issue:create");
  return addStockEntries(caller, "consumption", entries, options);
}

export async function updateLegacyConsumption(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, any>,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.issue:edit");
  return runStockWrite(caller, [{ op: "update", kind: "consumption", id, data }], options);
}

export async function deleteLegacyConsumption(
  caller: LegacyCallerContext,
  id: string,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.issue:delete");
  return runStockWrite(caller, [{ op: "delete", kind: "consumption", id }], options);
}

export async function addLegacyIssuesBatch(
  caller: LegacyCallerContext,
  entries: Array<Record<string, any>>,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.issue:create");
  return addStockEntries(caller, "issue", entries, options);
}

export async function updateLegacyIssue(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, any>,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.issue:edit");
  return runStockWrite(caller, [{ op: "update", kind: "issue", id, data }], options);
}

export async function deleteLegacyIssue(
  caller: LegacyCallerContext,
  id: string,
  options: StockWriteOptions = {}
): Promise<StockWriteResult> {
  assertCallerCan(caller, "stock.issue:delete");
  return runStockWrite(caller, [{ op: "delete", kind: "issue", id }], options);
}

// ─── Full Workspace Dataset Loader (PostgreSQL Native) ─────────────────────

export async function getLegacyStockWorkspaceDataset() {
  await ensureCoreDbReady();
  return withSystemTx(async (client) => {
    const [
      ingRes,
      tplRes,
      supRes,
      svcRes,
      subSvcRes,
      compRes,
      bldgRes,
      rateRes,
      recipeRes,
      deptRes,
      snapRes,
      purchRes,
      consRes,
      issueRes,
    ] = await Promise.all([
      client.query(`SELECT * FROM erp_catalog.legacy_ingredients ORDER BY lower(name) ASC`),
      client.query(`SELECT * FROM erp_catalog.legacy_catalog_entities WHERE entity_type = 'templates'`),
      client.query(`SELECT * FROM erp_catalog.legacy_catalog_entities WHERE entity_type = 'suppliers'`),
      client.query(`SELECT * FROM erp_catalog.legacy_catalog_entities WHERE entity_type = 'services'`),
      client.query(`SELECT * FROM erp_catalog.legacy_catalog_entities WHERE entity_type = 'subServices'`),
      client.query(
        `SELECT id, legacy_fs_id, display_name, legal_name, legacy_profile FROM core_tenancy.organizations WHERE org_type = 'CLIENT'`
      ),
      client.query(
        `SELECT id, tenant_id, legacy_fs_id, name, code, legacy_profile FROM core_tenancy.org_locations`
      ),
      client.query(`SELECT sheet_key, payload FROM erp_catalog.legacy_rate_mappings`),
      client.query(`SELECT * FROM erp_catalog.legacy_recipes`),
      client.query(`SELECT * FROM erp_supply.legacy_stock_departments ORDER BY sort_order ASC, name ASC`),
      client.query(`SELECT * FROM erp_supply.legacy_stock_opening_snapshots`),
      client.query(`SELECT * FROM erp_supply.legacy_stock_purchases`),
      client.query(`SELECT * FROM erp_supply.legacy_stock_consumptions`),
      client.query(`SELECT * FROM erp_supply.legacy_stock_issues`),
    ]);

    const ingredients = ingRes.rows.map(mapIngredientRow);
    const mapCat = (r: any) => ({ ...(r.payload || {}), id: r.legacy_fs_id, name: r.payload?.name ?? r.name });
    const templates = tplRes.rows.map(mapCat);
    const suppliers = supRes.rows.map(mapCat);

    const storeAliasesByMaster: Record<string, string[]> = {};
    for (const r of rateRes.rows) {
      const m = r.payload as any;
      if (m && m.status === "MATCHED" && m.masterId && m.sheetItemName) {
        if (!storeAliasesByMaster[m.masterId]) storeAliasesByMaster[m.masterId] = [];
        storeAliasesByMaster[m.masterId].push(String(m.sheetItemName));
      }
    }

    const sqlAliasesByMaster: Record<string, string[]> = {};
    const recipeMap = new Map<string, any>();
    for (const row of recipeRes.rows) {
      const mapped = mapRecipeRow(row);
      const compact = {
        id: mapped.id,
        menuItemId: mapped.menuItemId,
        name: mapped.name || mapped.recipeName || "",
        recipeName: mapped.recipeName,
        ingredients: Array.isArray(mapped.ingredients) ? mapped.ingredients : [],
      };
      recipeMap.set(mapped.id, compact);
      for (const rIng of compact.ingredients) {
        if (rIng?.ingredientId && rIng?.oldItemName) {
          if (!sqlAliasesByMaster[rIng.ingredientId]) sqlAliasesByMaster[rIng.ingredientId] = [];
          sqlAliasesByMaster[rIng.ingredientId].push(String(rIng.oldItemName));
        }
      }
    }

    const services = svcRes.rows
      .map((r: any) => ({
        id: r.legacy_fs_id,
        name: String(r.payload?.name || r.name || r.legacy_fs_id),
        order: Number(r.payload?.order ?? r.sort_order ?? 99) || 99,
      }))
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

    const subServices = subSvcRes.rows
      .map((r: any) => ({
        id: r.legacy_fs_id,
        name: String(r.payload?.name || r.name || r.legacy_fs_id),
        serviceId: String(r.payload?.serviceId || ""),
        serviceName: r.payload?.serviceName ? String(r.payload.serviceName) : undefined,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const companiesById = new Map<string, string>();
    const companies = compRes.rows
      .map((c: any) => {
        const cid = String(c.legacy_fs_id || c.id);
        const cname = String(c.legacy_profile?.name || c.display_name || c.legal_name || cid);
        companiesById.set(c.id, cname);
        return {
          id: cid,
          name: cname,
          code: c.legacy_profile?.code ? String(c.legacy_profile.code) : undefined,
          regionPreset: c.legacy_profile?.regionPreset ? String(c.legacy_profile.regionPreset) : undefined,
          timeZone: c.legacy_profile?.timeZone ? String(c.legacy_profile.timeZone) : undefined,
          currency: c.legacy_profile?.currency ? String(c.legacy_profile.currency) : undefined,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    const buildings = bldgRes.rows
      .map((b: any) => ({
        id: String(b.legacy_fs_id || b.id),
        name: String(b.legacy_profile?.name || b.name || b.id),
        code: b.code ? String(b.code) : undefined,
        companyId: String(b.legacy_profile?.companyId || b.tenant_id || ""),
        companyName: b.legacy_profile?.companyName
          ? String(b.legacy_profile.companyName)
          : companiesById.get(b.tenant_id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const departments = deptRes.rows.map((r: any) => ({
      ...(r.payload || {}),
      id: r.legacy_fs_id,
      name: r.name,
      code: r.code,
      type: r.type,
      isActive: r.is_active,
      sortOrder: r.sort_order,
    }));

    const snapshots = snapRes.rows.map((r: any) => ({
      ...(r.payload || {}),
      id: r.legacy_fs_id,
      effectiveDate: mapDateStr(r.effective_date),
      ingredientId: r.ingredient_id,
      ingredientName: r.ingredient_name,
      openingQty: Number(r.opening_qty) || 0,
      unit: r.unit,
      rate: Number(r.rate) || 0,
      openingAmount: Number(r.opening_amount) || 0,
    }));

    const purchases = purchRes.rows.map((r: any) => ({
      ...(r.payload || {}),
      id: r.legacy_fs_id,
      date: mapDateStr(r.tx_date),
      ingredientId: r.ingredient_id,
      ingredientName: r.ingredient_name,
      qty: Number(r.qty) || 0,
      unit: r.unit,
      rate: Number(r.rate) || 0,
      amount: Number(r.amount) || 0,
      supplierId: r.supplier_id ?? r.payload?.supplierId,
      supplierName: r.supplier_name ?? r.payload?.supplierName,
      invoiceNo: r.invoice_no ?? r.payload?.invoiceNo,
    }));

    const consumptions = consRes.rows.map((r: any) => ({
      ...(r.payload || {}),
      id: r.legacy_fs_id,
      date: mapDateStr(r.tx_date),
      ingredientId: r.ingredient_id,
      ingredientName: r.ingredient_name,
      qty: Number(r.qty) || 0,
      unit: r.unit,
      rate: Number(r.rate) || 0,
      amount: Number(r.amount) || 0,
      source: r.source ?? r.payload?.source,
    }));

    const issues = issueRes.rows.map((r: any) => ({
      ...(r.payload || {}),
      id: r.legacy_fs_id,
      date: mapDateStr(r.tx_date),
      ingredientId: r.ingredient_id,
      ingredientName: r.ingredient_name,
      qty: Number(r.qty) || 0,
      unit: r.unit,
      rate: Number(r.rate) || 0,
      amount: Number(r.amount) || 0,
      targetType: r.target_type ?? r.payload?.targetType,
      issueCategory: r.issue_category ?? r.payload?.issueCategory,
      departmentId: r.department_id ?? r.payload?.departmentId,
      departmentName: r.department_name ?? r.payload?.departmentName,
      serviceId: r.service_id ?? r.payload?.serviceId,
      serviceName: r.service_name ?? r.payload?.serviceName,
      companyId: r.company_id ?? r.payload?.companyId,
      companyName: r.company_name ?? r.payload?.companyName,
      issuedTo: r.issued_to ?? r.payload?.issuedTo,
      slipNo: r.slip_no ?? r.payload?.slipNo,
    }));

    return {
      ingredients,
      templates,
      suppliers,
      recipes: Array.from(recipeMap.values()),
      services,
      subServices,
      companies,
      buildings,
      departments,
      storeAliasesByMaster,
      sqlAliasesByMaster,
      snapshots,
      purchases,
      consumptions,
      issues,
    };
  });
}
