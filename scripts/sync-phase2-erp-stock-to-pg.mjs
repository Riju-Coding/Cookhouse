import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import admin from "firebase-admin";
import { initializeApp as initClientApp, getApps as getClientApps } from "firebase/app";
import {
  getFirestore as getClientFirestore,
  collection as fsCollection,
  doc as fsDoc,
  getDoc as fsGetDoc,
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

function toIsoOrNull(val) {
  if (!val) return null;
  if (typeof val?.toDate === "function") return val.toDate().toISOString();
  if (typeof val?.seconds === "number") return new Date(val.seconds * 1000).toISOString();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function toIsoDate(val, fallback = "2026-12-01") {
  if (typeof val === "string") {
    const m = val.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
  }
  const iso = toIsoOrNull(val);
  return iso ? iso.slice(0, 10) : fallback;
}

function toNum(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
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

function chunkArray(items, size = 300) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function createFirestoreReaders() {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (projectId && clientEmail && privateKey && privateKey.length > 200) {
    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId,
          clientEmail,
          privateKey: privateKey.replace(/\\n/g, "\n"),
        }),
      });
    }
    const adminDb = admin.firestore();
    return {
      readCollection: async (name) => {
        const snap = await adminDb.collection(name).get();
        return snap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
      },
      readDoc: async (col, id) => {
        const snap = await adminDb.collection(col).doc(id).get();
        return snap.exists ? snap.data() || {} : null;
      },
    };
  }

  const clientCfg = {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    databaseURL: process.env.NEXT_PUBLIC_FIREBASE_DATABASE_URL,
    projectId,
    storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  };
  const app = getClientApps().length ? getClientApps()[0] : initClientApp(clientCfg);
  const clientDb = getClientFirestore(app);
  return {
    readCollection: async (name) => {
      const snap = await fsGetDocs(fsCollection(clientDb, name));
      return snap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
    },
    readDoc: async (col, id) => {
      const snap = await fsGetDoc(fsDoc(clientDb, col, id));
      return snap.exists() ? snap.data() || {} : null;
    },
  };
}

const CATALOG_TYPES = [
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
];

async function main() {
  loadEnvLocal();
  const dbUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("Missing DATABASE_URL / DATABASE_MIGRATE_URL");

  const { readCollection, readDoc } = await createFirestoreReaders();

  console.log("[phase2-sync] Reading Firestore collections (READ-ONLY)...");
  const [
    catalogResults,
    ingDocs,
    rateMappingsDoc,
    recipeMasterDocs,
    recipesDocs,
    deptDocs,
    snapDocs,
    purchDocs,
    consDocs,
    issueDocs,
  ] = await Promise.all([
    Promise.all(CATALOG_TYPES.map(async (t) => ({ type: t, docs: await readCollection(t) }))),
    readCollection("ingredients"),
    readDoc("settings", "nov_2026_rate_mappings"),
    readCollection("recipeMaster"),
    readCollection("recipes"),
    readCollection("stock_issue_departments"),
    readCollection("stock_opening_snapshots"),
    readCollection("stock_purchases"),
    readCollection("stock_consumptions"),
    readCollection("stock_issues"),
  ]);

  const rawRateSource =
    rateMappingsDoc && rateMappingsDoc.mappings && typeof rateMappingsDoc.mappings === "object"
      ? rateMappingsDoc.mappings
      : rateMappingsDoc || {};
  const rateEntries = Object.entries(rawRateSource).filter(
    ([, v]) => v && typeof v === "object" && !Array.isArray(v)
  );
  console.log("[phase2-sync] Read complete:", {
    catalogCounts: Object.fromEntries(catalogResults.map((c) => [c.type, c.docs.length])),
    ingredients: ingDocs.length,
    rateMappings: rateEntries.length,
    recipeMaster: recipeMasterDocs.length,
    recipes: recipesDocs.length,
    departments: deptDocs.length,
    snapshots: snapDocs.length,
    purchases: purchDocs.length,
    consumptions: consDocs.length,
    issues: issueDocs.length,
  });

  const pool = new Pool({ connectionString: dbUrl });
  const pg = await pool.connect();

  try {
    await pg.query("BEGIN");

    // 1. Catalog entities
    const allCatalogRows = [];
    for (const { type, docs } of catalogResults) {
      for (const doc of docs) {
        const d = toJsonSafe(doc.data) || {};
        allCatalogRows.push({
          type,
          id: doc.id,
          name: String(d.name || doc.id),
          status: String(d.status || "active"),
          sortOrder: d.order !== undefined && Number.isFinite(Number(d.order)) ? Math.round(Number(d.order)) : null,
          payload: JSON.stringify(d),
          createdAt: toIsoOrNull(doc.data.createdAt),
          updatedAt: toIsoOrNull(doc.data.updatedAt),
        });
      }
    }
    for (const chunk of chunkArray(allCatalogRows, 300)) {
      await pg.query(
        `INSERT INTO erp_catalog.legacy_catalog_entities (
           entity_type, legacy_fs_id, name, status, sort_order, payload, created_at, updated_at
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::jsonb[],
           $7::timestamptz[], $8::timestamptz[]
         )
         ON CONFLICT (entity_type, legacy_fs_id) DO UPDATE SET
           name = EXCLUDED.name,
           status = EXCLUDED.status,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = COALESCE(EXCLUDED.updated_at, now())`,
        [
          chunk.map((r) => r.type),
          chunk.map((r) => r.id),
          chunk.map((r) => r.name),
          chunk.map((r) => r.status),
          chunk.map((r) => r.sortOrder),
          chunk.map((r) => r.payload),
          chunk.map((r) => r.createdAt || new Date().toISOString()),
          chunk.map((r) => r.updatedAt || new Date().toISOString()),
        ]
      );
    }

    // 2. Legacy Master Ingredients
    for (const chunk of chunkArray(ingDocs, 250)) {
      await pg.query(
        `INSERT INTO erp_catalog.legacy_ingredients (
           legacy_fs_id, name, template_id, brand_id, u1, u1_price, maintain_stock, payload, created_at, updated_at
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::numeric[],
           $7::boolean[], $8::jsonb[], $9::timestamptz[], $10::timestamptz[]
         )
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name = EXCLUDED.name,
           template_id = EXCLUDED.template_id,
           brand_id = EXCLUDED.brand_id,
           u1 = EXCLUDED.u1,
           u1_price = EXCLUDED.u1_price,
           maintain_stock = EXCLUDED.maintain_stock,
           payload = EXCLUDED.payload,
           updated_at = COALESCE(EXCLUDED.updated_at, now())`,
        [
          chunk.map((doc) => doc.id),
          chunk.map((doc) => String(doc.data.name || "")),
          chunk.map((doc) => String(doc.data.templateId || "")),
          chunk.map((doc) => String(doc.data.brandId || "")),
          chunk.map((doc) => String(doc.data.u1 || "")),
          chunk.map((doc) => (doc.data.u1Price !== undefined && doc.data.u1Price !== null ? toNum(doc.data.u1Price, 0) : null)),
          chunk.map((doc) => doc.data.maintainStock !== false),
          chunk.map((doc) => JSON.stringify(toJsonSafe(doc.data) || {})),
          chunk.map((doc) => toIsoOrNull(doc.data.createdAt) || new Date().toISOString()),
          chunk.map((doc) => toIsoOrNull(doc.data.updatedAt) || new Date().toISOString()),
        ]
      );
    }

    // 3. Store Rate Mappings (`settings/nov_2026_rate_mappings.mappings`)
    await pg.query(
      `DELETE FROM erp_catalog.legacy_rate_mappings WHERE sheet_key IN ('mappings', 'updatedAt', 'itemCount')`
    );
    for (const chunk of chunkArray(rateEntries, 300)) {
      await pg.query(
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
          chunk.map(([k]) => String(k)),
          chunk.map(([, v]) => String(v?.sheetItemName || "")),
          chunk.map(([, v]) => (v?.masterId ? String(v.masterId) : null)),
          chunk.map(([, v]) => (v?.masterName ? String(v.masterName) : null)),
          chunk.map(([, v]) => String(v?.status || (v?.masterId ? "MATCHED" : "UNMATCHED"))),
          chunk.map(([, v]) => JSON.stringify(toJsonSafe(v) || {})),
          chunk.map(() => new Date().toISOString()),
        ]
      );
    }

    // 4. Legacy Recipes (`recipeMaster` + `recipes`)
    const allRecipes = [
      ...recipeMasterDocs.map((d) => ({ src: "recipeMaster", ...d })),
      ...recipesDocs.map((d) => ({ src: "recipes", ...d })),
    ];
    for (const chunk of chunkArray(allRecipes, 200)) {
      await pg.query(
        `INSERT INTO erp_catalog.legacy_recipes (
           source_collection, legacy_fs_id, name, menu_item_id, old_sql_id, ingredients, payload, created_at, updated_at
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::jsonb[],
           $8::timestamptz[], $9::timestamptz[]
         )
         ON CONFLICT (source_collection, legacy_fs_id) DO UPDATE SET
           name = EXCLUDED.name,
           menu_item_id = EXCLUDED.menu_item_id,
           old_sql_id = EXCLUDED.old_sql_id,
           ingredients = EXCLUDED.ingredients,
           payload = EXCLUDED.payload,
           updated_at = COALESCE(EXCLUDED.updated_at, now())`,
        [
          chunk.map((r) => r.src),
          chunk.map((r) => r.id),
          chunk.map((r) => String(r.data.name || r.data.recipeName || "")),
          chunk.map((r) => (r.data.menuItemId ? String(r.data.menuItemId) : null)),
          chunk.map((r) => (r.data.oldSqlId ? String(r.data.oldSqlId) : null)),
          chunk.map((r) => JSON.stringify(toJsonSafe(Array.isArray(r.data.ingredients) ? r.data.ingredients : []))),
          chunk.map((r) => JSON.stringify(toJsonSafe(r.data) || {})),
          chunk.map((r) => toIsoOrNull(r.data.createdAt) || new Date().toISOString()),
          chunk.map((r) => toIsoOrNull(r.data.updatedAt) || new Date().toISOString()),
        ]
      );
    }

    // 5. Stock Issue Departments
    for (const chunk of chunkArray(deptDocs, 100)) {
      await pg.query(
        `INSERT INTO erp_supply.legacy_stock_departments (
           legacy_fs_id, name, code, type, is_active, sort_order, payload, created_at, updated_at
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::boolean[], $6::int[], $7::jsonb[],
           $8::timestamptz[], $9::timestamptz[]
         )
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name = EXCLUDED.name,
           code = EXCLUDED.code,
           type = EXCLUDED.type,
           is_active = EXCLUDED.is_active,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = COALESCE(EXCLUDED.updated_at, now())`,
        [
          chunk.map((d) => d.id),
          chunk.map((d) => String(d.data.name || d.id)),
          chunk.map((d) => (d.data.code ? String(d.data.code) : null)),
          chunk.map((d) => String(d.data.type || "kitchen_section")),
          chunk.map((d) => d.data.isActive !== false),
          chunk.map((d) => Math.round(toNum(d.data.sortOrder, 100))),
          chunk.map((d) => JSON.stringify(toJsonSafe(d.data) || {})),
          chunk.map((d) => toIsoOrNull(d.data.createdAt) || new Date().toISOString()),
          chunk.map((d) => toIsoOrNull(d.data.updatedAt) || new Date().toISOString()),
        ]
      );
    }

    // 6. Opening Snapshots
    for (const chunk of chunkArray(snapDocs, 300)) {
      await pg.query(
        `INSERT INTO erp_supply.legacy_stock_opening_snapshots (
           legacy_fs_id, effective_date, ingredient_id, ingredient_name, opening_qty, unit, rate, opening_amount, payload, updated_at
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::numeric[],
           $9::jsonb[], $10::timestamptz[]
         )
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           effective_date = EXCLUDED.effective_date,
           ingredient_id = EXCLUDED.ingredient_id,
           ingredient_name = EXCLUDED.ingredient_name,
           opening_qty = EXCLUDED.opening_qty,
           unit = EXCLUDED.unit,
           rate = EXCLUDED.rate,
           opening_amount = EXCLUDED.opening_amount,
           payload = EXCLUDED.payload,
           updated_at = COALESCE(EXCLUDED.updated_at, now())`,
        [
          chunk.map((d) => d.id),
          chunk.map((d) => toIsoDate(d.data.effectiveDate)),
          chunk.map((d) => String(d.data.ingredientId || "")),
          chunk.map((d) => String(d.data.ingredientName || "")),
          chunk.map((d) => toNum(d.data.openingQty, 0)),
          chunk.map((d) => String(d.data.unit || "Kg")),
          chunk.map((d) => toNum(d.data.rate, 0)),
          chunk.map((d) => toNum(d.data.openingAmount, 0)),
          chunk.map((d) => JSON.stringify(toJsonSafe(d.data) || {})),
          chunk.map((d) => toIsoOrNull(d.data.updatedAt) || new Date().toISOString()),
        ]
      );
    }

    // 7. Stock Purchases
    for (const chunk of chunkArray(purchDocs, 300)) {
      await pg.query(
        `INSERT INTO erp_supply.legacy_stock_purchases (
           legacy_fs_id, tx_date, ingredient_id, ingredient_name, qty, unit, rate, amount,
           supplier_id, supplier_name, invoice_no, payload, created_at, updated_at
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::numeric[],
           $9::text[], $10::text[], $11::text[], $12::jsonb[], $13::timestamptz[], $14::timestamptz[]
         )
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           tx_date = EXCLUDED.tx_date,
           ingredient_id = EXCLUDED.ingredient_id,
           ingredient_name = EXCLUDED.ingredient_name,
           qty = EXCLUDED.qty,
           unit = EXCLUDED.unit,
           rate = EXCLUDED.rate,
           amount = EXCLUDED.amount,
           supplier_id = EXCLUDED.supplier_id,
           supplier_name = EXCLUDED.supplier_name,
           invoice_no = EXCLUDED.invoice_no,
           payload = EXCLUDED.payload,
           updated_at = COALESCE(EXCLUDED.updated_at, now())`,
        [
          chunk.map((d) => d.id),
          chunk.map((d) => toIsoDate(d.data.date)),
          chunk.map((d) => String(d.data.ingredientId || "")),
          chunk.map((d) => String(d.data.ingredientName || "")),
          chunk.map((d) => toNum(d.data.qty, 0)),
          chunk.map((d) => String(d.data.unit || "Kg")),
          chunk.map((d) => toNum(d.data.rate, 0)),
          chunk.map((d) => toNum(d.data.amount, 0)),
          chunk.map((d) => (d.data.supplierId ? String(d.data.supplierId) : null)),
          chunk.map((d) => (d.data.supplierName ? String(d.data.supplierName) : null)),
          chunk.map((d) => (d.data.invoiceNo ? String(d.data.invoiceNo) : null)),
          chunk.map((d) => JSON.stringify(toJsonSafe(d.data) || {})),
          chunk.map((d) => toIsoOrNull(d.data.createdAt) || new Date().toISOString()),
          chunk.map((d) => toIsoOrNull(d.data.updatedAt) || new Date().toISOString()),
        ]
      );
    }

    // 8. Stock Consumptions
    for (const chunk of chunkArray(consDocs, 300)) {
      await pg.query(
        `INSERT INTO erp_supply.legacy_stock_consumptions (
           legacy_fs_id, tx_date, ingredient_id, ingredient_name, qty, unit, rate, amount,
           source, payload, created_at, updated_at
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::numeric[],
           $9::text[], $10::jsonb[], $11::timestamptz[], $12::timestamptz[]
         )
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           tx_date = EXCLUDED.tx_date,
           ingredient_id = EXCLUDED.ingredient_id,
           ingredient_name = EXCLUDED.ingredient_name,
           qty = EXCLUDED.qty,
           unit = EXCLUDED.unit,
           rate = EXCLUDED.rate,
           amount = EXCLUDED.amount,
           source = EXCLUDED.source,
           payload = EXCLUDED.payload,
           updated_at = COALESCE(EXCLUDED.updated_at, now())`,
        [
          chunk.map((d) => d.id),
          chunk.map((d) => toIsoDate(d.data.date)),
          chunk.map((d) => String(d.data.ingredientId || "")),
          chunk.map((d) => String(d.data.ingredientName || "")),
          chunk.map((d) => toNum(d.data.qty, 0)),
          chunk.map((d) => String(d.data.unit || "Kg")),
          chunk.map((d) => toNum(d.data.rate, 0)),
          chunk.map((d) => toNum(d.data.amount, 0)),
          chunk.map((d) => (d.data.source ? String(d.data.source) : null)),
          chunk.map((d) => JSON.stringify(toJsonSafe(d.data) || {})),
          chunk.map((d) => toIsoOrNull(d.data.createdAt) || new Date().toISOString()),
          chunk.map((d) => toIsoOrNull(d.data.updatedAt) || new Date().toISOString()),
        ]
      );
    }

    // 9. Stock Issues
    for (const chunk of chunkArray(issueDocs, 300)) {
      await pg.query(
        `INSERT INTO erp_supply.legacy_stock_issues (
           legacy_fs_id, tx_date, ingredient_id, ingredient_name, qty, unit, rate, amount,
           target_type, issue_category, department_id, department_name, service_id, service_name,
           company_id, company_name, issued_to, slip_no, payload, created_at, updated_at
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::date[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::numeric[],
           $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[],
           $15::text[], $16::text[], $17::text[], $18::text[], $19::jsonb[], $20::timestamptz[], $21::timestamptz[]
         )
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           tx_date = EXCLUDED.tx_date,
           ingredient_id = EXCLUDED.ingredient_id,
           ingredient_name = EXCLUDED.ingredient_name,
           qty = EXCLUDED.qty,
           unit = EXCLUDED.unit,
           rate = EXCLUDED.rate,
           amount = EXCLUDED.amount,
           target_type = EXCLUDED.target_type,
           issue_category = EXCLUDED.issue_category,
           department_id = EXCLUDED.department_id,
           department_name = EXCLUDED.department_name,
           service_id = EXCLUDED.service_id,
           service_name = EXCLUDED.service_name,
           company_id = EXCLUDED.company_id,
           company_name = EXCLUDED.company_name,
           issued_to = EXCLUDED.issued_to,
           slip_no = EXCLUDED.slip_no,
           payload = EXCLUDED.payload,
           updated_at = COALESCE(EXCLUDED.updated_at, now())`,
        [
          chunk.map((d) => d.id),
          chunk.map((d) => toIsoDate(d.data.date)),
          chunk.map((d) => String(d.data.ingredientId || "")),
          chunk.map((d) => String(d.data.ingredientName || "")),
          chunk.map((d) => toNum(d.data.qty, 0)),
          chunk.map((d) => String(d.data.unit || "Kg")),
          chunk.map((d) => toNum(d.data.rate, 0)),
          chunk.map((d) => toNum(d.data.amount, 0)),
          chunk.map((d) => (d.data.targetType ? String(d.data.targetType) : null)),
          chunk.map((d) => (d.data.issueCategory ? String(d.data.issueCategory) : null)),
          chunk.map((d) => (d.data.departmentId ? String(d.data.departmentId) : null)),
          chunk.map((d) => (d.data.departmentName ? String(d.data.departmentName) : null)),
          chunk.map((d) => (d.data.serviceId ? String(d.data.serviceId) : null)),
          chunk.map((d) => (d.data.serviceName ? String(d.data.serviceName) : null)),
          chunk.map((d) => (d.data.companyId ? String(d.data.companyId) : null)),
          chunk.map((d) => (d.data.companyName ? String(d.data.companyName) : null)),
          chunk.map((d) => (d.data.issuedTo ? String(d.data.issuedTo) : null)),
          chunk.map((d) => (d.data.slipNo ? String(d.data.slipNo) : null)),
          chunk.map((d) => JSON.stringify(toJsonSafe(d.data) || {})),
          chunk.map((d) => toIsoOrNull(d.data.createdAt) || new Date().toISOString()),
          chunk.map((d) => toIsoOrNull(d.data.updatedAt) || new Date().toISOString()),
        ]
      );
    }

    await pg.query("COMMIT");

    const verify = await pg.query(`
      SELECT
        (SELECT count(*)::int FROM erp_catalog.legacy_catalog_entities) AS catalog_entities,
        (SELECT count(*)::int FROM erp_catalog.legacy_ingredients) AS ingredients,
        (SELECT count(*)::int FROM erp_catalog.legacy_rate_mappings) AS rate_mappings,
        (SELECT count(*)::int FROM erp_catalog.legacy_recipes WHERE source_collection = 'recipeMaster') AS recipe_master,
        (SELECT count(*)::int FROM erp_catalog.legacy_recipes WHERE source_collection = 'recipes') AS recipes,
        (SELECT count(*)::int FROM erp_supply.legacy_stock_departments) AS stock_departments,
        (SELECT count(*)::int FROM erp_supply.legacy_stock_opening_snapshots) AS opening_snapshots,
        (SELECT count(*)::int FROM erp_supply.legacy_stock_purchases) AS stock_purchases,
        (SELECT count(*)::int FROM erp_supply.legacy_stock_consumptions) AS stock_consumptions,
        (SELECT count(*)::int FROM erp_supply.legacy_stock_issues) AS stock_issues
    `);
    console.log("[phase2-sync] Cloud SQL verified counts:", verify.rows[0]);
  } catch (err) {
    await pg.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    pg.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[phase2-sync] Failed:", err);
  process.exit(1);
});
