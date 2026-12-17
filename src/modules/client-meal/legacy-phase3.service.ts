import type { SqlClient } from "@/src/core/db/types";
import type { MenuPlanningRule } from "@/lib/types";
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
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import { publishLiveEvent } from "@/src/core/realtime/event-bus";

// Same as withSystemTx, but clears the read cache for every collection the transaction wrote to, after it commits.
const withSystemTx = createTrackedSystemTx("phase3");

export const PHASE3_COLLECTIONS = new Set([
  "companies",
  "vendors",
  "buildings",
  "areas",
  "cafetarias",
  "assignments",
  "holidays",
  "qr_links",
  "vendorContracts",
  "vendorLocations",
  "mealPlans",
  "subMealPlans",
  "categories",
  "menuItems",
  "structureAssignments",
  "mealPlanStructureAssignments",
  "menuPlanningRules",
  "combinedMenus",
  "companyMenus",
  "repetitionLogs",
  "updations",
  "approval_requests",
  "dailyDispatch",
] as const);

export type Phase3Collection =
  | "companies"
  | "vendors"
  | "buildings"
  | "areas"
  | "cafetarias"
  | "assignments"
  | "holidays"
  | "qr_links"
  | "vendorContracts"
  | "vendorLocations"
  | "mealPlans"
  | "subMealPlans"
  | "categories"
  | "menuItems"
  | "structureAssignments"
  | "mealPlanStructureAssignments"
  | "menuPlanningRules"
  | "combinedMenus"
  | "companyMenus"
  | "repetitionLogs"
  | "updations"
  | "approval_requests"
  | "dailyDispatch";

const MENU_CATALOG_COLS = new Set(["mealPlans", "subMealPlans", "categories", "menuItems"]);
const STRUCT_ASSIGN_COLS = new Set(["structureAssignments", "mealPlanStructureAssignments"]);

export function assertPhase3Collection(col: string): Phase3Collection {
  if (!PHASE3_COLLECTIONS.has(col as Phase3Collection)) {
    throw new ValidationError(`Unsupported Phase 3 collection: ${col}`);
  }
  return col as Phase3Collection;
}

function assertPhase3WriteAccess(
  caller: LegacyCallerContext,
  col: Phase3Collection,
  op: "create" | "set" | "update" | "delete"
): void {
  if (
    caller.isSuperAdmin ||
    caller.isAdminManager ||
    caller.userType === "vendor_staff" ||
    caller.userType === "super_admin"
  ) {
    return;
  }
  if (caller.userType === "company_user" && col === "approval_requests" && (op === "create" || op === "set")) {
    return;
  }
  throw new ForbiddenError("Vendor or Super Admin permissions are required for this operation.");
}

function makeLegacyId(explicitId?: string): string {
  if (typeof explicitId === "string" && explicitId.trim()) return explicitId.trim();
  return uuidv7().replace(/-/g, "").slice(0, 20);
}

function stripMeta(data: Record<string, unknown>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (k === "id" || k === "createdAt" || k === "updatedAt" || v === undefined) continue;
    clean[k] = v;
  }
  return clean;
}

function iso(v: unknown): string | undefined {
  if (!v) return undefined;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function slugify(name: string, id: string): string {
  const base =
    String(name || "org")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "")
      .slice(0, 40) || "org";
  return `${base}-${id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12)}`;
}

// ─── Row Mappers ─────────────────────────────────────────────────────────────

function mapStandardRow(r: any): Record<string, any> {
  return {
    ...(r.payload || {}),
    id: r.legacy_fs_id,
    createdAt: iso(r.created_at) ?? r.payload?.createdAt,
    updatedAt: iso(r.updated_at) ?? r.payload?.updatedAt,
  };
}

function mapOrgRow(r: any): Record<string, any> {
  const p = r.legacy_profile || {};
  return {
    ...p,
    id: r.legacy_fs_id || r.id,
    name: p.name ?? r.display_name ?? r.legal_name ?? "",
    status: p.status ?? (r.status === "SUSPENDED" || r.status === "ARCHIVED" ? "inactive" : "active"),
    createdAt: iso(r.created_at) ?? p.createdAt,
    updatedAt: iso(r.updated_at) ?? p.updatedAt,
  };
}

function mapBuildingRow(r: any, companyFsByUuid: Map<string, string>): Record<string, any> {
  const p = r.legacy_profile || {};
  return {
    ...p,
    id: r.legacy_fs_id || r.id,
    name: p.name ?? r.name ?? "",
    code: p.code ?? r.code ?? "",
    companyId: p.companyId ?? companyFsByUuid.get(r.tenant_id) ?? r.tenant_id ?? "",
    status: p.status ?? (r.is_active === false ? "inactive" : "active"),
    createdAt: iso(r.created_at) ?? p.createdAt,
    updatedAt: iso(r.updated_at) ?? p.updatedAt,
  };
}

// ─── Internal Tx Helpers ─────────────────────────────────────────────────────

async function getAllInTx(client: SqlClient, col: Phase3Collection): Promise<Array<Record<string, any>>> {
  if (col === "companies" || col === "vendors") {
    const orgType = col === "vendors" ? "VENDOR" : "CLIENT";
    const res = await client.query(
      `SELECT id, display_name, legal_name, status, legacy_fs_id, legacy_profile, created_at, updated_at
       FROM core_tenancy.organizations
       WHERE org_type = $1
       ORDER BY created_at DESC`,
      [orgType]
    );
    return res.rows.map(mapOrgRow);
  }
  if (col === "buildings") {
    const [orgs, locs] = await Promise.all([
      client.query(`SELECT id, legacy_fs_id FROM core_tenancy.organizations WHERE org_type = 'CLIENT'`),
      client.query(
        `SELECT id, tenant_id, name, code, legacy_fs_id, is_active, legacy_profile, created_at, updated_at
         FROM core_tenancy.org_locations
         WHERE location_kind = 'BUILDING'
         ORDER BY created_at DESC`
      ),
    ]);
    const compMap = new Map<string, string>(orgs.rows.map((o: any) => [o.id, o.legacy_fs_id || o.id]));
    return locs.rows.map((b: any) => mapBuildingRow(b, compMap));
  }
  if (MENU_CATALOG_COLS.has(col)) {
    const res = await client.query(
      `SELECT legacy_fs_id, name, status, category, meal_plan_id, sort_order, payload, created_at, updated_at
       FROM client_meal.legacy_menu_catalog
       WHERE entity_type = $1
       ORDER BY created_at DESC`,
      [col]
    );
    return res.rows.map((r: any) => ({
      ...mapStandardRow(r),
      name: r.payload?.name ?? r.name,
      status: r.payload?.status ?? r.status,
    }));
  }
  if (STRUCT_ASSIGN_COLS.has(col)) {
    const res = await client.query(
      `SELECT legacy_fs_id, company_id, building_id, status, payload, created_at, updated_at
       FROM client_meal.legacy_structure_assignments
       WHERE assignment_type = $1
       ORDER BY created_at DESC`,
      [col]
    );
    return res.rows.map(mapStandardRow);
  }

  const tableMap: Record<string, string> = {
    areas: "core_tenancy.legacy_areas",
    cafetarias: "core_tenancy.legacy_cafetarias",
    assignments: "core_tenancy.legacy_assignments",
    holidays: "core_tenancy.legacy_holidays",
    qr_links: "core_tenancy.legacy_qr_links",
    vendorContracts: "erp_vendor.legacy_vendor_contracts",
    vendorLocations: "erp_vendor.legacy_vendor_locations",
    menuPlanningRules: "client_meal.legacy_menu_planning_rules",
    combinedMenus: "client_meal.legacy_combined_menus",
    companyMenus: "client_meal.legacy_company_menus",
    repetitionLogs: "client_meal.legacy_repetition_logs",
    updations: "client_meal.legacy_updations",
    approval_requests: "client_meal.legacy_approval_requests",
    dailyDispatch: "erp_supply.legacy_daily_dispatch",
  };
  const table = tableMap[col];
  const res = await client.query(`SELECT legacy_fs_id, payload, created_at, updated_at FROM ${table} ORDER BY created_at DESC`);
  return res.rows.map(mapStandardRow);
}

async function getOneInTx(
  client: SqlClient,
  col: Phase3Collection,
  id: string
): Promise<Record<string, any> | null> {
  if (col === "companies" || col === "vendors") {
    const orgType = col === "vendors" ? "VENDOR" : "CLIENT";
    const res = await client.query(
      `SELECT id, display_name, legal_name, status, legacy_fs_id, legacy_profile, created_at, updated_at
       FROM core_tenancy.organizations
       WHERE org_type = $1 AND (legacy_fs_id = $2 OR id::text = $2)
       LIMIT 1`,
      [orgType, id]
    );
    return res.rows[0] ? mapOrgRow(res.rows[0]) : null;
  }
  if (col === "buildings") {
    const res = await client.query(
      `SELECT l.id, l.tenant_id, l.name, l.code, l.legacy_fs_id, l.is_active, l.legacy_profile, l.created_at, l.updated_at,
              o.legacy_fs_id AS company_fs_id
       FROM core_tenancy.org_locations l
       LEFT JOIN core_tenancy.organizations o ON o.id = l.tenant_id
       WHERE l.location_kind = 'BUILDING' AND (l.legacy_fs_id = $1 OR l.id::text = $1)
       LIMIT 1`,
      [id]
    );
    if (!res.rows[0]) return null;
    const row = res.rows[0] as any;
    const m = new Map<string, string>();
    if (row.company_fs_id) m.set(String(row.tenant_id), String(row.company_fs_id));
    return mapBuildingRow(row, m);
  }
  if (MENU_CATALOG_COLS.has(col)) {
    const res = await client.query(
      `SELECT legacy_fs_id, name, status, payload, created_at, updated_at
       FROM client_meal.legacy_menu_catalog
       WHERE entity_type = $1 AND legacy_fs_id = $2
       LIMIT 1`,
      [col, id]
    );
    const firstRow = res.rows[0] as any;
    return firstRow ? { ...mapStandardRow(firstRow), name: firstRow.payload?.name ?? firstRow.name } : null;
  }
  if (STRUCT_ASSIGN_COLS.has(col)) {
    const res = await client.query(
      `SELECT legacy_fs_id, payload, created_at, updated_at
       FROM client_meal.legacy_structure_assignments
       WHERE assignment_type = $1 AND legacy_fs_id = $2
       LIMIT 1`,
      [col, id]
    );
    return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
  }

  const tableMap: Record<string, string> = {
    areas: "core_tenancy.legacy_areas",
    cafetarias: "core_tenancy.legacy_cafetarias",
    assignments: "core_tenancy.legacy_assignments",
    holidays: "core_tenancy.legacy_holidays",
    qr_links: "core_tenancy.legacy_qr_links",
    vendorContracts: "erp_vendor.legacy_vendor_contracts",
    vendorLocations: "erp_vendor.legacy_vendor_locations",
    menuPlanningRules: "client_meal.legacy_menu_planning_rules",
    combinedMenus: "client_meal.legacy_combined_menus",
    companyMenus: "client_meal.legacy_company_menus",
    repetitionLogs: "client_meal.legacy_repetition_logs",
    updations: "client_meal.legacy_updations",
    approval_requests: "client_meal.legacy_approval_requests",
    dailyDispatch: "erp_supply.legacy_daily_dispatch",
  };
  const res = await client.query(
    `SELECT legacy_fs_id, payload, created_at, updated_at FROM ${tableMap[col]} WHERE legacy_fs_id = $1 LIMIT 1`,
    [id]
  );
  return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
}

async function upsertInTx(
  client: SqlClient,
  col: Phase3Collection,
  id: string,
  rawData: Record<string, unknown>,
  merge = true
): Promise<Record<string, any>> {
  noteLegacyWrite(client, col);
  const clean = stripMeta(rawData);
  const payloadJson = JSON.stringify(clean);

  if (col === "companies" || col === "vendors") {
    const orgType = col === "vendors" ? "VENDOR" : "CLIENT";
    const existing = await client.query(
      `SELECT id FROM core_tenancy.organizations WHERE org_type = $1 AND (legacy_fs_id = $2 OR id::text = $2) LIMIT 1`,
      [orgType, id]
    );
    const name = String(clean.name || clean.companyName || clean.vendorName || id);
    const status = clean.status === "inactive" ? "SUSPENDED" : "ACTIVE";
    if (existing.rows[0]) {
      const res = await client.query(
        `UPDATE core_tenancy.organizations
         SET display_name = COALESCE($2, display_name),
             legal_name = COALESCE($2, legal_name),
             status = COALESCE($3::core_tenancy.org_status, status),
             legacy_profile = ${merge ? "legacy_profile || $4::jsonb" : "$4::jsonb"},
             updated_at = now()
         WHERE id = $1
         RETURNING id, display_name, legal_name, status, legacy_fs_id, legacy_profile, created_at, updated_at`,
        [existing.rows[0].id, clean.name ? name : null, clean.status ? status : null, payloadJson]
      );
      return mapOrgRow(res.rows[0]);
    }
    const uuid = uuidv7();
    const res = await client.query(
      `INSERT INTO core_tenancy.organizations (id, org_type, legal_name, display_name, slug, status, legacy_fs_id, legacy_profile)
       VALUES ($1, $2, $3, $3, $4, $5, $6, $7::jsonb)
       RETURNING id, display_name, legal_name, status, legacy_fs_id, legacy_profile, created_at, updated_at`,
      [uuid, orgType, name, slugify(name, id), status, id, payloadJson]
    );
    return mapOrgRow(res.rows[0]);
  }

  if (col === "buildings") {
    const existing = await client.query(
      `SELECT id, tenant_id FROM core_tenancy.org_locations WHERE location_kind = 'BUILDING' AND (legacy_fs_id = $1 OR id::text = $1) LIMIT 1`,
      [id]
    );
    let tenantUuid: string | null = null;
    if (clean.companyId) {
      const org = await client.query(
        `SELECT id FROM core_tenancy.organizations WHERE org_type = 'CLIENT' AND (legacy_fs_id = $1 OR id::text = $1) LIMIT 1`,
        [String(clean.companyId)]
      );
      tenantUuid = (org.rows[0] as any)?.id ? String((org.rows[0] as any).id) : null;
    }
    if (!tenantUuid && existing.rows[0]) {
      tenantUuid = String((existing.rows[0] as any).tenant_id);
    }
    if (!tenantUuid) {
      const anyClient = await client.query(
        `SELECT id FROM core_tenancy.organizations WHERE org_type = 'CLIENT' ORDER BY created_at ASC LIMIT 1`
      );
      tenantUuid = (anyClient.rows[0] as any)?.id ? String((anyClient.rows[0] as any).id) : null;
    }
    if (!tenantUuid) {
      throw new ValidationError("Cannot save building: no client company organization exists.");
    }

    const name = String(clean.name || id);
    const code = clean.code ? String(clean.code) : null;
    const isActive = clean.status !== "inactive";
    if (existing.rows[0]) {
      const res = await client.query(
        `UPDATE core_tenancy.org_locations
         SET tenant_id = COALESCE($2, tenant_id),
             name = COALESCE($3, name),
             code = COALESCE($4, code),
             is_active = COALESCE($5, is_active),
             legacy_profile = ${merge ? "legacy_profile || $6::jsonb" : "$6::jsonb"},
             updated_at = now()
         WHERE id = $1
         RETURNING id, tenant_id, name, code, legacy_fs_id, is_active, legacy_profile, created_at, updated_at`,
        [
          existing.rows[0].id,
          tenantUuid,
          clean.name !== undefined ? name : null,
          clean.code !== undefined ? code : null,
          clean.status !== undefined ? isActive : null,
          payloadJson,
        ]
      );
      return mapBuildingRow(res.rows[0], new Map());
    }

    const res = await client.query(
      `INSERT INTO core_tenancy.org_locations (id, tenant_id, location_kind, name, code, legacy_fs_id, is_active, legacy_profile)
       VALUES ($1, $2, 'BUILDING', $3, $4, $5, $6, $7::jsonb)
       RETURNING id, tenant_id, name, code, legacy_fs_id, is_active, legacy_profile, created_at, updated_at`,
      [uuidv7(), tenantUuid, name, code, id, isActive, payloadJson]
    );
    return mapBuildingRow(res.rows[0], new Map());
  }

  const mergeExpr = (tbl: string) => (merge ? `${tbl}.payload || EXCLUDED.payload` : "EXCLUDED.payload");

  if (MENU_CATALOG_COLS.has(col)) {
    const res = await client.query(
      `INSERT INTO client_meal.legacy_menu_catalog (
         entity_type, legacy_fs_id, name, status, category, meal_plan_id, sort_order, payload
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       ON CONFLICT (entity_type, legacy_fs_id) DO UPDATE SET
         name = COALESCE(NULLIF(EXCLUDED.name, EXCLUDED.legacy_fs_id), client_meal.legacy_menu_catalog.name),
         status = COALESCE(EXCLUDED.status, client_meal.legacy_menu_catalog.status),
         category = COALESCE(EXCLUDED.category, client_meal.legacy_menu_catalog.category),
         meal_plan_id = COALESCE(EXCLUDED.meal_plan_id, client_meal.legacy_menu_catalog.meal_plan_id),
         sort_order = COALESCE(EXCLUDED.sort_order, client_meal.legacy_menu_catalog.sort_order),
         payload = ${mergeExpr("client_meal.legacy_menu_catalog")},
         updated_at = now()
       RETURNING legacy_fs_id, payload, created_at, updated_at`,
      [
        col,
        id,
        String(clean.name || id),
        String(clean.status || "active"),
        clean.category ? String(clean.category) : null,
        clean.mealPlanId ? String(clean.mealPlanId) : null,
        clean.order !== undefined && Number.isFinite(Number(clean.order)) ? Math.round(Number(clean.order)) : null,
        payloadJson,
      ]
    );
    return mapStandardRow(res.rows[0]);
  }

  if (STRUCT_ASSIGN_COLS.has(col)) {
    const res = await client.query(
      `INSERT INTO client_meal.legacy_structure_assignments (
         assignment_type, legacy_fs_id, company_id, building_id, status, payload
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (assignment_type, legacy_fs_id) DO UPDATE SET
         company_id = COALESCE(EXCLUDED.company_id, client_meal.legacy_structure_assignments.company_id),
         building_id = COALESCE(EXCLUDED.building_id, client_meal.legacy_structure_assignments.building_id),
         status = COALESCE(EXCLUDED.status, client_meal.legacy_structure_assignments.status),
         payload = ${mergeExpr("client_meal.legacy_structure_assignments")},
         updated_at = now()
       RETURNING legacy_fs_id, payload, created_at, updated_at`,
      [
        col,
        id,
        clean.companyId ? String(clean.companyId) : null,
        clean.buildingId ? String(clean.buildingId) : null,
        String(clean.status || "active"),
        payloadJson,
      ]
    );
    return mapStandardRow(res.rows[0]);
  }

  // Remaining dedicated single-collection tables
  switch (col) {
    case "areas": {
      const res = await client.query(
        `INSERT INTO core_tenancy.legacy_areas (
           legacy_fs_id, name, area_type, parent_area_id, company_id, building_id, cafeteria_id, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=COALESCE(NULLIF(EXCLUDED.name, EXCLUDED.legacy_fs_id), core_tenancy.legacy_areas.name),
           area_type=COALESCE(EXCLUDED.area_type, core_tenancy.legacy_areas.area_type),
           parent_area_id=COALESCE(EXCLUDED.parent_area_id, core_tenancy.legacy_areas.parent_area_id),
           company_id=COALESCE(EXCLUDED.company_id, core_tenancy.legacy_areas.company_id),
           building_id=COALESCE(EXCLUDED.building_id, core_tenancy.legacy_areas.building_id),
           cafeteria_id=COALESCE(EXCLUDED.cafeteria_id, core_tenancy.legacy_areas.cafeteria_id),
           status=COALESCE(EXCLUDED.status, core_tenancy.legacy_areas.status),
           payload=${mergeExpr("core_tenancy.legacy_areas")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          String(clean.name || id),
          String(clean.type || "company"),
          clean.parentAreaId ? String(clean.parentAreaId) : null,
          clean.companyId ? String(clean.companyId) : null,
          clean.buildingId ? String(clean.buildingId) : null,
          clean.cafeteriaId ? String(clean.cafeteriaId) : null,
          String(clean.status || "active"),
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "cafetarias": {
      const res = await client.query(
        `INSERT INTO core_tenancy.legacy_cafetarias (
           legacy_fs_id, name, company_id, building_id, vendor_id, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=COALESCE(NULLIF(EXCLUDED.name, EXCLUDED.legacy_fs_id), core_tenancy.legacy_cafetarias.name),
           company_id=COALESCE(EXCLUDED.company_id, core_tenancy.legacy_cafetarias.company_id),
           building_id=COALESCE(EXCLUDED.building_id, core_tenancy.legacy_cafetarias.building_id),
           vendor_id=COALESCE(EXCLUDED.vendor_id, core_tenancy.legacy_cafetarias.vendor_id),
           status=COALESCE(EXCLUDED.status, core_tenancy.legacy_cafetarias.status),
           payload=${mergeExpr("core_tenancy.legacy_cafetarias")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          String(clean.name || id),
          clean.companyId ? String(clean.companyId) : null,
          clean.buildingId ? String(clean.buildingId) : null,
          clean.vendorId ? String(clean.vendorId) : null,
          String(clean.status || "active"),
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "assignments": {
      const res = await client.query(
        `INSERT INTO core_tenancy.legacy_assignments (
           legacy_fs_id, vendor_id, company_id, building_id, cafetaria_id, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=COALESCE(EXCLUDED.vendor_id, core_tenancy.legacy_assignments.vendor_id),
           company_id=COALESCE(EXCLUDED.company_id, core_tenancy.legacy_assignments.company_id),
           building_id=COALESCE(EXCLUDED.building_id, core_tenancy.legacy_assignments.building_id),
           cafetaria_id=COALESCE(EXCLUDED.cafetaria_id, core_tenancy.legacy_assignments.cafetaria_id),
           status=COALESCE(EXCLUDED.status, core_tenancy.legacy_assignments.status),
           payload=${mergeExpr("core_tenancy.legacy_assignments")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          clean.vendorId ? String(clean.vendorId) : null,
          clean.companyId ? String(clean.companyId) : null,
          clean.buildingId ? String(clean.buildingId) : null,
          clean.cafetariaId ? String(clean.cafetariaId) : null,
          String(clean.status || "active"),
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "holidays": {
      const res = await client.query(
        `INSERT INTO core_tenancy.legacy_holidays (
           legacy_fs_id, holiday_date, name, company_id, building_id, holiday_type, payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           holiday_date=COALESCE(NULLIF(EXCLUDED.holiday_date, ''), core_tenancy.legacy_holidays.holiday_date),
           name=COALESCE(NULLIF(EXCLUDED.name, EXCLUDED.legacy_fs_id), core_tenancy.legacy_holidays.name),
           company_id=COALESCE(EXCLUDED.company_id, core_tenancy.legacy_holidays.company_id),
           building_id=COALESCE(EXCLUDED.building_id, core_tenancy.legacy_holidays.building_id),
           holiday_type=COALESCE(EXCLUDED.holiday_type, core_tenancy.legacy_holidays.holiday_type),
           payload=${mergeExpr("core_tenancy.legacy_holidays")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          String(clean.date || ""),
          String(clean.name || id),
          clean.companyId ? String(clean.companyId) : null,
          clean.buildingId ? String(clean.buildingId) : null,
          String(clean.type || "company"),
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "qr_links": {
      const res = await client.query(
        `INSERT INTO core_tenancy.legacy_qr_links (
           legacy_fs_id, company_id, building_id, cafe_id, payload
         ) VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           company_id=COALESCE(EXCLUDED.company_id, core_tenancy.legacy_qr_links.company_id),
           building_id=COALESCE(EXCLUDED.building_id, core_tenancy.legacy_qr_links.building_id),
           cafe_id=COALESCE(EXCLUDED.cafe_id, core_tenancy.legacy_qr_links.cafe_id),
           payload=${mergeExpr("core_tenancy.legacy_qr_links")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          clean.companyId ? String(clean.companyId) : null,
          clean.buildingId ? String(clean.buildingId) : null,
          clean.cafeId ? String(clean.cafeId) : null,
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "vendorContracts": {
      const res = await client.query(
        `INSERT INTO erp_vendor.legacy_vendor_contracts (
           legacy_fs_id, vendor_id, company_id, contract_number, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=COALESCE(EXCLUDED.vendor_id, erp_vendor.legacy_vendor_contracts.vendor_id),
           company_id=COALESCE(EXCLUDED.company_id, erp_vendor.legacy_vendor_contracts.company_id),
           contract_number=COALESCE(EXCLUDED.contract_number, erp_vendor.legacy_vendor_contracts.contract_number),
           status=COALESCE(EXCLUDED.status, erp_vendor.legacy_vendor_contracts.status),
           payload=${mergeExpr("erp_vendor.legacy_vendor_contracts")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          clean.vendorId ? String(clean.vendorId) : null,
          clean.companyId ? String(clean.companyId) : null,
          clean.contractNumber ? String(clean.contractNumber) : null,
          String(clean.status || "active"),
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "vendorLocations": {
      const res = await client.query(
        `INSERT INTO erp_vendor.legacy_vendor_locations (
           legacy_fs_id, vendor_id, name, location_type, is_primary_hq, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=COALESCE(EXCLUDED.vendor_id, erp_vendor.legacy_vendor_locations.vendor_id),
           name=COALESCE(NULLIF(EXCLUDED.name, EXCLUDED.legacy_fs_id), erp_vendor.legacy_vendor_locations.name),
           location_type=COALESCE(EXCLUDED.location_type, erp_vendor.legacy_vendor_locations.location_type),
           is_primary_hq=COALESCE(EXCLUDED.is_primary_hq, erp_vendor.legacy_vendor_locations.is_primary_hq),
           status=COALESCE(EXCLUDED.status, erp_vendor.legacy_vendor_locations.status),
           payload=${mergeExpr("erp_vendor.legacy_vendor_locations")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          clean.vendorId ? String(clean.vendorId) : null,
          String(clean.name || id),
          String(clean.locationType || "base_kitchen"),
          Boolean(clean.isPrimaryHq),
          String(clean.status || "active"),
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "menuPlanningRules": {
      const res = await client.query(
        `INSERT INTO client_meal.legacy_menu_planning_rules (
           legacy_fs_id, service_id, sub_service_id, company_id, payload
         ) VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           service_id=COALESCE(NULLIF(EXCLUDED.service_id, ''), client_meal.legacy_menu_planning_rules.service_id),
           sub_service_id=COALESCE(NULLIF(EXCLUDED.sub_service_id, ''), client_meal.legacy_menu_planning_rules.sub_service_id),
           company_id=COALESCE(EXCLUDED.company_id, client_meal.legacy_menu_planning_rules.company_id),
           payload=${mergeExpr("client_meal.legacy_menu_planning_rules")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          String(clean.serviceId || ""),
          String(clean.subServiceId || ""),
          clean.companyId ? String(clean.companyId) : null,
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "combinedMenus": {
      const res = await client.query(
        `INSERT INTO client_meal.legacy_combined_menus (
           legacy_fs_id, name, start_date, end_date, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=COALESCE(NULLIF(EXCLUDED.name, EXCLUDED.legacy_fs_id), client_meal.legacy_combined_menus.name),
           start_date=COALESCE(EXCLUDED.start_date, client_meal.legacy_combined_menus.start_date),
           end_date=COALESCE(EXCLUDED.end_date, client_meal.legacy_combined_menus.end_date),
           status=COALESCE(EXCLUDED.status, client_meal.legacy_combined_menus.status),
           payload=${mergeExpr("client_meal.legacy_combined_menus")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          String(clean.name || id),
          clean.startDate ? String(clean.startDate) : null,
          clean.endDate ? String(clean.endDate) : null,
          String(clean.status || "active"),
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "companyMenus": {
      const res = await client.query(
        `INSERT INTO client_meal.legacy_company_menus (
           legacy_fs_id, combined_menu_id, company_id, building_id, service_id, start_date, end_date, status, payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           combined_menu_id=COALESCE(EXCLUDED.combined_menu_id, client_meal.legacy_company_menus.combined_menu_id),
           company_id=COALESCE(EXCLUDED.company_id, client_meal.legacy_company_menus.company_id),
           building_id=COALESCE(EXCLUDED.building_id, client_meal.legacy_company_menus.building_id),
           service_id=COALESCE(EXCLUDED.service_id, client_meal.legacy_company_menus.service_id),
           start_date=COALESCE(EXCLUDED.start_date, client_meal.legacy_company_menus.start_date),
           end_date=COALESCE(EXCLUDED.end_date, client_meal.legacy_company_menus.end_date),
           status=COALESCE(EXCLUDED.status, client_meal.legacy_company_menus.status),
           payload=${mergeExpr("client_meal.legacy_company_menus")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          clean.combinedMenuId ? String(clean.combinedMenuId) : null,
          clean.companyId ? String(clean.companyId) : null,
          clean.buildingId ? String(clean.buildingId) : null,
          clean.serviceId ? String(clean.serviceId) : null,
          clean.startDate ? String(clean.startDate) : null,
          clean.endDate ? String(clean.endDate) : null,
          String(clean.status || "active"),
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "repetitionLogs": {
      const res = await client.query(
        `INSERT INTO client_meal.legacy_repetition_logs (
           legacy_fs_id, menu_item_id, company_id, combined_menu_id, log_date, payload
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           menu_item_id=COALESCE(EXCLUDED.menu_item_id, client_meal.legacy_repetition_logs.menu_item_id),
           company_id=COALESCE(EXCLUDED.company_id, client_meal.legacy_repetition_logs.company_id),
           combined_menu_id=COALESCE(EXCLUDED.combined_menu_id, client_meal.legacy_repetition_logs.combined_menu_id),
           log_date=COALESCE(EXCLUDED.log_date, client_meal.legacy_repetition_logs.log_date),
           payload=${mergeExpr("client_meal.legacy_repetition_logs")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          clean.menuItemId ? String(clean.menuItemId) : null,
          clean.companyId ? String(clean.companyId) : null,
          clean.combinedMenuId ? String(clean.combinedMenuId) : null,
          clean.date ? String(clean.date) : null,
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "updations": {
      const res = await client.query(
        `INSERT INTO client_meal.legacy_updations (
           legacy_fs_id, menu_id, company_id, menu_type, updation_number, payload
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           menu_id=COALESCE(EXCLUDED.menu_id, client_meal.legacy_updations.menu_id),
           company_id=COALESCE(EXCLUDED.company_id, client_meal.legacy_updations.company_id),
           menu_type=COALESCE(EXCLUDED.menu_type, client_meal.legacy_updations.menu_type),
           updation_number=COALESCE(EXCLUDED.updation_number, client_meal.legacy_updations.updation_number),
           payload=${mergeExpr("client_meal.legacy_updations")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          clean.menuId ? String(clean.menuId) : null,
          clean.companyId ? String(clean.companyId) : null,
          clean.menuType ? String(clean.menuType) : null,
          Math.round(Number(clean.updationNumber) || 0),
          payloadJson,
        ]
      );
      return mapStandardRow(res.rows[0]);
    }
    case "approval_requests": {
      const res = await client.query(
        `INSERT INTO client_meal.legacy_approval_requests (
           legacy_fs_id, request_type, status, company_id, building_id, payload
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           request_type=COALESCE(NULLIF(EXCLUDED.request_type, ''), client_meal.legacy_approval_requests.request_type),
           status=COALESCE(EXCLUDED.status, client_meal.legacy_approval_requests.status),
           company_id=COALESCE(EXCLUDED.company_id, client_meal.legacy_approval_requests.company_id),
           building_id=COALESCE(EXCLUDED.building_id, client_meal.legacy_approval_requests.building_id),
           payload=${mergeExpr("client_meal.legacy_approval_requests")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [
          id,
          String(clean.type || ""),
          String(clean.status || "pending"),
          clean.companyId ? String(clean.companyId) : null,
          clean.buildingId ? String(clean.buildingId) : null,
          payloadJson,
        ]
      );
      const mapped = mapStandardRow(res.rows[0]);
      publishLiveEvent({
        topic: "approval",
        action: merge ? "updated" : "created",
        entityId: id,
        companyId: clean.companyId ? String(clean.companyId) : undefined,
      }).catch(() => {});
      return mapped;
    }
    case "dailyDispatch": {
      const res = await client.query(
        `INSERT INTO erp_supply.legacy_daily_dispatch (
           legacy_fs_id, dispatch_date, status, payload
         ) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           dispatch_date=COALESCE(NULLIF(EXCLUDED.dispatch_date, ''), erp_supply.legacy_daily_dispatch.dispatch_date),
           status=COALESCE(EXCLUDED.status, erp_supply.legacy_daily_dispatch.status),
           payload=${mergeExpr("erp_supply.legacy_daily_dispatch")}, updated_at=now()
         RETURNING legacy_fs_id, payload, created_at, updated_at`,
        [id, String(clean.date || id), String(clean.status || "draft"), payloadJson]
      );
      return mapStandardRow(res.rows[0]);
    }
    default:
      throw new ValidationError(`Unsupported Phase 3 collection: ${col}`);
  }
}

async function deleteInTx(client: SqlClient, col: Phase3Collection, id: string): Promise<void> {
  noteLegacyWrite(client, col);
  if (col === "companies" || col === "vendors") {
    const orgType = col === "vendors" ? "VENDOR" : "CLIENT";
    await client.query(
      `DELETE FROM core_tenancy.organizations WHERE org_type = $1 AND (legacy_fs_id = $2 OR id::text = $2)`,
      [orgType, id]
    );
    return;
  }
  if (col === "buildings") {
    await client.query(
      `DELETE FROM core_tenancy.org_locations WHERE location_kind = 'BUILDING' AND (legacy_fs_id = $1 OR id::text = $1)`,
      [id]
    );
    return;
  }
  if (MENU_CATALOG_COLS.has(col)) {
    await client.query(
      `DELETE FROM client_meal.legacy_menu_catalog WHERE entity_type = $1 AND legacy_fs_id = $2`,
      [col, id]
    );
    return;
  }
  if (STRUCT_ASSIGN_COLS.has(col)) {
    await client.query(
      `DELETE FROM client_meal.legacy_structure_assignments WHERE assignment_type = $1 AND legacy_fs_id = $2`,
      [col, id]
    );
    return;
  }
  const tableMap: Record<string, string> = {
    areas: "core_tenancy.legacy_areas",
    cafetarias: "core_tenancy.legacy_cafetarias",
    assignments: "core_tenancy.legacy_assignments",
    holidays: "core_tenancy.legacy_holidays",
    qr_links: "core_tenancy.legacy_qr_links",
    vendorContracts: "erp_vendor.legacy_vendor_contracts",
    vendorLocations: "erp_vendor.legacy_vendor_locations",
    menuPlanningRules: "client_meal.legacy_menu_planning_rules",
    combinedMenus: "client_meal.legacy_combined_menus",
    companyMenus: "client_meal.legacy_company_menus",
    repetitionLogs: "client_meal.legacy_repetition_logs",
    updations: "client_meal.legacy_updations",
    approval_requests: "client_meal.legacy_approval_requests",
    dailyDispatch: "erp_supply.legacy_daily_dispatch",
  };
  await client.query(`DELETE FROM ${tableMap[col]} WHERE legacy_fs_id = $1`, [id]);
}

// ─── Public Service API ──────────────────────────────────────────────────────

export async function listPhase3Docs(colRaw: string): Promise<Array<Record<string, any>>> {
  return (await listPhase3DocsWithCacheMeta(colRaw)).items;
}

/** Same rows as listPhase3Docs, read through the Redis/memory cache, plus where they came from. */
export async function listPhase3DocsWithCacheMeta(colRaw: string): Promise<LegacyListResult<Record<string, any>>> {
  const col = assertPhase3Collection(colRaw);
  await ensureCoreDbReady();
  return readLegacyListCached("phase3", col, legacyListScopeKey({}), () => withSystemTx((client) => getAllInTx(client, col)));
}

export async function getPhase3Doc(colRaw: string, id: string): Promise<Record<string, any> | null> {
  const col = assertPhase3Collection(colRaw);
  await ensureCoreDbReady();
  return withSystemTx((client) => getOneInTx(client, col, id));
}

export async function createPhase3Doc(
  caller: LegacyCallerContext,
  colRaw: string,
  data: Record<string, unknown>,
  explicitId?: string
): Promise<Record<string, any>> {
  const col = assertPhase3Collection(colRaw);
  assertPhase3WriteAccess(caller, col, "create");
  await ensureCoreDbReady();
  const id = makeLegacyId(explicitId || (typeof data.id === "string" ? data.id : undefined));
  return withSystemTx((client) => upsertInTx(client, col, id, data, true));
}

export async function setPhase3Doc(
  caller: LegacyCallerContext,
  colRaw: string,
  id: string,
  data: Record<string, unknown>,
  merge = false
): Promise<Record<string, any>> {
  const col = assertPhase3Collection(colRaw);
  assertPhase3WriteAccess(caller, col, "set");
  await ensureCoreDbReady();
  return withSystemTx((client) => upsertInTx(client, col, id, data, merge));
}

export async function updatePhase3Doc(
  caller: LegacyCallerContext,
  colRaw: string,
  id: string,
  data: Record<string, unknown>
): Promise<Record<string, any>> {
  const col = assertPhase3Collection(colRaw);
  assertPhase3WriteAccess(caller, col, "update");
  await ensureCoreDbReady();
  return withSystemTx(async (client) => {
    const existing = await getOneInTx(client, col, id);
    if (!existing) throw new NotFoundError(`${col}/${id} not found`);
    return upsertInTx(client, col, id, data, true);
  });
}

export async function deletePhase3Doc(
  caller: LegacyCallerContext,
  colRaw: string,
  id: string
): Promise<void> {
  const col = assertPhase3Collection(colRaw);
  assertPhase3WriteAccess(caller, col, "delete");
  await ensureCoreDbReady();
  await withSystemTx((client) => deleteInTx(client, col, id));
}

export interface Phase3BatchOp {
  op: "set" | "update" | "delete";
  collection: string;
  id: string;
  data?: Record<string, unknown>;
  merge?: boolean;
}

export async function commitPhase3Batch(
  caller: LegacyCallerContext,
  ops: Phase3BatchOp[]
): Promise<{ count: number; ids: string[] }> {
  if (!ops.length) return { count: 0, ids: [] };
  await ensureCoreDbReady();
  return withSystemTx(async (client) => {
    const ids: string[] = [];
    for (const item of ops) {
      const col = assertPhase3Collection(item.collection);
      assertPhase3WriteAccess(caller, col, item.op);
      const id = makeLegacyId(item.id);
      if (item.op === "delete") {
        await deleteInTx(client, col, id);
      } else if (item.op === "update") {
        const existing = await getOneInTx(client, col, id);
        if (!existing) throw new NotFoundError(`${col}/${id} not found`);
        await upsertInTx(client, col, id, item.data || {}, true);
      } else {
        await upsertInTx(client, col, id, item.data || {}, Boolean(item.merge));
      }
      ids.push(id);
    }
    return { count: ops.length, ids };
  });
}

export async function getMergedMenuPlanningRuleSql(
  serviceId: string,
  subServiceId: string,
  companyId?: string | null
): Promise<MenuPlanningRule | null> {
  const baseRule = (await getPhase3Doc("menuPlanningRules", `rule_${serviceId}_${subServiceId}_base`)) as MenuPlanningRule | null;
  if (!companyId) return baseRule;
  const companyRule = (await getPhase3Doc("menuPlanningRules", `rule_${serviceId}_${subServiceId}_${companyId}`)) as MenuPlanningRule | null;
  if (!companyRule) return baseRule;
  if (!baseRule) return companyRule;

  const mergedDayRules: Record<string, any> = { ...(baseRule.dayRules || {}) };
  for (const [dayKey, cDay] of Object.entries<any>(companyRule.dayRules || {})) {
    if (!mergedDayRules[dayKey]) {
      mergedDayRules[dayKey] = cDay;
    } else {
      const bDay = mergedDayRules[dayKey];
      mergedDayRules[dayKey] = {
        globalDayRule: cDay.globalDayRule !== undefined ? cDay.globalDayRule : bDay.globalDayRule,
        cellRules: { ...(bDay.cellRules || {}), ...(cDay.cellRules || {}) },
      };
    }
  }
  return {
    serviceId,
    subServiceId,
    companyId,
    grandRules: companyRule.grandRules ?? baseRule.grandRules,
    dayRules: mergedDayRules,
  };
}
