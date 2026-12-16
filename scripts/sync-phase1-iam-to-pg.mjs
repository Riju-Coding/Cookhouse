import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Pool } from "pg";
import admin from "firebase-admin";
import { initializeApp as initClientApp, getApps as getClientApps } from "firebase/app";
import { getFirestore as getClientFirestore, collection as fsCollection, getDocs as fsGetDocs } from "firebase/firestore";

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

const FLAG_KEYS = [
  "canApproveRequests",
  "canApproveStructureRequests",
  "canRequestChanges",
  "canRequestMealPlanAssignment",
  "canRequestStructureUpdates",
  "canCutStructureItems",
  "allowHoAttendance",
  "canViewTickets",
  "canResolveTickets",
  "requirePhotoForTicketResolution",
  "canManageQRLinks",
  "canAccessVendorSOP",
  "canAccessTemperature",
  "canAccessFefo",
  "canSetSiteLocation",
  "receiveFeedbackEmails",
];

const EXTRA_KEYS = [
  "officeLocation",
  "assignedShifts",
  "assignedBreaks",
  "complianceDocuments",
  "departments",
  "registeredDeviceId",
  "registeredDeviceModel",
  "registeredDeviceAt",
  "devices",
  "fcmToken",
  "tokenUpdatedAt",
];

async function createFirestoreReader() {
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
    return async (name) => {
      const snap = await adminDb.collection(name).get();
      return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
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
  return async (name) => {
    const snap = await fsGetDocs(fsCollection(clientDb, name));
    return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
  };
}

async function main() {
  loadEnvLocal();
  const dbUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("Missing DATABASE_URL / DATABASE_MIGRATE_URL");

  const readCollection = await createFirestoreReader();
  const [permDocs, roleDocs, pathDocs, userDocs, vendorDocs, companyDocs, buildingDocs] = await Promise.all([
    readCollection("permissions"),
    readCollection("roles"),
    readCollection("access_paths"),
    readCollection("users"),
    readCollection("vendors"),
    readCollection("companies"),
    readCollection("buildings"),
  ]);

  console.log(
    `[phase1-sync] Read Firestore: permissions=${permDocs.length}, roles=${roleDocs.length}, access_paths=${pathDocs.length}, users=${userDocs.length}, vendors=${vendorDocs.length}, companies=${companyDocs.length}, buildings=${buildingDocs.length}`
  );

  const pool = new Pool({ connectionString: dbUrl, max: 4, connectionTimeoutMillis: 15000 });
  const pg = await pool.connect();

  try {
    await pg.query("BEGIN");

    for (const doc of permDocs) {
      const d = doc.data;
      await pg.query(
        `INSERT INTO core_iam.legacy_permissions (
           legacy_fs_id, name, key, description, page_name, status, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), COALESCE($8::timestamptz, now()))
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name = EXCLUDED.name,
           key = EXCLUDED.key,
           description = EXCLUDED.description,
           page_name = EXCLUDED.page_name,
           status = EXCLUDED.status,
           updated_at = EXCLUDED.updated_at`,
        [
          doc.id,
          String(d.name || d.key || doc.id),
          String(d.key || ""),
          String(d.description || ""),
          String(d.pageName || ""),
          d.status === "inactive" ? "inactive" : "active",
          toIsoOrNull(d.createdAt),
          toIsoOrNull(d.updatedAt),
        ]
      );
    }

    for (const doc of roleDocs) {
      const d = doc.data;
      await pg.query(
        `INSERT INTO core_iam.legacy_roles (
           legacy_fs_id, name, key, user_type, permissions, status, is_system, entity_id, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, COALESCE($9::timestamptz, now()), COALESCE($10::timestamptz, now()))
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name = EXCLUDED.name,
           key = EXCLUDED.key,
           user_type = EXCLUDED.user_type,
           permissions = EXCLUDED.permissions,
           status = EXCLUDED.status,
           is_system = EXCLUDED.is_system,
           entity_id = EXCLUDED.entity_id,
           updated_at = EXCLUDED.updated_at`,
        [
          doc.id,
          String(d.name || d.key || doc.id),
          String(d.key || ""),
          String(d.userType || "super_admin"),
          JSON.stringify(toJsonSafe(d.permissions || {})),
          d.status === "inactive" ? "inactive" : "active",
          Boolean(d.isSystem),
          d.entityId ?? null,
          toIsoOrNull(d.createdAt),
          toIsoOrNull(d.updatedAt),
        ]
      );
    }

    for (const doc of pathDocs) {
      const d = doc.data;
      await pg.query(
        `INSERT INTO core_iam.legacy_access_paths (
           legacy_fs_id, user_type, role_id, user_id, entity_id, entity_name,
           allowed_routes, denied_routes, label, status, updated_by, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11, COALESCE($12::timestamptz, now()), COALESCE($13::timestamptz, now()))
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           user_type = EXCLUDED.user_type,
           role_id = EXCLUDED.role_id,
           user_id = EXCLUDED.user_id,
           entity_id = EXCLUDED.entity_id,
           entity_name = EXCLUDED.entity_name,
           allowed_routes = EXCLUDED.allowed_routes,
           denied_routes = EXCLUDED.denied_routes,
           label = EXCLUDED.label,
           status = EXCLUDED.status,
           updated_by = EXCLUDED.updated_by,
           updated_at = EXCLUDED.updated_at`,
        [
          doc.id,
          String(d.userType || "company_user"),
          d.roleId ?? null,
          d.userId ?? null,
          d.entityId ?? null,
          d.entityName ?? null,
          JSON.stringify(Array.isArray(d.allowedRoutes) ? d.allowedRoutes : []),
          JSON.stringify(Array.isArray(d.deniedRoutes) ? d.deniedRoutes : []),
          String(d.label || ""),
          d.status === "inactive" ? "inactive" : "active",
          String(d.updatedBy || ""),
          toIsoOrNull(d.createdAt),
          toIsoOrNull(d.updatedAt),
        ]
      );
    }

    for (const doc of userDocs) {
      const d = doc.data;
      const emailRaw = String(d.email || "").trim().toLowerCase();
      const email = emailRaw && emailRaw.includes("@") ? emailRaw : null;
      const fbUid = String(d.firebaseUid || d.uid || "").trim() || null;

      let coreUser = null;
      if (fbUid) {
        const r = await pg.query("SELECT id FROM core_iam.users WHERE firebase_uid = $1 LIMIT 1", [fbUid]);
        coreUser = r.rows[0]?.id ?? null;
      }
      if (!coreUser && email) {
        const r = await pg.query("SELECT id FROM core_iam.users WHERE lower(email) = lower($1) LIMIT 1", [email]);
        coreUser = r.rows[0]?.id ?? null;
      }
      if (!coreUser) {
        const r = await pg.query("SELECT id FROM core_iam.users WHERE firebase_uid = $1 LIMIT 1", [doc.id]);
        coreUser = r.rows[0]?.id ?? null;
      }

      if (!coreUser && email) {
        const newId = uuidv7();
        const phoneRaw = String(d.phone || d.mobile || "").trim();
        let safePhone = phoneRaw.length >= 6 ? phoneRaw.slice(0, 20) : null;
        if (safePhone) {
          const clash = await pg.query("SELECT 1 FROM core_iam.users WHERE phone_e164 = $1 LIMIT 1", [safePhone]);
          if (clash.rowCount > 0) safePhone = null;
        }
        await pg.query(
          `INSERT INTO core_iam.users (id, firebase_uid, email, phone_e164, full_name, status)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            newId,
            fbUid || doc.id,
            email,
            safePhone,
            String(d.name || email.split("@")[0] || "User"),
            d.status === "inactive" ? "DISABLED" : "ACTIVE",
          ]
        );
        coreUser = newId;
      } else if (coreUser && fbUid) {
        await pg.query(
          `UPDATE core_iam.users SET firebase_uid = $2 WHERE id = $1 AND firebase_uid IS DISTINCT FROM $2`,
          [coreUser, fbUid]
        ).catch(() => {});
      }

      const flags = {};
      for (const k of FLAG_KEYS) {
        if (d[k] !== undefined) flags[k] = Boolean(d[k]);
      }
      const extra = {};
      for (const k of EXTRA_KEYS) {
        if (d[k] !== undefined) extra[k] = toJsonSafe(d[k]);
      }

      const inferredUserType =
        d.userType ||
        (email === "it-team@cookhouse.in" ? "super_admin" : d.vendorId ? "vendor_staff" : "company_user");

      await pg.query(
        `INSERT INTO core_iam.legacy_user_profiles (
           legacy_fs_id, core_user_id, email, firebase_uid, name, phone, user_type,
           role_id, role_key, vendor_id, company_ids, building_ids, cafeteria_ids,
           manager_id, status, flags, extra, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb,
           $14, $15, $16::jsonb, $17::jsonb,
           COALESCE($18::timestamptz, now()), COALESCE($19::timestamptz, now())
         )
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           core_user_id = COALESCE(EXCLUDED.core_user_id, core_iam.legacy_user_profiles.core_user_id),
           email = EXCLUDED.email,
           firebase_uid = COALESCE(EXCLUDED.firebase_uid, core_iam.legacy_user_profiles.firebase_uid),
           name = EXCLUDED.name,
           phone = EXCLUDED.phone,
           user_type = EXCLUDED.user_type,
           role_id = EXCLUDED.role_id,
           role_key = EXCLUDED.role_key,
           vendor_id = EXCLUDED.vendor_id,
           company_ids = EXCLUDED.company_ids,
           building_ids = EXCLUDED.building_ids,
           cafeteria_ids = EXCLUDED.cafeteria_ids,
           manager_id = EXCLUDED.manager_id,
           status = EXCLUDED.status,
           flags = EXCLUDED.flags,
           extra = EXCLUDED.extra,
           updated_at = EXCLUDED.updated_at`,
        [
          doc.id,
          coreUser,
          email,
          fbUid,
          String(d.name || ""),
          String(d.phone || ""),
          String(inferredUserType),
          String(d.roleId || ""),
          String(d.roleKey || ""),
          String(d.vendorId || ""),
          JSON.stringify(Array.isArray(d.companyIds) ? d.companyIds : []),
          JSON.stringify(Array.isArray(d.buildingIds) ? d.buildingIds : []),
          JSON.stringify(Array.isArray(d.cafeteriaIds) ? d.cafeteriaIds : []),
          String(d.managerId || ""),
          d.status === "inactive" ? "inactive" : "active",
          JSON.stringify(flags),
          JSON.stringify(extra),
          toIsoOrNull(d.createdAt),
          toIsoOrNull(d.updatedAt),
        ]
      );
    }

    // Backfill legacy_fs_id & legacy_profile on core_tenancy.organizations & org_locations
    for (const doc of vendorDocs) {
      const d = doc.data;
      const name = String(d.name || d.vendorName || "").trim();
      await pg.query(
        `UPDATE core_tenancy.organizations
         SET legacy_fs_id = COALESCE(legacy_fs_id, $1),
             legacy_profile = $2::jsonb
         WHERE org_type = 'VENDOR'
           AND (legacy_fs_id = $1 OR lower(display_name) = lower($3) OR slug = 'cookhouse-primary-vendor')`,
        [doc.id, JSON.stringify(toJsonSafe(d)), name]
      );
    }
    for (const doc of companyDocs) {
      const d = doc.data;
      const name = String(d.name || d.companyName || "").trim();
      await pg.query(
        `UPDATE core_tenancy.organizations
         SET legacy_fs_id = COALESCE(legacy_fs_id, $1),
             legacy_profile = $2::jsonb
         WHERE org_type = 'CLIENT'
           AND (legacy_fs_id = $1 OR lower(display_name) = lower($3))`,
        [doc.id, JSON.stringify(toJsonSafe(d)), name]
      );
    }
    for (const doc of buildingDocs) {
      await pg.query(
        `UPDATE core_tenancy.org_locations
         SET legacy_profile = $2::jsonb
         WHERE legacy_fs_id = $1`,
        [doc.id, JSON.stringify(toJsonSafe(doc.data))]
      );
    }

    await pg.query("COMMIT");

    const counts = await pg.query(`
      SELECT
        (SELECT count(*)::int FROM core_iam.legacy_permissions) AS permissions,
        (SELECT count(*)::int FROM core_iam.legacy_roles) AS roles,
        (SELECT count(*)::int FROM core_iam.legacy_access_paths) AS access_paths,
        (SELECT count(*)::int FROM core_iam.legacy_user_profiles) AS user_profiles,
        (SELECT count(*)::int FROM core_tenancy.organizations WHERE legacy_fs_id IS NOT NULL) AS orgs_with_fs,
        (SELECT count(*)::int FROM core_tenancy.org_locations WHERE legacy_fs_id IS NOT NULL) AS locs_with_fs
    `);
    console.log("[phase1-sync] Cloud SQL verified counts:", counts.rows[0]);
  } catch (err) {
    await pg.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    pg.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[phase1-sync] Failed:", err);
  process.exit(1);
});
