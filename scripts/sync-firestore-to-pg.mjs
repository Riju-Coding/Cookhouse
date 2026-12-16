import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execSync } from "child_process";
import admin from "firebase-admin";
import { initializeApp as initClientApp, getApps as getClientApps } from "firebase/app";
import { getFirestore as getClientFirestore, collection as fsCollection, getDocs as fsGetDocs } from "firebase/firestore";
import { Pool } from "pg";

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
    const eqIdx = line.indexOf("=");
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val.replace(/\\n/g, "\n");
    }
  }
}

function uuidv7() {
  const bytes = crypto.randomBytes(16);
  const now = Date.now();
  const hi = Math.floor(now / 0x100000000);
  const lo = now >>> 0;
  bytes[0] = (hi >>> 8) & 0xff;
  bytes[1] = hi & 0xff;
  bytes[2] = (lo >>> 24) & 0xff;
  bytes[3] = (lo >>> 16) & 0xff;
  bytes[4] = (lo >>> 8) & 0xff;
  bytes[5] = lo & 0xff;
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function slugify(input, fallbackPrefix = "org") {
  const clean = String(input || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return clean || `${fallbackPrefix}-${crypto.randomBytes(3).toString("hex")}`;
}

function normalizeUom(rawUnit) {
  const u = String(rawUnit || "kg").trim().toLowerCase();
  if (u === "kg" || u === "kgs") return { baseUom: "g", purchaseUom: "kg", uomFactor: 1000 };
  if (u === "g" || u === "gm" || u === "gms") return { baseUom: "g", purchaseUom: "g", uomFactor: 1 };
  if (u === "l" || u === "ltr" || u === "litre") return { baseUom: "ml", purchaseUom: "ltr", uomFactor: 1000 };
  if (u === "ml") return { baseUom: "ml", purchaseUom: "ml", uomFactor: 1 };
  return { baseUom: "pcs", purchaseUom: u || "pcs", uomFactor: 1 };
}

function normalizeDietaryTag(raw) {
  const t = String(raw || "VEG").toUpperCase().replace(/[^A-Z_]/g, "");
  if (["VEG", "NON_VEG", "EGG", "VEGAN", "JAIN"].includes(t)) return t;
  if (t.includes("NON")) return "NON_VEG";
  return "VEG";
}

async function ensureOrg(pg, { orgType, legalName, displayName, slug }) {
  const existing = await pg.query("SELECT id FROM core_tenancy.organizations WHERE slug = $1 LIMIT 1", [slug]);
  if (existing.rowCount > 0) return existing.rows[0].id;
  const id = uuidv7();
  await pg.query(
    `INSERT INTO core_tenancy.organizations (id, org_type, legal_name, display_name, slug, status)
     VALUES ($1, $2, $3, $4, $5, 'ACTIVE')`,
    [id, orgType, legalName, displayName, slug]
  );
  return id;
}

async function main() {
  loadEnvLocal();

  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;
  const dbUrl = process.env.DATABASE_URL;

  if (!dbUrl) {
    throw new Error("Missing DATABASE_URL in .env.local");
  }

  let readCollection;
  const hasRealAdminKey = Boolean(clientEmail && privateKey && privateKey.length > 200);
  if (hasRealAdminKey && projectId) {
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
    readCollection = async (name) => {
      try {
        const snap = await adminDb.collection(name).get();
        return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
      } catch {
        return [];
      }
    };
    console.log("[sync] Connected (READ-ONLY Admin SDK) to Firebase Firestore:", projectId);
  } else {
    const clientCfg = {
      apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
      authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
      databaseURL: process.env.NEXT_PUBLIC_FIREBASE_DATABASE_URL,
      projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || projectId,
      storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
      messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
      appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
    };
    const app = getClientApps().length ? getClientApps()[0] : initClientApp(clientCfg);
    const clientDb = getClientFirestore(app);
    readCollection = async (name) => {
      try {
        const snap = await fsGetDocs(fsCollection(clientDb, name));
        return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
      } catch (err) {
        console.warn(`[sync] Warning reading [${name}]:`, err.message);
        return [];
      }
    };
    console.log("[sync] Connected (READ-ONLY Client SDK) to Firebase Firestore:", clientCfg.projectId);
  }

  // 1. Fetch READ-ONLY from Firestore FIRST before holding a PostgreSQL connection
  console.log("[sync] Reading Firestore collections (vendors, companies, buildings, ingredients, menuItems, recipes, users, employees)...");
  const [vendorDocs, companyDocs, buildingDocs, ingDocs, menuItemDocs, recipeDocs, recipeMasterDocs, userDocs, empDocs] =
    await Promise.all([
      readCollection("vendors"),
      readCollection("companies"),
      readCollection("buildings"),
      readCollection("ingredients"),
      readCollection("menuItems"),
      readCollection("recipes"),
      readCollection("recipeMaster"),
      readCollection("users"),
      readCollection("employees"),
    ]);
  console.log(
    `[sync] Read complete: vendors=${vendorDocs.length}, companies=${companyDocs.length}, buildings=${buildingDocs.length}, ingredients=${ingDocs.length}, menuItems=${menuItemDocs.length}, recipes=${recipeDocs.length + recipeMasterDocs.length}, users=${userDocs.length}, employees=${empDocs.length}`
  );

  // 2. Connect to PostgreSQL Pool (works identically for Local WSL2 Postgres OR Cloud Postgres)
  const pool = new Pool({ connectionString: dbUrl, max: 5, connectionTimeoutMillis: 10000 });
  let pg;
  try {
    pg = await pool.connect();
  } catch (err) {
    if (err.code === "ECONNREFUSED" && (dbUrl.includes("127.0.0.1") || dbUrl.includes("localhost"))) {
      console.log("[sync] Local WSL2 PostgreSQL asleep — starting postgresql service...");
      execSync("wsl -d Ubuntu-22.04 -u root -- service postgresql start", { stdio: "ignore" });
      pg = await pool.connect();
    } else {
      throw err;
    }
  }
  console.log("[sync] Connected to PostgreSQL target.");

  await pg.query("BEGIN");
  try {
    const opOrgId = await ensureOrg(pg, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM Operations",
      displayName: "INhouseFM",
      slug: "inhousefm-operator",
    });

    const primaryVendorId = await ensureOrg(pg, {
      orgType: "VENDOR",
      legalName: "Cookhouse Primary Vendor",
      displayName: "Cookhouse",
      slug: "cookhouse-primary-vendor",
    });

    // Clean up empty duplicate `vnd-cookhouse-*` row if created before vendor unification
    await pg.query(
      `DELETE FROM core_tenancy.organizations o
       WHERE o.slug LIKE 'vnd-cookhouse-%'
         AND o.id <> $1
         AND NOT EXISTS (SELECT 1 FROM erp_catalog.ingredients i WHERE i.tenant_id = o.id)
         AND NOT EXISTS (SELECT 1 FROM core_iam.org_memberships m WHERE m.tenant_id = o.id)`,
      [primaryVendorId]
    );

  // 3. Sync Vendors & Client Companies
  const vendorFsToPg = new Map();
  const companyFsToPg = new Map();
  let orgsSynced = 0;

  for (const doc of vendorDocs) {
    const d = doc.data;
    const name = String(d.name || d.vendorName || `Vendor ${doc.id.slice(0, 6)}`).trim();
    if (name.toLowerCase().includes("cookhouse")) {
      vendorFsToPg.set(doc.id, primaryVendorId);
      orgsSynced++;
      continue;
    }
    const vId = await ensureOrg(pg, {
      orgType: "VENDOR",
      legalName: name,
      displayName: name,
      slug: slugify(`vnd-${name}-${doc.id.slice(0, 4)}`, "vnd"),
    });
    vendorFsToPg.set(doc.id, vId);
    orgsSynced++;
  }

  for (const doc of companyDocs) {
    const d = doc.data;
    const name = String(d.name || d.companyName || `Client ${doc.id.slice(0, 6)}`).trim();
    const pgId = await ensureOrg(pg, {
      orgType: "CLIENT",
      legalName: name,
      displayName: name,
      slug: slugify(`cli-${name}-${doc.id.slice(0, 4)}`, "cli"),
    });
    companyFsToPg.set(doc.id, pgId);
    orgsSynced++;
  }

  // 2. Sync Client Buildings
  const existingLocRows = await pg.query(
    "SELECT tenant_id, legacy_fs_id FROM core_tenancy.org_locations WHERE legacy_fs_id IS NOT NULL"
  );
  const existingLocKeys = new Set(existingLocRows.rows.map((r) => `${r.tenant_id}:${r.legacy_fs_id}`));

  let locsSynced = 0;
  for (const doc of buildingDocs) {
    const d = doc.data;
    const clientPgId = companyFsToPg.get(d.companyId);
    if (!clientPgId) continue;
    const k = `${clientPgId}:${doc.id}`;
    if (!existingLocKeys.has(k)) {
      await pg.query(
        `INSERT INTO core_tenancy.org_locations (id, tenant_id, location_kind, name, legacy_fs_id, is_active)
         VALUES ($1, $2, 'BUILDING', $3, $4, true)`,
        [uuidv7(), clientPgId, String(d.name || `Building ${doc.id.slice(0, 6)}`).trim(), doc.id]
      );
      existingLocKeys.add(k);
      locsSynced++;
    }
  }

  // 3. Sync Ingredients (preserving Cookhouse names & UOMs + legacy_fs_id)
  let ingsSynced = 0;
  for (const doc of ingDocs) {
    const d = doc.data;
    const name = String(d.name || "").trim();
    if (!name) continue;
    const uom = normalizeUom(d.u1 || d.unit || d.baseUnit);
    const category = String(d.category || d.gpName || "General").trim();
    const hsn = d.hsnCode ? String(d.hsnCode).slice(0, 10) : null;

    await pg.query(
      `INSERT INTO erp_catalog.ingredients (
         id, tenant_id, canonical_name, category, hsn_code, gst_rate_pct,
         base_uom, purchase_uom, uom_factor, storage_condition, allergens, legacy_fs_id, is_active
       ) VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $8, 'AMBIENT', '{}', $9, true)
       ON CONFLICT (tenant_id, canonical_name) DO UPDATE SET
         category = EXCLUDED.category,
         hsn_code = COALESCE(EXCLUDED.hsn_code, erp_catalog.ingredients.hsn_code),
         legacy_fs_id = EXCLUDED.legacy_fs_id`,
      [uuidv7(), primaryVendorId, name, category, hsn, uom.baseUom, uom.purchaseUom, uom.uomFactor, doc.id]
    );
    ingsSynced++;
  }

  // 4. Sync Menu Items Catalog
  const existingMenuRows = await pg.query(
    "SELECT name FROM erp_menu.menu_items_catalog WHERE tenant_id = $1",
    [primaryVendorId]
  );
  const existingMenuNames = new Set(existingMenuRows.rows.map((r) => r.name));

  let menuItemsSynced = 0;
  for (const doc of menuItemDocs) {
    const d = doc.data;
    const name = String(d.name || "").trim();
    if (!name || existingMenuNames.has(name)) continue;
    await pg.query(
      `INSERT INTO erp_menu.menu_items_catalog (id, tenant_id, name, dietary_tag, allergens, default_price_inr, is_active)
       VALUES ($1, $2, $3, $4, '{}', $5, true)`,
      [uuidv7(), primaryVendorId, name, normalizeDietaryTag(d.foodType || d.dietaryTag), Number(d.price || 0) || 0]
    );
    existingMenuNames.add(name);
    menuItemsSynced++;
  }

  // 5. Sync Recipes (combines `recipes` & `recipeMaster` non-destructively)
  const allRecipeDocs = [...recipeDocs, ...recipeMasterDocs];
  let recipesSynced = 0;
  for (const doc of allRecipeDocs) {
    const d = doc.data;
    const name = String(d.name || d.recipeName || "").trim();
    if (!name) continue;
    const code = slugify(`rcp-${doc.id}`, "rcp").slice(0, 40).toUpperCase();
    await pg.query(
      `INSERT INTO erp_catalog.recipes (id, tenant_id, recipe_code, name, dietary_tag, legacy_fs_id, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, true)
       ON CONFLICT (tenant_id, recipe_code) DO UPDATE SET
         name = EXCLUDED.name,
         legacy_fs_id = EXCLUDED.legacy_fs_id`,
      [uuidv7(), primaryVendorId, code, name, normalizeDietaryTag(d.foodType || d.dietaryTag), doc.id]
    );
    recipesSynced++;
  }

  // 6. Sync Users, Memberships, Vendor Crew (`vendor_staff`), Client Employees & Unified People (`people.unified_employees`)
  const expandedRoles = [
    ["PLATFORM_OPERATOR", "platform_super_admin", "Platform Super Admin"],
    ["PLATFORM_OPERATOR", "internal_hr_exec", "Internal HR & Payroll Executive"],
    ["PLATFORM_OPERATOR", "internal_ops_manager", "Internal Operations & Vendor Onboarding Manager"],
    ["VENDOR", "vendor_owner", "Vendor Owner"],
    ["VENDOR", "vendor_hr_manager", "Vendor HR & Workforce Compliance Manager"],
    ["VENDOR", "vendor_kitchen_manager", "Vendor Kitchen Manager"],
    ["VENDOR", "vendor_executive_chef", "Vendor Executive Chef & R&D"],
    ["VENDOR", "vendor_qa_officer", "Vendor Food Safety & QA Officer"],
    ["VENDOR", "vendor_site_supervisor", "Vendor Site & Counter Supervisor"],
    ["CLIENT", "client_corp_admin", "Client Corporate Admin"],
    ["CLIENT", "client_hr_admin", "Client Corporate HR Admin"],
    ["CLIENT", "client_employee", "Client Corporate Employee"],
  ];
  const roleRes = await pg.query("SELECT id, slug FROM core_iam.roles WHERE tenant_id IS NULL");
  const roleSlugToId = new Map(roleRes.rows.map((r) => [r.slug, r.id]));
  for (const [scope, slug, name] of expandedRoles) {
    if (!roleSlugToId.has(slug)) {
      const rId = uuidv7();
      await pg.query(
        `INSERT INTO core_iam.roles (id, tenant_id, name, slug, org_type_scope, is_system)
         VALUES ($1, NULL, $2, $3, $4, true)`,
        [rId, name, slug, scope]
      );
      roleSlugToId.set(slug, rId);
    }
  }

  const existingCrewRows = await pg.query(
    "SELECT id, tenant_id, lower(full_name) AS n, role_title FROM erp_vendor.vendor_crew"
  );
  const existingCrewMap = new Map(existingCrewRows.rows.map((r) => [`${r.tenant_id}:${r.n}:${r.role_title}`, r.id]));

  let usersSynced = 0;
  let vendorCrewSynced = 0;
  let clientEmpSynced = 0;
  let unifiedSynced = 0;
  let chkSeq = 1;
  let infmSeq = 1;

  // Ensure default Standard HRMS settings exist for Operator & Cookhouse Vendor
  await pg.query(
    `INSERT INTO people.org_hrms_settings (tenant_id, hrms_enabled, attendance_mode, leave_wfh_enabled, employee_code_prefix)
     VALUES ($1, true, 'GEOFENCED', true, 'INFM'), ($2, true, 'GEOFENCED', true, 'CHK')
     ON CONFLICT (tenant_id) DO NOTHING`,
    [opOrgId, primaryVendorId]
  );

  async function upsertIamUser(d, docId) {
    const fbUid = String(d.uid || docId).trim();
    const emailRaw = String(d.email || "").trim().toLowerCase();
    const email = emailRaw && emailRaw.includes("@") ? emailRaw : `${slugify(docId, "usr")}@migrated.cookhouse.local`;
    const fullName = String(d.name || email.split("@")[0] || "Staff Member").trim();
    const rawPhone = String(d.phone || d.mobile || "").trim();
    const phone = rawPhone.length >= 6 ? rawPhone.slice(0, 20) : null;

    const existingU = await pg.query(
      "SELECT id FROM core_iam.users WHERE firebase_uid = $1 OR lower(email) = lower($2) LIMIT 1",
      [fbUid, email]
    );
    if (existingU.rowCount > 0) {
      return existingU.rows[0].id;
    }

    let safePhone = phone;
    if (safePhone) {
      const phoneClash = await pg.query("SELECT 1 FROM core_iam.users WHERE phone_e164 = $1 LIMIT 1", [safePhone]);
      if (phoneClash.rowCount > 0) safePhone = null;
    }

    const userId = uuidv7();
    await pg.query(
      `INSERT INTO core_iam.users (id, firebase_uid, email, phone_e164, full_name, status)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, fbUid, email, safePhone, fullName, String(d.status || "active").toLowerCase() === "inactive" ? "DISABLED" : "ACTIVE"]
    );
    usersSynced++;
    return userId;
  }

  async function ensureMembership(userId, tenantId, roleSlug, designation, department) {
    const existingMem = await pg.query(
      "SELECT id FROM core_iam.org_memberships WHERE user_id = $1 AND tenant_id = $2 LIMIT 1",
      [userId, tenantId]
    );
    const memId = existingMem.rowCount > 0 ? existingMem.rows[0].id : uuidv7();
    if (existingMem.rowCount === 0) {
      await pg.query(
        `INSERT INTO core_iam.org_memberships (id, user_id, tenant_id, designation, department, status)
         VALUES ($1, $2, $3, $4, $5, 'ACTIVE')`,
        [memId, userId, tenantId, designation || null, department || null]
      );
    }
    const roleId = roleSlugToId.get(roleSlug);
    if (roleId) {
      await pg.query(
        "INSERT INTO core_iam.membership_roles (membership_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [memId, roleId]
      );
    }
    return memId;
  }

  async function upsertUnifiedEmp({
    tenantId,
    ecosystemType,
    userId,
    membershipId,
    employeeCode,
    fullName,
    officialEmail,
    phoneE164,
    department,
    designation,
    workMode,
    vendorCrewId,
    clientEmployeeId,
    legacyFsId,
    status,
  }) {
    await pg.query(
      `INSERT INTO people.unified_employees (
         id, tenant_id, ecosystem_type, user_id, membership_id, employee_code, full_name,
         official_email, phone_e164, department, designation, work_mode, lifecycle_status,
         vendor_crew_id, client_employee_id, legacy_fs_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       ON CONFLICT (tenant_id, employee_code) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         official_email = COALESCE(EXCLUDED.official_email, people.unified_employees.official_email),
         phone_e164 = COALESCE(EXCLUDED.phone_e164, people.unified_employees.phone_e164),
         department = EXCLUDED.department,
         designation = EXCLUDED.designation,
         membership_id = COALESCE(EXCLUDED.membership_id, people.unified_employees.membership_id),
         vendor_crew_id = COALESCE(EXCLUDED.vendor_crew_id, people.unified_employees.vendor_crew_id),
         client_employee_id = COALESCE(EXCLUDED.client_employee_id, people.unified_employees.client_employee_id),
         legacy_fs_id = COALESCE(EXCLUDED.legacy_fs_id, people.unified_employees.legacy_fs_id)`,
      [
        uuidv7(),
        tenantId,
        ecosystemType,
        userId || null,
        membershipId || null,
        employeeCode,
        fullName,
        officialEmail ? officialEmail.toLowerCase() : null,
        phoneE164 || null,
        department || "General",
        designation || "Staff",
        workMode || "OFFICE",
        status === "inactive" ? "OFFBOARDED" : "ACTIVE",
        vendorCrewId || null,
        clientEmployeeId || null,
        legacyFsId || null,
      ]
    );
    unifiedSynced++;
  }

  for (const doc of userDocs) {
    const d = doc.data;
    const uType = String(d.userType || "unknown");
    const roleTitle = String(d.roleKey || d.designation || uType || "Staff").trim();
    const userId = await upsertIamUser(d, doc.id);
    const fullName = String(d.name || d.email || "Vendor Staff").trim();
    const emailRaw = String(d.email || "").trim().toLowerCase();
    const cleanEmail = emailRaw && emailRaw.includes("@") ? emailRaw : null;
    const rawPhone = String(d.phone || d.mobile || "").trim();
    const cleanPhone = rawPhone.length >= 6 ? rawPhone.slice(0, 20) : null;

    if (uType === "vendor_staff") {
      const vTenantId = vendorFsToPg.get(d.vendorId) || primaryVendorId;
      const mappedRole =
        roleTitle.toLowerCase().includes("chef")
          ? "vendor_executive_chef"
          : roleTitle.toLowerCase().includes("hr")
            ? "vendor_hr_manager"
            : roleTitle.toLowerCase().includes("qa")
              ? "vendor_qa_officer"
              : roleTitle.toLowerCase().includes("super")
                ? "vendor_site_supervisor"
                : "vendor_kitchen_manager";
      const memId = await ensureMembership(userId, vTenantId, mappedRole, roleTitle, "Kitchen Operations");

      const crewKey = `${vTenantId}:${fullName.toLowerCase()}:${roleTitle}`;
      let crewId = existingCrewMap.get(crewKey);
      if (!crewId) {
        crewId = uuidv7();
        await pg.query(
          `INSERT INTO erp_vendor.vendor_crew (id, tenant_id, full_name, role_title, phone_e164, status)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [crewId, vTenantId, fullName, roleTitle, cleanPhone, String(d.status || "active").toLowerCase() === "active" ? "ACTIVE" : "INACTIVE"]
        );
        existingCrewMap.set(crewKey, crewId);
        vendorCrewSynced++;
      }

      await upsertUnifiedEmp({
        tenantId: vTenantId,
        ecosystemType: "VENDOR",
        userId,
        membershipId: memId,
        employeeCode: `CHK-${String(chkSeq++).padStart(3, "0")}`,
        fullName,
        officialEmail: cleanEmail,
        phoneE164: cleanPhone,
        department: "Kitchen Operations",
        designation: roleTitle,
        workMode: "ONSITE_KITCHEN",
        vendorCrewId: crewId,
        legacyFsId: doc.id,
        status: String(d.status || "active").toLowerCase(),
      });
    } else if (uType === "super_admin") {
      const opMemId = await ensureMembership(userId, opOrgId, "platform_super_admin", "Super Admin", "Executive");
      await ensureMembership(userId, primaryVendorId, "vendor_owner", "Vendor Director", "Executive");
      await upsertUnifiedEmp({
        tenantId: opOrgId,
        ecosystemType: "PLATFORM_OPERATOR",
        userId,
        membershipId: opMemId,
        employeeCode: `INFM-${String(infmSeq++).padStart(3, "0")}`,
        fullName,
        officialEmail: cleanEmail,
        phoneE164: cleanPhone,
        department: "Executive",
        designation: "Super Admin",
        workMode: "OFFICE",
        legacyFsId: doc.id,
      });
    } else if (uType === "company_user" || uType === "employee") {
      const cFsId = d.companyId || (Array.isArray(d.companyIds) ? d.companyIds[0] : null);
      const cTenantId = cFsId ? companyFsToPg.get(cFsId) : null;
      if (cTenantId) {
        const memId = await ensureMembership(
          userId,
          cTenantId,
          uType === "company_user" ? "client_corp_admin" : "client_employee",
          roleTitle,
          d.department || null
        );
        const empEmail = cleanEmail || `${slugify(doc.id, "emp")}@client.local`;
        const empCode = `FS-${doc.id.slice(0, 8)}`;
        const cliIns = await pg.query(
          `INSERT INTO client_meal.client_employees (
             id, tenant_id, user_id, membership_id, employee_code, corporate_email, full_name, lifecycle_status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE')
           ON CONFLICT (tenant_id, employee_code) DO UPDATE SET full_name = EXCLUDED.full_name
           RETURNING id`,
          [uuidv7(), cTenantId, userId, memId, empCode, empEmail, fullName]
        );
        clientEmpSynced++;
        await upsertUnifiedEmp({
          tenantId: cTenantId,
          ecosystemType: "CLIENT",
          userId,
          membershipId: memId,
          employeeCode: empCode,
          fullName,
          officialEmail: empEmail,
          phoneE164: cleanPhone,
          department: d.department || "Corporate",
          designation: roleTitle,
          workMode: "OFFICE",
          clientEmployeeId: cliIns.rows[0].id,
          legacyFsId: doc.id,
        });
      }
    }
  }

  for (const doc of empDocs) {
    const d = doc.data;
    const cTenantId = companyFsToPg.get(d.companyId);
    if (!cTenantId) continue;
    const empEmail = String(d.email || `${slugify(doc.id, "emp")}@client.local`).trim().toLowerCase();
    const empCode = String(d.employeeId || `EMP-${doc.id.slice(0, 8)}`).trim();
    const fullName = String(d.name || empEmail).trim();
    const cliRes = await pg.query(
      `INSERT INTO client_meal.client_employees (
         id, tenant_id, employee_code, corporate_email, full_name, department, lifecycle_status
       ) VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE')
       ON CONFLICT (tenant_id, employee_code) DO UPDATE SET full_name = EXCLUDED.full_name
       RETURNING id`,
      [uuidv7(), cTenantId, empCode, empEmail, fullName, d.department || null]
    );
    clientEmpSynced++;
    await upsertUnifiedEmp({
      tenantId: cTenantId,
      ecosystemType: "CLIENT",
      employeeCode: empCode,
      fullName,
      officialEmail: empEmail,
      department: d.department || "General",
      designation: d.designation || "Employee",
      workMode: "OFFICE",
      clientEmployeeId: cliRes.rows[0].id,
      legacyFsId: doc.id,
    });
  }

    await pg.query("COMMIT");
    console.log("\n=== Firestore (READ-ONLY) -> PostgreSQL Sync Summary ===");
    console.log(`Organizations synced : ${orgsSynced} (vendors: ${vendorDocs.length}, companies: ${companyDocs.length})`);
    console.log(`Buildings synced     : ${locsSynced} (of ${buildingDocs.length} Firestore docs)`);
    console.log(`Ingredients synced   : ${ingsSynced} (of ${ingDocs.length} Firestore docs)`);
    console.log(`Menu Items synced    : ${menuItemsSynced} newly inserted (of ${menuItemDocs.length} Firestore docs)`);
    console.log(`Recipes synced       : ${recipesSynced} (of ${allRecipeDocs.length} Firestore docs)`);
    console.log(`IAM Users synced     : ${usersSynced} newly inserted (of ${userDocs.length} Firestore users)`);
    console.log(`Vendor Crew synced   : ${vendorCrewSynced} newly inserted (Cookhouse vendor_staff)`);
    console.log(`Client Emps synced   : ${clientEmpSynced}`);
    console.log(`Unified People Std   : ${unifiedSynced} standardized HRMS profiles synced`);
    console.log("Firebase Firestore was NOT modified in any way.");
  } catch (txErr) {
    await pg.query("ROLLBACK").catch(() => {});
    throw txErr;
  } finally {
    pg.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[sync] Failed:", err.message);
  process.exit(1);
});
