import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";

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

function toIsoOrNow(val) {
  if (!val) return new Date().toISOString();
  if (typeof val === "string") {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof val?.seconds === "number") return new Date(val.seconds * 1000).toISOString();
  return new Date().toISOString();
}

function toIsoOrNull(val) {
  if (!val) return null;
  if (typeof val === "string") {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof val?.seconds === "number") return new Date(val.seconds * 1000).toISOString();
  return null;
}

function chunkArray(items, size = 150) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function fetchJsonWithRetry(url, retries = 4) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(45000) });
      if (!res.ok) {
        if (res.status === 404) return { notFound: true };
        const body = await res.text();
        throw new Error(`Firestore REST HTTP ${res.status}: ${body.slice(0, 200)}`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw lastErr;
}

async function readRestCollection(projectId, apiKey, collectionPath, pageSize = 200) {
  const out = [];
  let pageToken = "";
  const encodedPath = collectionPath
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
  for (;;) {
    const qs = new URLSearchParams({ pageSize: String(pageSize) });
    if (apiKey) qs.set("key", apiKey);
    if (pageToken) qs.set("pageToken", pageToken);
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${encodedPath}?${qs.toString()}`;
    const json = await fetchJsonWithRetry(url);
    if (json?.notFound) return [];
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
}

async function main() {
  loadEnvLocal();
  const dbUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  if (!dbUrl || !projectId) {
    throw new Error("Missing DATABASE_URL or FIREBASE_PROJECT_ID in environment");
  }

  const pool = new Pool({ connectionString: dbUrl });
  const pg = await pool.connect();

  try {
    const [
      complianceForms,
      complianceSubForms,
      complianceTemplates,
      complianceTemplateFields,
      complianceRecords,
      vendorComplianceTemplates,
      vehicles,
      tickets,
      ticketComments,
      systemTasks,
      reminders,
      rewards,
      userRewardStats,
      liveNotifications,
      techRounds,
      techCandidates,
      aiTrainingProfiles,
      aiTrainingLogs,
    ] = await Promise.all([
      readRestCollection(projectId, apiKey, "complianceForms"),
      readRestCollection(projectId, apiKey, "complianceSubForms"),
      readRestCollection(projectId, apiKey, "complianceTemplates"),
      readRestCollection(projectId, apiKey, "complianceTemplateFields"),
      readRestCollection(projectId, apiKey, "complianceRecords", 100),
      readRestCollection(projectId, apiKey, "vendorComplianceTemplates"),
      readRestCollection(projectId, apiKey, "vehicles"),
      readRestCollection(projectId, apiKey, "tickets"),
      readRestCollection(projectId, apiKey, "ticket_comments"),
      readRestCollection(projectId, apiKey, "system_tasks"),
      readRestCollection(projectId, apiKey, "reminders"),
      readRestCollection(projectId, apiKey, "rewards"),
      readRestCollection(projectId, apiKey, "user_reward_stats"),
      readRestCollection(projectId, apiKey, "live_notifications"),
      readRestCollection(projectId, apiKey, "techRounds"),
      readRestCollection(projectId, apiKey, "techCandidates"),
      readRestCollection(projectId, apiKey, "aiTrainingProfiles"),
      readRestCollection(projectId, apiKey, "aiTrainingLogs"),
    ]);

    await pg.query("BEGIN");

    // 1. Compliances & Fleet
    for (const chunk of chunkArray(complianceForms)) {
      await pg.query(
        `INSERT INTO itam_grc.legacy_compliance_forms
           (legacy_fs_id, name, vendor_id, company_id, building_id, status, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[], $8::timestamptz[], $9::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=EXCLUDED.name, vendor_id=EXCLUDED.vendor_id, company_id=EXCLUDED.company_id,
           building_id=EXCLUDED.building_id, status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.name || "")),
          chunk.map((x) => String(x.data.vendorId || "")),
          chunk.map((x) => String(x.data.companyId || "")),
          chunk.map((x) => String(x.data.buildingId || "")),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(complianceSubForms)) {
      await pg.query(
        `INSERT INTO itam_grc.legacy_compliance_sub_forms
           (legacy_fs_id, form_id, sort_order, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::int[], $4::jsonb[], $5::timestamptz[], $6::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           form_id=EXCLUDED.form_id, sort_order=EXCLUDED.sort_order, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.formId || "")),
          chunk.map((x) => Math.trunc(Number(x.data.order) || 0)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(complianceTemplates)) {
      await pg.query(
        `INSERT INTO itam_grc.legacy_compliance_templates
           (legacy_fs_id, name, template_type, vendor_id, status, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[], $8::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=EXCLUDED.name, template_type=EXCLUDED.template_type, vendor_id=EXCLUDED.vendor_id,
           status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.name || "")),
          chunk.map((x) => String(x.data.type || "")),
          chunk.map((x) => String(x.data.vendorId || "")),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(complianceTemplateFields)) {
      await pg.query(
        `INSERT INTO itam_grc.legacy_compliance_template_fields
           (legacy_fs_id, template_id, sort_order, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::int[], $4::jsonb[], $5::timestamptz[], $6::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           template_id=EXCLUDED.template_id, sort_order=EXCLUDED.sort_order, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.templateId || "")),
          chunk.map((x) => Math.trunc(Number(x.data.order) || 0)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(complianceRecords, 100)) {
      await pg.query(
        `INSERT INTO itam_grc.legacy_compliance_records
           (legacy_fs_id, vendor_id, company_id, building_id, template_id, record_date, status, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::jsonb[], $9::timestamptz[], $10::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=EXCLUDED.vendor_id, company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id,
           template_id=EXCLUDED.template_id, record_date=EXCLUDED.record_date, status=EXCLUDED.status,
           payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.vendorId || "")),
          chunk.map((x) => String(x.data.companyId || "")),
          chunk.map((x) => String(x.data.buildingId || "")),
          chunk.map((x) => String(x.data.templateId || x.data.formId || "")),
          chunk.map((x) => String(x.data.date || "")),
          chunk.map((x) => String(x.data.status || "submitted")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(vendorComplianceTemplates)) {
      await pg.query(
        `INSERT INTO itam_grc.legacy_vendor_compliance_templates
           (legacy_fs_id, vendor_id, category, status, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::timestamptz[], $7::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=EXCLUDED.vendor_id, category=EXCLUDED.category, status=EXCLUDED.status,
           payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.vendorId || "")),
          chunk.map((x) => String(x.data.category || "")),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(vehicles)) {
      await pg.query(
        `INSERT INTO itam_grc.legacy_vehicles
           (legacy_fs_id, vehicle_number, vendor_id, status, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::timestamptz[], $7::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vehicle_number=EXCLUDED.vehicle_number, vendor_id=EXCLUDED.vendor_id, status=EXCLUDED.status,
           payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.vehicleNumber || "")),
          chunk.map((x) => String(x.data.vendorId || "")),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    // 2. Tickets & Comments
    for (const chunk of chunkArray(tickets)) {
      await pg.query(
        `INSERT INTO itsm.legacy_tickets
           (legacy_fs_id, company_id, assignee_id, creator_id, status, priority, category, sla_breach_at, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::timestamptz[], $9::jsonb[], $10::timestamptz[], $11::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           company_id=EXCLUDED.company_id, assignee_id=EXCLUDED.assignee_id, creator_id=EXCLUDED.creator_id,
           status=EXCLUDED.status, priority=EXCLUDED.priority, category=EXCLUDED.category,
           sla_breach_at=EXCLUDED.sla_breach_at, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.companyId || "")),
          chunk.map((x) => (x.data.assigneeId ? String(x.data.assigneeId) : null)),
          chunk.map((x) => String(x.data.creatorId || "")),
          chunk.map((x) => String(x.data.status || "Open")),
          chunk.map((x) => String(x.data.priority || "Medium")),
          chunk.map((x) => (x.data.category ? String(x.data.category) : null)),
          chunk.map((x) => toIsoOrNull(x.data.slaBreachAt)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(ticketComments)) {
      await pg.query(
        `INSERT INTO itsm.legacy_ticket_comments
           (legacy_fs_id, ticket_id, user_id, commented_at, payload, created_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::jsonb[], $6::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           ticket_id=EXCLUDED.ticket_id, user_id=EXCLUDED.user_id,
           commented_at=EXCLUDED.commented_at, payload=EXCLUDED.payload`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.ticketId || "")),
          chunk.map((x) => String(x.data.userId || "")),
          chunk.map((x) => toIsoOrNow(x.data.timestamp)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.timestamp)),
        ]
      );
    }

    // 3. System Tasks, Reminders & Rewards
    for (const chunk of chunkArray(systemTasks)) {
      await pg.query(
        `INSERT INTO projects.legacy_system_tasks
           (legacy_fs_id, assignee_id, creator_id, status, priority, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[], $8::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           assignee_id=EXCLUDED.assignee_id, creator_id=EXCLUDED.creator_id,
           status=EXCLUDED.status, priority=EXCLUDED.priority, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.assigneeId || "")),
          chunk.map((x) => String(x.data.creatorId || "")),
          chunk.map((x) => String(x.data.status || "To Do")),
          chunk.map((x) => String(x.data.priority || "Medium")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(reminders)) {
      await pg.query(
        `INSERT INTO projects.legacy_reminders
           (legacy_fs_id, user_id, completed, due_at, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::boolean[], $4::timestamptz[], $5::jsonb[], $6::timestamptz[], $7::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           user_id=EXCLUDED.user_id, completed=EXCLUDED.completed, due_at=EXCLUDED.due_at,
           payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.userId || "")),
          chunk.map((x) => Boolean(x.data.completed)),
          chunk.map((x) => toIsoOrNow(x.data.dueDate)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(rewards)) {
      await pg.query(
        `INSERT INTO projects.legacy_rewards
           (legacy_fs_id, kam_id, manager_id, ticket_id, points, rewarded_at, payload, created_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::timestamptz[], $7::jsonb[], $8::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           kam_id=EXCLUDED.kam_id, manager_id=EXCLUDED.manager_id, ticket_id=EXCLUDED.ticket_id,
           points=EXCLUDED.points, rewarded_at=EXCLUDED.rewarded_at, payload=EXCLUDED.payload`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.kamId || "")),
          chunk.map((x) => String(x.data.managerId || "")),
          chunk.map((x) => (x.data.ticketId ? String(x.data.ticketId) : null)),
          chunk.map((x) => Math.trunc(Number(x.data.points) || 0)),
          chunk.map((x) => toIsoOrNow(x.data.timestamp)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.timestamp)),
        ]
      );
    }

    for (const chunk of chunkArray(userRewardStats)) {
      await pg.query(
        `INSERT INTO projects.legacy_user_reward_stats (kam_id, kam_name, total_points, badges, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::int[], $4::jsonb[], $5::timestamptz[])
         ON CONFLICT (kam_id) DO UPDATE SET
           kam_name=EXCLUDED.kam_name, total_points=EXCLUDED.total_points, badges=EXCLUDED.badges, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.kamName || "")),
          chunk.map((x) => Math.trunc(Number(x.data.totalPoints) || 0)),
          chunk.map((x) => JSON.stringify(x.data.badges || {})),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    // 4. Recruitment, Notifications & AI Training
    for (const chunk of chunkArray(techRounds)) {
      await pg.query(
        `INSERT INTO hrms.legacy_tech_rounds
           (legacy_fs_id, title, round_type, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::jsonb[], $5::timestamptz[], $6::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           title=EXCLUDED.title, round_type=EXCLUDED.round_type, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.title || x.data.name || "")),
          chunk.map((x) => String(x.data.type || x.data.roundType || "")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(techCandidates)) {
      await pg.query(
        `INSERT INTO hrms.legacy_tech_candidates
           (legacy_fs_id, email, round_id, status, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::timestamptz[], $7::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           email=EXCLUDED.email, round_id=EXCLUDED.round_id, status=EXCLUDED.status,
           payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.email || "")),
          chunk.map((x) => String(x.data.roundId || "")),
          chunk.map((x) => String(x.data.status || "pending")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(liveNotifications)) {
      await pg.query(
        `INSERT INTO core_platform.legacy_live_notifications
           (legacy_fs_id, company_id, ticket_id, notif_type, payload, created_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           company_id=EXCLUDED.company_id, ticket_id=EXCLUDED.ticket_id, notif_type=EXCLUDED.notif_type, payload=EXCLUDED.payload`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.companyId || "")),
          chunk.map((x) => String(x.data.ticketId || "")),
          chunk.map((x) => String(x.data.type || "feedback_ticket")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
        ]
      );
    }

    for (const chunk of chunkArray(aiTrainingProfiles)) {
      await pg.query(
        `INSERT INTO core_platform.legacy_ai_training_profiles
           (legacy_fs_id, service_id, sub_service_id, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::jsonb[], $5::timestamptz[], $6::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           service_id=EXCLUDED.service_id, sub_service_id=EXCLUDED.sub_service_id, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.serviceId || "")),
          chunk.map((x) => String(x.data.subServiceId || "")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt || x.data.updatedAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    for (const chunk of chunkArray(aiTrainingLogs)) {
      await pg.query(
        `INSERT INTO core_platform.legacy_ai_training_logs
           (legacy_fs_id, service_id, sub_service_id, logged_at, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::jsonb[], $6::timestamptz[], $7::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           service_id=EXCLUDED.service_id, sub_service_id=EXCLUDED.sub_service_id, logged_at=EXCLUDED.logged_at,
           payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.serviceId || "")),
          chunk.map((x) => String(x.data.subServiceId || "")),
          chunk.map((x) => toIsoOrNow(x.data.timestamp || x.data.createdAt)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.timestamp || x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.timestamp)),
        ]
      );
    }

    await pg.query("COMMIT");

    const counts = await pg.query(`
      SELECT
        (SELECT count(*)::int FROM itam_grc.legacy_compliance_forms) AS compliance_forms,
        (SELECT count(*)::int FROM itam_grc.legacy_compliance_sub_forms) AS compliance_sub_forms,
        (SELECT count(*)::int FROM itam_grc.legacy_compliance_templates) AS compliance_templates,
        (SELECT count(*)::int FROM itam_grc.legacy_compliance_template_fields) AS compliance_template_fields,
        (SELECT count(*)::int FROM itam_grc.legacy_compliance_records) AS compliance_records,
        (SELECT count(*)::int FROM itam_grc.legacy_vendor_compliance_templates) AS vendor_compliance_templates,
        (SELECT count(*)::int FROM itam_grc.legacy_vehicles) AS vehicles,
        (SELECT count(*)::int FROM itsm.legacy_tickets) AS tickets,
        (SELECT count(*)::int FROM itsm.legacy_ticket_comments) AS ticket_comments,
        (SELECT count(*)::int FROM projects.legacy_system_tasks) AS system_tasks,
        (SELECT count(*)::int FROM projects.legacy_reminders) AS reminders,
        (SELECT count(*)::int FROM projects.legacy_rewards) AS rewards,
        (SELECT count(*)::int FROM projects.legacy_user_reward_stats) AS user_reward_stats,
        (SELECT count(*)::int FROM core_platform.legacy_live_notifications) AS live_notifications,
        (SELECT count(*)::int FROM hrms.legacy_tech_rounds) AS tech_rounds,
        (SELECT count(*)::int FROM hrms.legacy_tech_candidates) AS tech_candidates,
        (SELECT count(*)::int FROM core_platform.legacy_ai_training_profiles) AS ai_training_profiles,
        (SELECT count(*)::int FROM core_platform.legacy_ai_training_logs) AS ai_training_logs
    `);
    console.log("[phase5-sync] Cloud SQL verified counts:", counts.rows[0]);
  } catch (err) {
    await pg.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    pg.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[phase5-sync] Failed:", err);
  process.exit(1);
});
