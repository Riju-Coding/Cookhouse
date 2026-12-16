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

function chunkArray(items, size = 200) {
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

async function readRestDoc(projectId, apiKey, docPath) {
  const qs = new URLSearchParams();
  if (apiKey) qs.set("key", apiKey);
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}?${qs.toString()}`;
  const doc = await fetchJsonWithRetry(url).catch(() => null);
  if (!doc || doc.notFound) return null;
  const data = {};
  for (const [k, val] of Object.entries(doc.fields || {})) {
    data[k] = decodeFsValue(val);
  }
  return data;
}

async function main() {
  loadEnvLocal();
  const dbUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  if (!dbUrl || !projectId) throw new Error("DATABASE_URL and FIREBASE_PROJECT_ID are required");

  const pool = new Pool({ connectionString: dbUrl, max: 4, connectionTimeoutMillis: 20000 });
  const pg = await pool.connect();

  try {
    await pg.query("BEGIN");

    // 1. Employees
    const employees = await readRestCollection(projectId, apiKey, "employees");
    for (const chunk of chunkArray(employees)) {
      await pg.query(
        `INSERT INTO hrms.legacy_employees (
           legacy_fs_id, name, email, company_id, building_id, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[], $8::timestamptz[], $9::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=EXCLUDED.name, email=EXCLUDED.email, company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id,
           status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.name || x.id)),
          chunk.map((x) => String(x.data.email || "")),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    // 2. Attendance records
    const attendance = await readRestCollection(projectId, apiKey, "attendance");
    console.log(`[phase4-sync] attendance: ${attendance.length}`);
    for (const chunk of chunkArray(attendance)) {
      await pg.query(
        `INSERT INTO hrms.legacy_attendance_records (
           legacy_fs_id, user_id, company_id, building_id, cafeteria_id, status, recorded_at, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::timestamptz[], $8::jsonb[], $9::timestamptz[], $10::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           user_id=EXCLUDED.user_id, company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id,
           cafeteria_id=EXCLUDED.cafeteria_id, status=EXCLUDED.status, recorded_at=EXCLUDED.recorded_at,
           payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => (x.data.userId ? String(x.data.userId) : null)),
          chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
          chunk.map((x) => (x.data.buildingId ? String(x.data.buildingId) : null)),
          chunk.map((x) => (x.data.cafeteriaId ? String(x.data.cafeteriaId) : null)),
          chunk.map((x) => String(x.data.status || "")),
          chunk.map((x) => toIsoOrNow(x.data.timestamp || x.data.createdAt)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt || x.data.timestamp)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.timestamp)),
        ]
      );
    }

    // 3. Attendance sessions
    const sessions = await readRestCollection(projectId, apiKey, "attendance_sessions");
    console.log(`[phase4-sync] attendance_sessions: ${sessions.length}`);
    for (const chunk of chunkArray(sessions, 100)) {
      await pg.query(
        `INSERT INTO hrms.legacy_attendance_sessions (
           legacy_fs_id, user_id, company_id, session_date, current_state, status, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[], $8::timestamptz[], $9::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           user_id=EXCLUDED.user_id, company_id=EXCLUDED.company_id, session_date=EXCLUDED.session_date,
           current_state=EXCLUDED.current_state, status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.userId || "")),
          chunk.map((x) => String(x.data.companyId || "")),
          chunk.map((x) => String(x.data.date || "")),
          chunk.map((x) => String(x.data.currentState || "SHIFT_NOT_STARTED")),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt || x.data.shiftStartedAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt || x.data.stateChangedAt)),
        ]
      );
    }

    // 4. Attendance policies & global shifts & visit logs
    const policies = await readRestCollection(projectId, apiKey, "attendance_policies");
    for (const chunk of chunkArray(policies)) {
      await pg.query(
        `INSERT INTO hrms.legacy_attendance_policies (legacy_fs_id, company_id, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::jsonb[], $4::timestamptz[], $5::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET company_id=EXCLUDED.company_id, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.companyId || "")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const shifts = await readRestCollection(projectId, apiKey, "global_shifts");
    for (const chunk of chunkArray(shifts)) {
      await pg.query(
        `INSERT INTO hrms.legacy_global_shifts (legacy_fs_id, name, start_time, end_time, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::timestamptz[], $7::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET name=EXCLUDED.name, start_time=EXCLUDED.start_time, end_time=EXCLUDED.end_time, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.name || x.id)),
          chunk.map((x) => String(x.data.startTime || "")),
          chunk.map((x) => String(x.data.endTime || "")),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.createdAt)),
          chunk.map((x) => toIsoOrNow(x.data.updatedAt)),
        ]
      );
    }

    const visits = await readRestCollection(projectId, apiKey, "visit_logs");
    for (const chunk of chunkArray(visits)) {
      await pg.query(
        `INSERT INTO hrms.legacy_visit_logs (legacy_fs_id, kam_id, company_id, visited_at, payload, created_at, updated_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::jsonb[], $6::timestamptz[], $7::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET kam_id=EXCLUDED.kam_id, company_id=EXCLUDED.company_id, visited_at=EXCLUDED.visited_at, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.kamId || "")),
          chunk.map((x) => String(x.data.companyId || "")),
          chunk.map((x) => toIsoOrNow(x.data.timestamp)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.timestamp)),
          chunk.map((x) => toIsoOrNow(x.data.timestamp)),
        ]
      );
    }

    // 5. Login sessions + subcollections (activity_logs, screenshots)
    const loginSessions = await readRestCollection(projectId, apiKey, "login_sessions");
    console.log(`[phase4-sync] login_sessions: ${loginSessions.length}`);
    for (const chunk of chunkArray(loginSessions, 100)) {
      await pg.query(
        `INSERT INTO core_iam.legacy_login_sessions (
           legacy_fs_id, user_id, status, login_at, logout_at, last_heartbeat, payload, created_at, updated_at
         ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[], $6::timestamptz[], $7::jsonb[], $8::timestamptz[], $9::timestamptz[])
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           user_id=EXCLUDED.user_id, status=EXCLUDED.status, login_at=EXCLUDED.login_at,
           logout_at=EXCLUDED.logout_at, last_heartbeat=EXCLUDED.last_heartbeat, payload=EXCLUDED.payload, updated_at=EXCLUDED.updated_at`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => String(x.data.userId || "")),
          chunk.map((x) => String(x.data.status || "active")),
          chunk.map((x) => toIsoOrNow(x.data.loginAt)),
          chunk.map((x) => toIsoOrNull(x.data.logoutAt)),
          chunk.map((x) => toIsoOrNow(x.data.lastHeartbeat || x.data.loginAt)),
          chunk.map((x) => JSON.stringify(x.data)),
          chunk.map((x) => toIsoOrNow(x.data.loginAt)),
          chunk.map((x) => toIsoOrNow(x.data.lastHeartbeat || x.data.loginAt)),
        ]
      );
    }

    // Commit main Phase 4 tables first before streaming large screenshot subcollections
    await pg.query("COMMIT");

    let subLogCount = 0;
    for (const sessBatch of chunkArray(loginSessions, 8)) {
      const batchResults = await Promise.all(
        sessBatch.map(async (sess) => {
          const [actDocs, scrDocs] = await Promise.all([
            readRestCollection(projectId, apiKey, `login_sessions/${sess.id}/activity_logs`, 200),
            readRestCollection(projectId, apiKey, `login_sessions/${sess.id}/screenshots`, 15),
          ]);
          return [
            ...actDocs.map((d) => ({ sessionId: sess.id, subType: "activity_logs", doc: d })),
            ...scrDocs.map((d) => ({ sessionId: sess.id, subType: "screenshots", doc: d })),
          ];
        })
      );
      const batchRows = batchResults.flat();
      if (batchRows.length > 0) {
        subLogCount += batchRows.length;
        for (const chunk of chunkArray(batchRows, 50)) {
          await pg.query(
            `INSERT INTO core_iam.legacy_login_session_logs (
               session_id, log_type, legacy_fs_id, server_time, payload, created_at
             ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::jsonb[], $6::timestamptz[])
             ON CONFLICT (session_id, log_type, legacy_fs_id) DO UPDATE SET
               server_time=EXCLUDED.server_time, payload=EXCLUDED.payload`,
            [
              chunk.map((x) => x.sessionId),
              chunk.map((x) => x.subType),
              chunk.map((x) => x.doc.id),
              chunk.map((x) => toIsoOrNow(x.doc.data.serverTime || x.doc.data.timestamp)),
              chunk.map((x) => JSON.stringify(x.doc.data)),
              chunk.map((x) => toIsoOrNow(x.doc.data.serverTime || x.doc.data.timestamp)),
            ]
          );
        }
      }
    }
    console.log(`[phase4-sync] login_session subcollection rows: ${subLogCount}`);

    await pg.query("BEGIN");

    // 6. Email logs & attendance SMTP settings
    for (const logType of ["attendanceEmailLogs", "feedbackEmailLogs"]) {
      const logs = await readRestCollection(projectId, apiKey, logType);
      for (const chunk of chunkArray(logs)) {
        await pg.query(
          `INSERT INTO core_platform.legacy_email_logs (
             log_type, legacy_fs_id, logged_at, status, company_id, payload, created_at
           ) SELECT * FROM UNNEST($1::text[], $2::text[], $3::timestamptz[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[])
           ON CONFLICT (log_type, legacy_fs_id) DO UPDATE SET
             logged_at=EXCLUDED.logged_at, status=EXCLUDED.status, company_id=EXCLUDED.company_id, payload=EXCLUDED.payload`,
          [
            chunk.map(() => logType),
            chunk.map((x) => x.id),
            chunk.map((x) => toIsoOrNow(x.data.timestamp)),
            chunk.map((x) => String(x.data.status || "success")),
            chunk.map((x) => (x.data.companyId ? String(x.data.companyId) : null)),
            chunk.map((x) => JSON.stringify(x.data)),
            chunk.map((x) => toIsoOrNow(x.data.timestamp)),
          ]
        );
      }
    }

    const attSettings = await readRestDoc(projectId, apiKey, "settings/attendance_email_settings");
    if (attSettings) {
      await pg.query(
        `INSERT INTO core_platform.legacy_settings (setting_key, payload, updated_at)
         VALUES ('attendance_email_settings', $1::jsonb, now())
         ON CONFLICT (setting_key) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()`,
        [JSON.stringify(attSettings)]
      );
    }

    await pg.query("COMMIT");

    const counts = await pg.query(`
      SELECT
        (SELECT count(*)::int FROM hrms.legacy_employees) AS employees,
        (SELECT count(*)::int FROM hrms.legacy_attendance_records) AS attendance,
        (SELECT count(*)::int FROM hrms.legacy_attendance_sessions) AS attendance_sessions,
        (SELECT count(*)::int FROM hrms.legacy_attendance_policies) AS attendance_policies,
        (SELECT count(*)::int FROM hrms.legacy_global_shifts) AS global_shifts,
        (SELECT count(*)::int FROM hrms.legacy_visit_logs) AS visit_logs,
        (SELECT count(*)::int FROM core_iam.legacy_login_sessions) AS login_sessions,
        (SELECT count(*)::int FROM core_iam.legacy_login_session_logs) AS login_session_logs,
        (SELECT count(*)::int FROM core_platform.legacy_email_logs WHERE log_type='attendanceEmailLogs') AS attendance_email_logs,
        (SELECT count(*)::int FROM core_platform.legacy_email_logs WHERE log_type='feedbackEmailLogs') AS feedback_email_logs,
        (SELECT count(*)::int FROM core_platform.legacy_settings) AS settings
    `);
    console.log("[phase4-sync] Cloud SQL verified counts:", counts.rows[0]);
  } catch (err) {
    await pg.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    pg.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[phase4-sync] Failed:", err);
  process.exit(1);
});
