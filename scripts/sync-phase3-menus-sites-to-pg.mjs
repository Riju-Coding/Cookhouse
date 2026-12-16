import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Pool } from "pg";
import admin from "firebase-admin";
import { initializeApp as initClientApp, getApps as getClientApps } from "firebase/app";
import {
  getFirestore as getClientFirestore,
  collection as fsCollection,
  getDocs as fsGetDocs,
} from "firebase/firestore";

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    let v = trimmed.slice(eqIdx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

function uuidv7() {
  const bytes = crypto.randomBytes(16);
  const now = BigInt(Date.now());
  bytes[0] = Number((now >> 40n) & 0xffn);
  bytes[1] = Number((now >> 32n) & 0xffn);
  bytes[2] = Number((now >> 24n) & 0xffn);
  bytes[3] = Number((now >> 16n) & 0xffn);
  bytes[4] = Number((now >> 8n) & 0xffn);
  bytes[5] = Number(now & 0xffn);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function toIsoOrNow(val) {
  if (!val) return new Date().toISOString();
  if (typeof val?.toDate === "function") return val.toDate().toISOString();
  if (typeof val?.seconds === "number") return new Date(val.seconds * 1000).toISOString();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

function toJsonSafe(val) {
  if (val === undefined) return null;
  if (val === null || typeof val !== "object") return val;
  if (typeof val?.toDate === "function") return val.toDate().toISOString();
  if (typeof val?.seconds === "number" && typeof val?.nanoseconds === "number") {
    return new Date(val.seconds * 1000).toISOString();
  }
  if (Array.isArray(val)) return val.map(toJsonSafe);
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v !== undefined) out[k] = toJsonSafe(v);
  }
  return out;
}

function chunkArray(items, size = 400) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function decodeFsValue(v) {
  if (!v || typeof v !== "object") return v ?? null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return Boolean(v.booleanValue);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("stringValue" in v) return String(v.stringValue);
  if ("timestampValue" in v) return String(v.timestampValue);
  if ("referenceValue" in v) return String(v.referenceValue);
  if ("arrayValue" in v) return Array.isArray(v.arrayValue?.values) ? v.arrayValue.values.map(decodeFsValue) : [];
  if ("mapValue" in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue?.fields || {})) {
      out[k] = decodeFsValue(val);
    }
    return out;
  }
  return v;
}

async function createFirestoreReader() {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  if (!projectId) throw new Error("FIREBASE_PROJECT_ID is required");

  return async (name) => {
    const out = [];
    let pageToken = "";
    for (;;) {
      const qs = new URLSearchParams({ pageSize: "300" });
      if (apiKey) qs.set("key", apiKey);
      if (pageToken) qs.set("pageToken", pageToken);
      const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${encodeURIComponent(name)}?${qs.toString()}`;
      const res = await fetch(url);
      if (!res.ok) {
        if (res.status === 404) return [];
        const body = await res.text();
        throw new Error(`Firestore REST ${name} failed (${res.status}): ${body.slice(0, 200)}`);
      }
      const json = await res.json();
      for (const doc of json.documents || []) {
        const id = String(doc.name || "").split("/").pop() || "";
        const data = {};
        for (const [k, val] of Object.entries(doc.fields || {})) {
          data[k] = decodeFsValue(val);
        }
        out.push({ id, data });
      }
      if (!json.nextPageToken) break;
      pageToken = json.nextPageToken;
    }
    return out;
  };
}

function slugify(name, suffix) {
  const base = String(name || "org")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 40) || "org";
  return `${base}-${String(suffix).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12)}`;
}

async function main() {
  loadEnvLocal();
  const dbUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_MIGRATE_URL or DATABASE_URL is required");

  const readCol = await createFirestoreReader();
  const pool = new Pool({ connectionString: dbUrl, max: 4, connectionTimeoutMillis: 20000 });
  const pg = await pool.connect();

  try {
    console.log("[phase3-sync] Syncing Phase 3 collections sequentially (low memory)...");

    const companiesDocs = await readCol("companies");
    const buildingsDocs = await readCol("buildings");
    const vendorsDocs = await readCol("vendors");

    await pg.query("BEGIN");

    // 1. Upsert vendors & companies into core_tenancy.organizations
    const orgIdByLegacyFsId = new Map();
    const existingOrgs = await pg.query(`SELECT id, org_type, display_name, legacy_fs_id FROM core_tenancy.organizations`);
    for (const r of existingOrgs.rows) {
      if (r.legacy_fs_id) orgIdByLegacyFsId.set(r.legacy_fs_id, r.id);
    }

    for (const v of vendorsDocs) {
      const payload = toJsonSafe(v.data);
      const name = String(v.data.name || v.data.vendorName || v.id).trim();
      const status = v.data.status === "inactive" ? "SUSPENDED" : "ACTIVE";
      const found = existingOrgs.rows.find(
        (r) => r.org_type === "VENDOR" && (r.legacy_fs_id === v.id || r.display_name.toLowerCase() === name.toLowerCase())
      );
      if (found) {
        await pg.query(
          `UPDATE core_tenancy.organizations
           SET legacy_fs_id = $2, display_name = $3, legal_name = $3, status = $4, legacy_profile = $5::jsonb, updated_at = now()
           WHERE id = $1`,
          [found.id, v.id, name, status, JSON.stringify(payload)]
        );
        orgIdByLegacyFsId.set(v.id, found.id);
      } else {
        const newId = uuidv7();
        await pg.query(
          `INSERT INTO core_tenancy.organizations (id, org_type, legal_name, display_name, slug, status, legacy_fs_id, legacy_profile)
           VALUES ($1, 'VENDOR', $2, $2, $3, $4, $5, $6::jsonb)
           ON CONFLICT (legacy_fs_id) DO UPDATE SET
             display_name = EXCLUDED.display_name, legal_name = EXCLUDED.legal_name, status = EXCLUDED.status,
             legacy_profile = EXCLUDED.legacy_profile, updated_at = now()`,
          [newId, name, slugify(name, v.id), status, v.id, JSON.stringify(payload)]
        );
        orgIdByLegacyFsId.set(v.id, newId);
      }
    }

    let fallbackClientOrgId = existingOrgs.rows.find((r) => r.org_type === "CLIENT")?.id || null;
    for (const c of companiesDocs) {
      const payload = toJsonSafe(c.data);
      const name = String(c.data.name || c.data.companyName || c.id).trim();
      const status = c.data.status === "inactive" ? "SUSPENDED" : "ACTIVE";
      const found = existingOrgs.rows.find(
        (r) => r.org_type === "CLIENT" && (r.legacy_fs_id === c.id || r.display_name.toLowerCase() === name.toLowerCase())
      );
      if (found) {
        await pg.query(
          `UPDATE core_tenancy.organizations
           SET legacy_fs_id = $2, display_name = $3, legal_name = $3, status = $4, legacy_profile = $5::jsonb, updated_at = now()
           WHERE id = $1`,
          [found.id, c.id, name, status, JSON.stringify(payload)]
        );
        orgIdByLegacyFsId.set(c.id, found.id);
        if (!fallbackClientOrgId) fallbackClientOrgId = found.id;
      } else {
        const newId = uuidv7();
        await pg.query(
          `INSERT INTO core_tenancy.organizations (id, org_type, legal_name, display_name, slug, status, legacy_fs_id, legacy_profile)
           VALUES ($1, 'CLIENT', $2, $2, $3, $4, $5, $6::jsonb)
           ON CONFLICT (legacy_fs_id) DO UPDATE SET
             display_name = EXCLUDED.display_name, legal_name = EXCLUDED.legal_name, status = EXCLUDED.status,
             legacy_profile = EXCLUDED.legacy_profile, updated_at = now()`,
          [newId, name, slugify(name, c.id), status, c.id, JSON.stringify(payload)]
        );
        orgIdByLegacyFsId.set(c.id, newId);
        if (!fallbackClientOrgId) fallbackClientOrgId = newId;
      }
    }

    // 2. Upsert buildings into core_tenancy.org_locations
    const existingLocs = await pg.query(`SELECT id, legacy_fs_id FROM core_tenancy.org_locations WHERE legacy_fs_id IS NOT NULL`);
    const existingLocByFs = new Map(existingLocs.rows.map((r) => [r.legacy_fs_id, r.id]));
    for (const b of buildingsDocs) {
      const payload = toJsonSafe(b.data);
      const name = String(b.data.name || b.id).trim();
      const code = b.data.code ? String(b.data.code) : null;
      const isActive = b.data.status !== "inactive";
      const tenantId = orgIdByLegacyFsId.get(String(b.data.companyId || "")) || fallbackClientOrgId;
      if (!tenantId) continue;

      const existingLocId = existingLocByFs.get(b.id);
      if (existingLocId) {
        await pg.query(
          `UPDATE core_tenancy.org_locations
           SET tenant_id = $2, name = $3, code = $4, is_active = $5, legacy_profile = $6::jsonb, updated_at = now()
           WHERE id = $1`,
          [existingLocId, tenantId, name, code, isActive, JSON.stringify(payload)]
        );
      } else {
        await pg.query(
          `INSERT INTO core_tenancy.org_locations (id, tenant_id, location_kind, name, code, legacy_fs_id, is_active, legacy_profile)
           VALUES ($1, $2, 'BUILDING', $3, $4, $5, $6, $7::jsonb)`,
          [uuidv7(), tenantId, name, code, b.id, isActive, JSON.stringify(payload)]
        );
      }
    }

    // 3. Upsert small client-site & vendor tables (read sequentially to keep heap low)
    const areasDocs = await readCol("areas");
    for (const chunk of chunkArray(areasDocs)) {
      await pg.query(
        `INSERT INTO core_tenancy.legacy_areas (
           legacy_fs_id, name, area_type, parent_area_id, company_id, building_id, cafeteria_id, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::jsonb[], $10::timestamptz[], $11::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=EXCLUDED.name, area_type=EXCLUDED.area_type, parent_area_id=EXCLUDED.parent_area_id,
           company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id, cafeteria_id=EXCLUDED.cafeteria_id,
           status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.name || x.id)),
          chunk.map((x) => String(x.data.type || "company")),
          chunk.map((x) => (x.data.parentAreaId ? String(x.data.parentAreaId) : null)),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
          chunk.map((x) => (x.data.cafeteriaId ? String(x.data.cafeteriaId) : null)),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const cafetariasDocs = await readCol("cafetarias");
    for (const chunk of chunkArray(cafetariasDocs)) {
      await pg.query(
        `INSERT INTO core_tenancy.legacy_cafetarias (
           legacy_fs_id, name, company_id, building_id, vendor_id, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[], $8::timestamptz[], $9::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=EXCLUDED.name, company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id,
           vendor_id=EXCLUDED.vendor_id, status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.name || x.id)),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
          chunk.map((x) => (x.data.vendorId ? String(x.data.vendorId) : null)),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const assignmentsDocs = await readCol("assignments");
    for (const chunk of chunkArray(assignmentsDocs)) {
      await pg.query(
        `INSERT INTO core_tenancy.legacy_assignments (
           legacy_fs_id, vendor_id, company_id, building_id, cafetaria_id, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[], $8::timestamptz[], $9::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=EXCLUDED.vendor_id, company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id,
           cafetaria_id=EXCLUDED.cafetaria_id, status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => (x.data.vendorId ? String(x.data.vendorId) : null)),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
          chunk.map((x) => (x.data.cafetariaId ? String(x.data.cafetariaId) : null)),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const holidaysDocs = await readCol("holidays");
    for (const chunk of chunkArray(holidaysDocs)) {
      await pg.query(
        `INSERT INTO core_tenancy.legacy_holidays (
           legacy_fs_id, holiday_date, name, company_id, building_id, holiday_type, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[], $8::timestamptz[], $9::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           holiday_date=EXCLUDED.holiday_date, name=EXCLUDED.name, company_id=EXCLUDED.company_id,
           building_id=EXCLUDED.building_id, holiday_type=EXCLUDED.holiday_type, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.date || "")),
          chunk.map((x) => String(x.data.name || x.id)),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
          chunk.map((x) => String(x.data.type || "company")),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const qrLinksDocs = await readCol("qr_links");
    for (const chunk of chunkArray(qrLinksDocs)) {
      await pg.query(
        `INSERT INTO core_tenancy.legacy_qr_links (
           legacy_fs_id, company_id, building_id, cafe_id, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::timestamptz[], $7::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id, cafe_id=EXCLUDED.cafe_id,
           payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
          chunk.map((x) => (x.data.cafeId ? String(x.data.cafeId) : null)),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const vendorContractsDocs = await readCol("vendorContracts");
    for (const chunk of chunkArray(vendorContractsDocs)) {
      await pg.query(
        `INSERT INTO erp_vendor.legacy_vendor_contracts (
           legacy_fs_id, vendor_id, company_id, contract_number, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[], $8::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=EXCLUDED.vendor_id, company_id=EXCLUDED.company_id, contract_number=EXCLUDED.contract_number,
           status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => (x.data.vendorId ? String(x.data.vendorId) : null)),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.contractNumber ? String(x.data.contractNumber) : null)),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const vendorLocationsDocs = await readCol("vendorLocations");
    for (const chunk of chunkArray(vendorLocationsDocs)) {
      await pg.query(
        `INSERT INTO erp_vendor.legacy_vendor_locations (
           legacy_fs_id, vendor_id, name, location_type, is_primary_hq, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::boolean[], $6::text[], $7::jsonb[], $8::timestamptz[], $9::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=EXCLUDED.vendor_id, name=EXCLUDED.name, location_type=EXCLUDED.location_type,
           is_primary_hq=EXCLUDED.is_primary_hq, status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => (x.data.vendorId ? String(x.data.vendorId) : null)),
          chunk.map((x) => String(x.data.name || x.id)),
          chunk.map((x) => String(x.data.locationType || "base_kitchen")),
          chunk.map((x) => Boolean(x.data.isPrimaryHq)),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    // 4. Upsert client_meal.legacy_menu_catalog (mealPlans, subMealPlans, categories, menuItems)
    for (const entityType of ["mealPlans", "subMealPlans", "categories", "menuItems"]) {
      const docs = await readCol(entityType);
      console.log(`[phase3-sync] ${entityType}: ${docs.length}`);
      for (const chunk of chunkArray(docs, 200)) {
        await pg.query(
          `INSERT INTO client_meal.legacy_menu_catalog (
             entity_type, legacy_fs_id, name, status, category, meal_plan_id, sort_order, payload, created_at, updated_at
           ) SELECT * FROM UNNEST(
             $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::integer[], $8::jsonb[], $9::timestamptz[], $10::timestamptz[]
           ) ON CONFLICT (entity_type, legacy_fs_id) DO UPDATE SET
             name=EXCLUDED.name, status=EXCLUDED.status, category=EXCLUDED.category,
             meal_plan_id=EXCLUDED.meal_plan_id, sort_order=EXCLUDED.sort_order, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
          [
            chunk.map(() => entityType),
            chunk.map((x) => x.id),
            chunk.map((x) => String(x.data.name || x.id)),
            chunk.map((x) => String(x.data.status || "active")),
            chunk.map((x) => (x.data.category ? String(x.data.category) : null)),
            chunk.map((x) => (x.data.mealPlanId ? String(x.data.mealPlanId) : null)),
            chunk.map((x) => (x.data.order !== undefined && Number.isFinite(Number(x.data.order)) ? Math.round(Number(x.data.order)) : null)),
            chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
            chunk.map((x) => toIsoOrNow(x.data.createdAt)),
            chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
          ]
        );
      }
    }

    // 5. Upsert structureAssignments & mealPlanStructureAssignments
    for (const aType of ["structureAssignments", "mealPlanStructureAssignments"]) {
      const docs = await readCol(aType);
      console.log(`[phase3-sync] ${aType}: ${docs.length}`);
      for (const chunk of chunkArray(docs, 100)) {
        await pg.query(
          `INSERT INTO client_meal.legacy_structure_assignments (
             assignment_type, legacy_fs_id, company_id, building_id, status, payload, created_at, updated_at
           ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[], $8::timestamptz[])
           ON CONFLICT (assignment_type, legacy_fs_id) DO UPDATE SET
             company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id, status=EXCLUDED.status,
             payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
          [
            chunk.map(() => aType),
            chunk.map((x) => x.id),
            chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
            chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
            chunk.map((x) => String(x.data.status || "active")),
            chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
            chunk.map((x) => toIsoOrNow(x.data.createdAt)),
            chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
          ]
        );
      }
    }

    // 6. Menu planning rules, combinedMenus, companyMenus, repetitionLogs, updations, approvals, dailyDispatch
    const rulesDocs = await readCol("menuPlanningRules");
    for (const chunk of chunkArray(rulesDocs, 100)) {
      await pg.query(
        `INSERT INTO client_meal.legacy_menu_planning_rules (
           legacy_fs_id, service_id, sub_service_id, company_id, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::timestamptz[], $7::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           service_id=EXCLUDED.service_id, sub_service_id=EXCLUDED.sub_service_id, company_id=EXCLUDED.company_id,
           payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.serviceId || "")),
          chunk.map((x) => String(x.data.subServiceId || "")),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const combinedMenusDocs = await readCol("combinedMenus");
    console.log(`[phase3-sync] combinedMenus: ${combinedMenusDocs.length}`);
    for (const chunk of chunkArray(combinedMenusDocs, 20)) {
      await pg.query(
        `INSERT INTO client_meal.legacy_combined_menus (
           legacy_fs_id, name, start_date, end_date, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[], $8::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=EXCLUDED.name, start_date=EXCLUDED.start_date, end_date=EXCLUDED.end_date,
           status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.name || x.id)),
          chunk.map((x) => (x.data.startDate ? String(x.data.startDate) : null)),
          chunk.map((x) => (x.data.endDate ? String(x.data.endDate) : null)),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const companyMenusDocs = await readCol("companyMenus");
    console.log(`[phase3-sync] companyMenus: ${companyMenusDocs.length}`);
    for (const chunk of chunkArray(companyMenusDocs, 50)) {
      await pg.query(
        `INSERT INTO client_meal.legacy_company_menus (
           legacy_fs_id, combined_menu_id, company_id, building_id, service_id, start_date, end_date, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::jsonb[], $10::timestamptz[], $11::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           combined_menu_id=EXCLUDED.combined_menu_id, company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id,
           service_id=EXCLUDED.service_id, start_date=EXCLUDED.start_date, end_date=EXCLUDED.end_date,
           status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => (x.data.combinedMenuId ? String(x.data.combinedMenuId) : null)),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
          chunk.map((x) => (x.data.serviceId ? String(x.data.serviceId) : null)),
          chunk.map((x) => (x.data.startDate ? String(x.data.startDate) : null)),
          chunk.map((x) => (x.data.endDate ? String(x.data.endDate) : null)),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const repetitionLogsDocs = await readCol("repetitionLogs");
    console.log(`[phase3-sync] repetitionLogs: ${repetitionLogsDocs.length}`);
    for (const chunk of chunkArray(repetitionLogsDocs, 200)) {
      await pg.query(
        `INSERT INTO client_meal.legacy_repetition_logs (
           legacy_fs_id, menu_item_id, company_id, combined_menu_id, log_date, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[], $8::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           menu_item_id=EXCLUDED.menu_item_id, company_id=EXCLUDED.company_id, combined_menu_id=EXCLUDED.combined_menu_id,
           log_date=EXCLUDED.log_date, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => (x.data.menuItemId ? String(x.data.menuItemId) : null)),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.combinedMenuId ? String(x.data.combinedMenuId) : null)),
          chunk.map((x) => (x.data.date ? String(x.data.date) : null)),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const updationsDocs = await readCol("updations");
    console.log(`[phase3-sync] updations: ${updationsDocs.length}`);
    for (const chunk of chunkArray(updationsDocs, 50)) {
      await pg.query(
        `INSERT INTO client_meal.legacy_updations (
           legacy_fs_id, menu_id, company_id, menu_type, updation_number, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::integer[], $6::jsonb[], $7::timestamptz[], $8::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           menu_id=EXCLUDED.menu_id, company_id=EXCLUDED.company_id, menu_type=EXCLUDED.menu_type,
           updation_number=EXCLUDED.updation_number, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => (x.data.menuId ? String(x.data.menuId) : null)),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.menuType ? String(x.data.menuType) : null)),
          chunk.map((x) => Math.round(Number(x.data.updationNumber) || 0)),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const approvalDocs = await readCol("approval_requests");
    for (const chunk of chunkArray(approvalDocs, 100)) {
      await pg.query(
        `INSERT INTO client_meal.legacy_approval_requests (
           legacy_fs_id, request_type, status, company_id, building_id, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[], $8::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           request_type=EXCLUDED.request_type, status=EXCLUDED.status, company_id=EXCLUDED.company_id,
           building_id=EXCLUDED.building_id, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.type || "")),
          chunk.map((x) => String(x.data.status || "pending")),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const dispatchDocs = await readCol("dailyDispatch");
    for (const chunk of chunkArray(dispatchDocs, 100)) {
      await pg.query(
        `INSERT INTO erp_supply.legacy_daily_dispatch (
           legacy_fs_id, dispatch_date, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::jsonb[], $5::timestamptz[], $6::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           dispatch_date=EXCLUDED.dispatch_date, status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.date || x.id)),
          chunk.map((x) => String(x.data.status || "draft")),
          chunk.map((x) => JSON.stringify(toJsonSafe(x.data))),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    await pg.query("COMMIT");

    const counts = await pg.query(`
      SELECT
        (SELECT count(*)::int FROM core_tenancy.organizations WHERE org_type='CLIENT') AS companies,
        (SELECT count(*)::int FROM core_tenancy.organizations WHERE org_type='VENDOR') AS vendors,
        (SELECT count(*)::int FROM core_tenancy.org_locations WHERE location_kind='BUILDING') AS buildings,
        (SELECT count(*)::int FROM core_tenancy.legacy_areas) AS areas,
        (SELECT count(*)::int FROM core_tenancy.legacy_cafetarias) AS cafetarias,
        (SELECT count(*)::int FROM core_tenancy.legacy_assignments) AS assignments,
        (SELECT count(*)::int FROM core_tenancy.legacy_holidays) AS holidays,
        (SELECT count(*)::int FROM core_tenancy.legacy_qr_links) AS qr_links,
        (SELECT count(*)::int FROM erp_vendor.legacy_vendor_contracts) AS vendor_contracts,
        (SELECT count(*)::int FROM erp_vendor.legacy_vendor_locations) AS vendor_locations,
        (SELECT count(*)::int FROM client_meal.legacy_menu_catalog WHERE entity_type='mealPlans') AS meal_plans,
        (SELECT count(*)::int FROM client_meal.legacy_menu_catalog WHERE entity_type='subMealPlans') AS sub_meal_plans,
        (SELECT count(*)::int FROM client_meal.legacy_menu_catalog WHERE entity_type='categories') AS categories,
        (SELECT count(*)::int FROM client_meal.legacy_menu_catalog WHERE entity_type='menuItems') AS menu_items,
        (SELECT count(*)::int FROM client_meal.legacy_structure_assignments WHERE assignment_type='structureAssignments') AS structure_assignments,
        (SELECT count(*)::int FROM client_meal.legacy_structure_assignments WHERE assignment_type='mealPlanStructureAssignments') AS meal_plan_structures,
        (SELECT count(*)::int FROM client_meal.legacy_menu_planning_rules) AS planning_rules,
        (SELECT count(*)::int FROM client_meal.legacy_combined_menus) AS combined_menus,
        (SELECT count(*)::int FROM client_meal.legacy_company_menus) AS company_menus,
        (SELECT count(*)::int FROM client_meal.legacy_repetition_logs) AS repetition_logs,
        (SELECT count(*)::int FROM client_meal.legacy_updations) AS updations,
        (SELECT count(*)::int FROM client_meal.legacy_approval_requests) AS approval_requests,
        (SELECT count(*)::int FROM erp_supply.legacy_daily_dispatch) AS daily_dispatch
    `);
    console.log("[phase3-sync] Cloud SQL verified counts:", counts.rows[0]);
  } catch (err) {
    await pg.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    pg.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[phase3-sync] Failed:", err);
  process.exit(1);
});
