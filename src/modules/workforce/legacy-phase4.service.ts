import type { SqlClient } from "@/src/core/db/types";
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
const withSystemTx = createTrackedSystemTx("phase4");

export const PHASE4_COLLECTIONS = new Set([
  "employees",
  "attendance",
  "attendance_sessions",
  "attendance_policies",
  "global_shifts",
  "visit_logs",
  "login_sessions",
  "attendanceEmailLogs",
  "feedbackEmailLogs",
  "settings",
] as const);

export type Phase4Collection =
  | "employees"
  | "attendance"
  | "attendance_sessions"
  | "attendance_policies"
  | "global_shifts"
  | "visit_logs"
  | "login_sessions"
  | "attendanceEmailLogs"
  | "feedbackEmailLogs"
  | "settings";

export type LoginSessionLogType = "activity_logs" | "screenshots";

export function assertPhase4Collection(col: string): Phase4Collection {
  if (!PHASE4_COLLECTIONS.has(col as Phase4Collection)) {
    throw new ValidationError(`Unsupported Phase 4 collection: ${col}`);
  }
  return col as Phase4Collection;
}

export function assertLoginSessionLogType(logType: string): LoginSessionLogType {
  if (logType !== "activity_logs" && logType !== "screenshots") {
    throw new ValidationError(`Unsupported login_session log type: ${logType}`);
  }
  return logType;
}

function isAdminOrVendor(caller: LegacyCallerContext): boolean {
  return Boolean(
    caller.isSuperAdmin ||
      caller.isAdminManager ||
      caller.userType === "super_admin" ||
      caller.userType === "vendor_staff"
  );
}

const ADMIN_ONLY_READ_COLS = new Set<Phase4Collection>([
  "attendanceEmailLogs",
  "feedbackEmailLogs",
  "settings",
]);

const EMPLOYEE_SHARED_READ_COLS = new Set<Phase4Collection>([
  "global_shifts",
  "attendance_policies",
]);

const SELF_SCOPED_COLS = new Set<Phase4Collection>([
  "attendance",
  "attendance_sessions",
  "login_sessions",
]);

function assertPhase4ReadCollectionAccess(
  caller: LegacyCallerContext,
  col: Phase4Collection
): void {
  if (isAdminOrVendor(caller)) return;
  if (ADMIN_ONLY_READ_COLS.has(col)) {
    throw new ForbiddenError("Admin or Vendor permissions are required for this collection.");
  }
  if (caller.userType === "company_user") return;
  if (EMPLOYEE_SHARED_READ_COLS.has(col) || SELF_SCOPED_COLS.has(col)) return;
  throw new ForbiddenError("Insufficient permissions to read this workforce resource.");
}

function assertPhase4WriteCollectionAccess(
  caller: LegacyCallerContext,
  col: Phase4Collection,
  op: "create" | "set" | "update" | "delete",
  data?: Record<string, unknown>,
  existingRowUserId?: string
): void {
  if (isAdminOrVendor(caller)) return;

  if (SELF_SCOPED_COLS.has(col) && op !== "delete") {
    const incomingUid = typeof data?.userId === "string" ? data.userId.trim() : "";
    if (op === "create") {
      if (incomingUid && incomingUid !== caller.legacyUserId) {
        throw new ForbiddenError("Cannot create records for another user.");
      }
      return;
    }
    if (existingRowUserId && existingRowUserId !== caller.legacyUserId) {
      throw new ForbiddenError("Cannot modify records belonging to another user.");
    }
    if (incomingUid && incomingUid !== caller.legacyUserId) {
      throw new ForbiddenError("Cannot reassign record to another user.");
    }
    return;
  }

  throw new ForbiddenError("Vendor or Admin permissions are required for this operation.");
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

function toTimestampIso(val: unknown, fallback?: string): string {
  if (!val) return fallback ?? new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof (val as any)?.toDate === "function") {
    return (val as any).toDate().toISOString();
  }
  if (typeof (val as any)?.seconds === "number") {
    return new Date((val as any).seconds * 1000).toISOString();
  }
  return fallback ?? new Date().toISOString();
}

function toTimestampIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof (val as any)?.toDate === "function") {
    return (val as any).toDate().toISOString();
  }
  if (typeof (val as any)?.seconds === "number") {
    return new Date((val as any).seconds * 1000).toISOString();
  }
  return null;
}

function sanitizeJsonSafe(val: unknown): any {
  if (val === undefined) return undefined;
  if (val === null || typeof val !== "object") return val;
  if (val instanceof Date) return val.toISOString();
  if (typeof (val as any)?.toDate === "function") return (val as any).toDate().toISOString();
  if (typeof (val as any)?.seconds === "number" && Object.keys(val).length <= 2) {
    return new Date((val as any).seconds * 1000).toISOString();
  }
  if ((val as any)?._methodName === "serverTimestamp" || (val as any)?.constructor?.name === "FieldValue") {
    return new Date().toISOString();
  }
  if (Array.isArray(val)) {
    return val.map(sanitizeJsonSafe).filter((v) => v !== undefined);
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(val)) {
    if (v === undefined) continue;
    const cleaned = sanitizeJsonSafe(v);
    if (cleaned !== undefined) out[k] = cleaned;
  }
  return out;
}

// ─── Row Mappers ─────────────────────────────────────────────────────────────

function mapStandardRow(r: any): Record<string, any> {
  return {
    ...(r.payload || {}),
    id: r.legacy_fs_id ?? r.setting_key,
    createdAt: iso(r.created_at) ?? r.payload?.createdAt,
    updatedAt: iso(r.updated_at) ?? r.payload?.updatedAt,
  };
}

function mapAttendanceRow(r: any): Record<string, any> {
  const p = r.payload || {};
  return {
    ...p,
    id: r.legacy_fs_id,
    userId: p.userId ?? r.user_id ?? undefined,
    companyId: p.companyId ?? r.company_id ?? undefined,
    buildingId: p.buildingId ?? r.building_id ?? undefined,
    cafeteriaId: p.cafeteriaId ?? r.cafeteria_id ?? undefined,
    status: p.status ?? r.status ?? "",
    timestamp: p.timestamp ?? iso(r.recorded_at),
    createdAt: iso(r.created_at) ?? p.createdAt,
    updatedAt: iso(r.updated_at) ?? p.updatedAt,
  };
}

function mapLoginSessionRow(r: any): Record<string, any> {
  const p = r.payload || {};
  return {
    ...p,
    id: r.legacy_fs_id,
    userId: p.userId ?? r.user_id ?? "",
    status: r.status ?? p.status ?? "active",
    loginAt: iso(r.login_at) ?? p.loginAt,
    logoutAt: r.logout_at ? iso(r.logout_at) : (p.logoutAt ?? null),
    lastHeartbeat: iso(r.last_heartbeat) ?? p.lastHeartbeat,
    createdAt: iso(r.created_at) ?? p.createdAt,
    updatedAt: iso(r.updated_at) ?? p.updatedAt,
  };
}

function mapLoginSessionLogRow(r: any): Record<string, any> {
  const p = r.payload || {};
  const ts = iso(r.server_time) ?? p.serverTime ?? p.serverTimestamp;
  return {
    ...p,
    id: r.legacy_fs_id,
    sessionId: r.session_id,
    logType: r.log_type,
    serverTime: ts,
    serverTimestamp: ts,
    createdAt: iso(r.created_at) ?? p.createdAt,
  };
}

// ─── Internal SQL Helpers ─────────────────────────────────────────────────────

async function getAllInTx(
  client: SqlClient,
  col: Phase4Collection,
  opts?: { userIdFilter?: string | null; limit?: number; sinceIso?: string; untilIso?: string }
): Promise<Array<Record<string, any>>> {
  const limitClause = opts?.limit && opts.limit > 0 ? ` LIMIT ${Math.min(Math.floor(opts.limit), 2000)}` : "";

  switch (col) {
    case "employees": {
      const res = await client.query(`SELECT * FROM hrms.legacy_employees ORDER BY created_at DESC${limitClause}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "attendance": {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (opts?.userIdFilter) {
        params.push(opts.userIdFilter);
        clauses.push(`user_id = $${params.length}`);
      }
      if (opts?.sinceIso) {
        params.push(opts.sinceIso);
        clauses.push(`recorded_at >= $${params.length}::timestamptz`);
      }
      if (opts?.untilIso) {
        params.push(opts.untilIso);
        clauses.push(`recorded_at <= $${params.length}::timestamptz`);
      }
      const whereSql = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
      const res = await client.query(
        `SELECT * FROM hrms.legacy_attendance_records${whereSql} ORDER BY recorded_at DESC${limitClause}`,
        params
      );
      return (res.rows as any[]).map(mapAttendanceRow);
    }
    case "attendance_sessions": {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (opts?.userIdFilter) {
        params.push(opts.userIdFilter);
        clauses.push(`user_id = $${params.length}`);
      }
      const whereSql = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
      const res = await client.query(
        `SELECT * FROM hrms.legacy_attendance_sessions${whereSql} ORDER BY session_date DESC, created_at DESC${limitClause}`,
        params
      );
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "attendance_policies": {
      const res = await client.query(`SELECT * FROM hrms.legacy_attendance_policies ORDER BY created_at DESC${limitClause}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "global_shifts": {
      const res = await client.query(`SELECT * FROM hrms.legacy_global_shifts ORDER BY start_time ASC, created_at ASC${limitClause}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "visit_logs": {
      const res = await client.query(`SELECT * FROM hrms.legacy_visit_logs ORDER BY visited_at DESC, created_at DESC${limitClause}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "login_sessions": {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (opts?.userIdFilter) {
        params.push(opts.userIdFilter);
        clauses.push(`user_id = $${params.length}`);
      }
      const whereSql = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
      const res = await client.query(
        `SELECT * FROM core_iam.legacy_login_sessions${whereSql} ORDER BY login_at DESC${limitClause}`,
        params
      );
      return (res.rows as any[]).map(mapLoginSessionRow);
    }
    case "attendanceEmailLogs":
    case "feedbackEmailLogs": {
      const res = await client.query(
        `SELECT * FROM core_platform.legacy_email_logs WHERE log_type = $1 ORDER BY logged_at DESC${limitClause}`,
        [col]
      );
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "settings": {
      const res = await client.query(`SELECT * FROM core_platform.legacy_settings ORDER BY updated_at DESC${limitClause}`);
      return (res.rows as any[]).map((r) => ({
        ...(r.payload || {}),
        id: r.setting_key,
        updatedAt: iso(r.updated_at),
      }));
    }
  }
}

async function getOneInTx(
  client: SqlClient,
  col: Phase4Collection,
  id: string
): Promise<Record<string, any> | null> {
  switch (col) {
    case "employees": {
      const res = await client.query("SELECT * FROM hrms.legacy_employees WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "attendance": {
      const res = await client.query("SELECT * FROM hrms.legacy_attendance_records WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapAttendanceRow(res.rows[0]) : null;
    }
    case "attendance_sessions": {
      const res = await client.query("SELECT * FROM hrms.legacy_attendance_sessions WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "attendance_policies": {
      const res = await client.query("SELECT * FROM hrms.legacy_attendance_policies WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "global_shifts": {
      const res = await client.query("SELECT * FROM hrms.legacy_global_shifts WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "visit_logs": {
      const res = await client.query("SELECT * FROM hrms.legacy_visit_logs WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "login_sessions": {
      const res = await client.query("SELECT * FROM core_iam.legacy_login_sessions WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapLoginSessionRow(res.rows[0]) : null;
    }
    case "attendanceEmailLogs":
    case "feedbackEmailLogs": {
      const res = await client.query(
        "SELECT * FROM core_platform.legacy_email_logs WHERE log_type = $1 AND legacy_fs_id = $2",
        [col, id]
      );
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "settings": {
      const res = await client.query("SELECT * FROM core_platform.legacy_settings WHERE setting_key = $1", [id]);
      return res.rows[0]
        ? {
            ...((res.rows[0] as any).payload || {}),
            id: (res.rows[0] as any).setting_key,
            updatedAt: iso((res.rows[0] as any).updated_at),
          }
        : null;
    }
  }
}

async function upsertInTx(
  client: SqlClient,
  col: Phase4Collection,
  id: string,
  incoming: Record<string, unknown>,
  merge: boolean
): Promise<Record<string, any>> {
  noteLegacyWrite(client, col);
  const sanitized = sanitizeJsonSafe(stripMeta(incoming)) || {};
  const existing = merge ? await getOneInTx(client, col, id) : null;
  const payload = merge && existing ? { ...stripMeta(existing), ...sanitized } : sanitized;
  const nowIso = new Date().toISOString();

  switch (col) {
    case "employees": {
      await client.query(
        `INSERT INTO hrms.legacy_employees
           (legacy_fs_id, name, email, company_id, building_id, status, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name = EXCLUDED.name,
           email = EXCLUDED.email,
           company_id = EXCLUDED.company_id,
           building_id = EXCLUDED.building_id,
           status = EXCLUDED.status,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          id,
          String(payload.name || ""),
          String(payload.email || ""),
          payload.companyId || null,
          payload.buildingId || null,
          String(payload.status || "active"),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "attendance": {
      const recordedAt = toTimestampIso(payload.timestamp || payload.createdAt, nowIso);
      const nextPayload = { ...payload, timestamp: payload.timestamp ?? recordedAt };
      await client.query(
        `INSERT INTO hrms.legacy_attendance_records
           (legacy_fs_id, user_id, company_id, building_id, cafeteria_id, status, recorded_at, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           user_id = EXCLUDED.user_id,
           company_id = EXCLUDED.company_id,
           building_id = EXCLUDED.building_id,
           cafeteria_id = EXCLUDED.cafeteria_id,
           status = EXCLUDED.status,
           recorded_at = EXCLUDED.recorded_at,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          id,
          payload.userId || null,
          payload.companyId || null,
          payload.buildingId || null,
          payload.cafeteriaId || null,
          String(payload.status || payload.type || ""),
          recordedAt,
          JSON.stringify(nextPayload),
        ]
      );
      break;
    }
    case "attendance_sessions": {
      await client.query(
        `INSERT INTO hrms.legacy_attendance_sessions
           (legacy_fs_id, user_id, company_id, session_date, current_state, status, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           user_id = EXCLUDED.user_id,
           company_id = EXCLUDED.company_id,
           session_date = EXCLUDED.session_date,
           current_state = EXCLUDED.current_state,
           status = EXCLUDED.status,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          id,
          String(payload.userId || ""),
          String(payload.companyId || ""),
          String(payload.date || payload.sessionDate || ""),
          String(payload.currentState || "SHIFT_NOT_STARTED"),
          String(payload.status || "active"),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "attendance_policies": {
      await client.query(
        `INSERT INTO hrms.legacy_attendance_policies
           (legacy_fs_id, company_id, payload, updated_at)
         VALUES ($1,$2,$3::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           company_id = EXCLUDED.company_id,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [id, String(payload.companyId || ""), JSON.stringify(payload)]
      );
      break;
    }
    case "global_shifts": {
      await client.query(
        `INSERT INTO hrms.legacy_global_shifts
           (legacy_fs_id, name, start_time, end_time, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name = EXCLUDED.name,
           start_time = EXCLUDED.start_time,
           end_time = EXCLUDED.end_time,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          id,
          String(payload.name || ""),
          String(payload.startTime || ""),
          String(payload.endTime || ""),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "visit_logs": {
      const visitedAt = toTimestampIso(payload.timestamp || payload.createdAt, nowIso);
      const nextPayload = { ...payload, timestamp: payload.timestamp ?? visitedAt };
      await client.query(
        `INSERT INTO hrms.legacy_visit_logs
           (legacy_fs_id, kam_id, company_id, visited_at, payload, updated_at)
         VALUES ($1,$2,$3,$4::timestamptz,$5::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           kam_id = EXCLUDED.kam_id,
           company_id = EXCLUDED.company_id,
           visited_at = EXCLUDED.visited_at,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          id,
          String(payload.kamId || payload.userId || ""),
          String(payload.companyId || ""),
          visitedAt,
          JSON.stringify(nextPayload),
        ]
      );
      break;
    }
    case "login_sessions": {
      const loginAt = toTimestampIso(payload.loginAt, existing?.loginAt ?? nowIso);
      const logoutAt = toTimestampIsoOrNull(payload.logoutAt);
      const lastHeartbeat = toTimestampIso(payload.lastHeartbeat, nowIso);
      const nextPayload = {
        ...payload,
        loginAt,
        logoutAt,
        lastHeartbeat,
      };
      await client.query(
        `INSERT INTO core_iam.legacy_login_sessions
           (legacy_fs_id, user_id, status, login_at, logout_at, last_heartbeat, payload, updated_at)
         VALUES ($1,$2,$3,$4::timestamptz,$5::timestamptz,$6::timestamptz,$7::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           user_id = COALESCE(NULLIF(EXCLUDED.user_id, ''), core_iam.legacy_login_sessions.user_id),
           status = EXCLUDED.status,
           login_at = COALESCE(EXCLUDED.login_at, core_iam.legacy_login_sessions.login_at),
           logout_at = COALESCE(EXCLUDED.logout_at, core_iam.legacy_login_sessions.logout_at),
           last_heartbeat = EXCLUDED.last_heartbeat,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          id,
          String(nextPayload.userId || ""),
          String(nextPayload.status || "active"),
          loginAt,
          logoutAt,
          lastHeartbeat,
          JSON.stringify(nextPayload),
        ]
      );
      break;
    }
    case "attendanceEmailLogs":
    case "feedbackEmailLogs": {
      const loggedAt = toTimestampIso(payload.timestamp || payload.createdAt, nowIso);
      const nextPayload = { ...payload, timestamp: payload.timestamp ?? loggedAt };
      await client.query(
        `INSERT INTO core_platform.legacy_email_logs
           (log_type, legacy_fs_id, logged_at, status, company_id, payload)
         VALUES ($1,$2,$3::timestamptz,$4,$5,$6::jsonb)
         ON CONFLICT (log_type, legacy_fs_id) DO UPDATE SET
           logged_at = EXCLUDED.logged_at,
           status = EXCLUDED.status,
           company_id = EXCLUDED.company_id,
           payload = EXCLUDED.payload`,
        [
          col,
          id,
          loggedAt,
          String(nextPayload.status || "success"),
          nextPayload.companyId || null,
          JSON.stringify(nextPayload),
        ]
      );
      break;
    }
    case "settings": {
      const nextPayload = { ...payload, updatedAt: nowIso };
      await client.query(
        `INSERT INTO core_platform.legacy_settings (setting_key, payload, updated_at)
         VALUES ($1,$2::jsonb,now())
         ON CONFLICT (setting_key) DO UPDATE SET
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [id, JSON.stringify(nextPayload)]
      );
      break;
    }
  }

  const out = (await getOneInTx(client, col, id)) || { id, ...payload };
  if (col === "attendance" || col === "login_sessions") {
    publishLiveEvent({
      topic: col === "attendance" ? "attendance" : "session",
      action: existing ? "updated" : "created",
      entityId: id,
      companyId: payload.companyId ? String(payload.companyId) : undefined,
      userId: payload.userId ? String(payload.userId) : undefined,
    }).catch(() => {});
  }
  return out;
}

async function deleteInTx(client: SqlClient, col: Phase4Collection, id: string): Promise<void> {
  noteLegacyWrite(client, col);
  switch (col) {
    case "employees":
      await client.query("DELETE FROM hrms.legacy_employees WHERE legacy_fs_id = $1", [id]);
      return;
    case "attendance":
      await client.query("DELETE FROM hrms.legacy_attendance_records WHERE legacy_fs_id = $1", [id]);
      return;
    case "attendance_sessions":
      await client.query("DELETE FROM hrms.legacy_attendance_sessions WHERE legacy_fs_id = $1", [id]);
      return;
    case "attendance_policies":
      await client.query("DELETE FROM hrms.legacy_attendance_policies WHERE legacy_fs_id = $1", [id]);
      return;
    case "global_shifts":
      await client.query("DELETE FROM hrms.legacy_global_shifts WHERE legacy_fs_id = $1", [id]);
      return;
    case "visit_logs":
      await client.query("DELETE FROM hrms.legacy_visit_logs WHERE legacy_fs_id = $1", [id]);
      return;
    case "login_sessions":
      await client.query("DELETE FROM core_iam.legacy_login_session_logs WHERE session_id = $1", [id]);
      await client.query("DELETE FROM core_iam.legacy_login_sessions WHERE legacy_fs_id = $1", [id]);
      return;
    case "attendanceEmailLogs":
    case "feedbackEmailLogs":
      await client.query(
        "DELETE FROM core_platform.legacy_email_logs WHERE log_type = $1 AND legacy_fs_id = $2",
        [col, id]
      );
      return;
    case "settings":
      await client.query("DELETE FROM core_platform.legacy_settings WHERE setting_key = $1", [id]);
      return;
  }
}

// ─── Public Service Functions (Caller-Authorized) ────────────────────────────

export async function listPhase4Docs(
  caller: LegacyCallerContext,
  collection: string,
  opts?: { limit?: number; sinceIso?: string; untilIso?: string }
): Promise<Array<Record<string, any>>> {
  return (await listPhase4DocsWithCacheMeta(caller, collection, opts)).items;
}

/** Same rows as listPhase4Docs, read through the Redis/memory cache, plus where they came from. */
export async function listPhase4DocsWithCacheMeta(
  caller: LegacyCallerContext,
  collection: string,
  opts?: { limit?: number; sinceIso?: string; untilIso?: string }
): Promise<LegacyListResult<Record<string, any>>> {
  const col = assertPhase4Collection(collection);
  assertPhase4ReadCollectionAccess(caller, col);
  await ensureCoreDbReady();

  const userIdFilter =
    !isAdminOrVendor(caller) &&
    caller.userType === "employee" &&
    SELF_SCOPED_COLS.has(col)
      ? caller.legacyUserId
      : null;

  const scope = legacyListScopeKey({
    user: userIdFilter,
    limit: opts?.limit,
    since: opts?.sinceIso,
    until: opts?.untilIso,
  });
  return readLegacyListCached("phase4", col, scope, () => withSystemTx((tx) => getAllInTx(tx, col, { ...opts, userIdFilter })));
}

export async function getPhase4Doc(
  caller: LegacyCallerContext,
  collection: string,
  id: string
): Promise<Record<string, any> | null> {
  const col = assertPhase4Collection(collection);
  assertPhase4ReadCollectionAccess(caller, col);
  if (!id || !id.trim()) throw new ValidationError("Document id is required");
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const doc = await getOneInTx(tx, col, id.trim());
    if (!doc) return null;
    if (
      !isAdminOrVendor(caller) &&
      caller.userType === "employee" &&
      SELF_SCOPED_COLS.has(col) &&
      doc.userId &&
      doc.userId !== caller.legacyUserId
    ) {
      throw new ForbiddenError("You can only view your own workforce records.");
    }
    return doc;
  });
}

export async function createPhase4Doc(
  caller: LegacyCallerContext,
  collection: string,
  data: Record<string, unknown>,
  explicitId?: string
): Promise<Record<string, any>> {
  const col = assertPhase4Collection(collection);
  assertPhase4WriteCollectionAccess(caller, col, "create", data);
  await ensureCoreDbReady();

  const nextData =
    !isAdminOrVendor(caller) && SELF_SCOPED_COLS.has(col) && !data?.userId
      ? { ...data, userId: caller.legacyUserId }
      : data;

  const id = makeLegacyId(explicitId);
  return withSystemTx((tx) => upsertInTx(tx, col, id, nextData, false));
}

export async function setPhase4Doc(
  caller: LegacyCallerContext,
  collection: string,
  id: string,
  data: Record<string, unknown>,
  merge = false
): Promise<Record<string, any>> {
  const col = assertPhase4Collection(collection);
  if (!id || !id.trim()) throw new ValidationError("Document id is required");
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const existing = await getOneInTx(tx, col, id.trim());
    assertPhase4WriteCollectionAccess(caller, col, "set", data, existing?.userId);
    return upsertInTx(tx, col, id.trim(), data, merge);
  });
}

export async function updatePhase4Doc(
  caller: LegacyCallerContext,
  collection: string,
  id: string,
  data: Record<string, unknown>
): Promise<Record<string, any>> {
  const col = assertPhase4Collection(collection);
  if (!id || !id.trim()) throw new ValidationError("Document id is required");
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const existing = await getOneInTx(tx, col, id.trim());
    if (!existing) throw new NotFoundError(`${col}/${id} not found`);
    assertPhase4WriteCollectionAccess(caller, col, "update", data, existing.userId);
    return upsertInTx(tx, col, id.trim(), data, true);
  });
}

export async function deletePhase4Doc(
  caller: LegacyCallerContext,
  collection: string,
  id: string
): Promise<void> {
  const col = assertPhase4Collection(collection);
  assertPhase4WriteCollectionAccess(caller, col, "delete");
  if (!id || !id.trim()) throw new ValidationError("Document id is required");
  await ensureCoreDbReady();
  await withSystemTx((tx) => deleteInTx(tx, col, id.trim()));
}

// ─── Login Session Atomic Array Appends & Subcollection Logs ──────────────────

export async function appendLoginSessionArrays(
  caller: LegacyCallerContext,
  sessionId: string,
  input: {
    selfies?: unknown[];
    completedBreaks?: unknown[];
    status?: string;
    currentBreak?: unknown;
  }
): Promise<Record<string, any>> {
  if (!sessionId || !sessionId.trim()) throw new ValidationError("sessionId is required");
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const existing = await getOneInTx(tx, "login_sessions", sessionId.trim());
    if (!existing) throw new NotFoundError(`login_sessions/${sessionId} not found`);
    if (!isAdminOrVendor(caller) && existing.userId !== caller.legacyUserId) {
      throw new ForbiddenError("Cannot update another user's login session.");
    }

    const nextPayload: Record<string, any> = { ...stripMeta(existing) };
    if (Array.isArray(input.selfies) && input.selfies.length > 0) {
      const prev = Array.isArray(nextPayload.selfies) ? nextPayload.selfies : [];
      nextPayload.selfies = [...prev, ...sanitizeJsonSafe(input.selfies)];
    }
    if (Array.isArray(input.completedBreaks) && input.completedBreaks.length > 0) {
      const prev = Array.isArray(nextPayload.completedBreaks) ? nextPayload.completedBreaks : [];
      nextPayload.completedBreaks = [...prev, ...sanitizeJsonSafe(input.completedBreaks)];
    }
    if (input.status !== undefined) nextPayload.status = input.status;
    if (input.currentBreak !== undefined) nextPayload.currentBreak = sanitizeJsonSafe(input.currentBreak);
    nextPayload.lastHeartbeat = new Date().toISOString();

    return upsertInTx(tx, "login_sessions", sessionId.trim(), nextPayload, false);
  });
}

export async function listLoginSessionLogs(
  caller: LegacyCallerContext,
  sessionId: string,
  logTypeRaw: string,
  limit = 200
): Promise<Array<Record<string, any>>> {
  const logType = assertLoginSessionLogType(logTypeRaw);
  if (!sessionId || !sessionId.trim()) throw new ValidationError("sessionId is required");
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const session = await getOneInTx(tx, "login_sessions", sessionId.trim());
    if (!isAdminOrVendor(caller) && caller.userType === "employee") {
      if (!session || session.userId !== caller.legacyUserId) {
        throw new ForbiddenError("Cannot read activity logs for another user's session.");
      }
    }
    const capped = Math.min(Math.max(Number(limit) || 200, 1), 1000);
    const res = await tx.query(
      `SELECT * FROM core_iam.legacy_login_session_logs
       WHERE session_id = $1 AND log_type = $2
       ORDER BY server_time DESC
       LIMIT ${capped}`,
      [sessionId.trim(), logType]
    );
    return (res.rows as any[]).map(mapLoginSessionLogRow);
  });
}

export async function createLoginSessionLog(
  caller: LegacyCallerContext,
  sessionId: string,
  logTypeRaw: string,
  data: Record<string, unknown>,
  explicitId?: string
): Promise<Record<string, any>> {
  const logType = assertLoginSessionLogType(logTypeRaw);
  if (!sessionId || !sessionId.trim()) throw new ValidationError("sessionId is required");
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const session = await getOneInTx(tx, "login_sessions", sessionId.trim());
    if (!isAdminOrVendor(caller)) {
      if (!session || session.userId !== caller.legacyUserId) {
        throw new ForbiddenError("Cannot log activity for another user's session.");
      }
    }
    const id = makeLegacyId(explicitId);
    const sanitized = sanitizeJsonSafe(stripMeta(data)) || {};
    const serverTime = toTimestampIso(sanitized.serverTime || sanitized.serverTimestamp || sanitized.timestamp);
    const payload = { ...sanitized, serverTime, serverTimestamp: serverTime };

    await tx.query(
      `INSERT INTO core_iam.legacy_login_session_logs
         (session_id, log_type, legacy_fs_id, server_time, payload)
       VALUES ($1,$2,$3,$4::timestamptz,$5::jsonb)
       ON CONFLICT (session_id, log_type, legacy_fs_id) DO UPDATE SET
         server_time = EXCLUDED.server_time,
         payload = EXCLUDED.payload`,
      [sessionId.trim(), logType, id, serverTime, JSON.stringify(payload)]
    );

    const res = await tx.query(
      `SELECT * FROM core_iam.legacy_login_session_logs
       WHERE session_id = $1 AND log_type = $2 AND legacy_fs_id = $3`,
      [sessionId.trim(), logType, id]
    );
    return res.rows[0] ? mapLoginSessionLogRow(res.rows[0]) : { id, sessionId, logType, ...payload };
  });
}

// ─── Trusted Server-Side Helpers (Email Cron / SMTP / Public Feedback Routes) ──

export async function systemGetPhase4Setting(settingKey: string): Promise<Record<string, any> | null> {
  await ensureCoreDbReady();
  return withSystemTx((tx) => getOneInTx(tx, "settings", settingKey));
}

export async function systemSetPhase4Setting(
  settingKey: string,
  data: Record<string, unknown>,
  merge = true
): Promise<Record<string, any>> {
  await ensureCoreDbReady();
  return withSystemTx((tx) => upsertInTx(tx, "settings", settingKey, data, merge));
}

export async function systemListPhase4Docs(
  collection: Phase4Collection,
  opts?: { limit?: number; sinceIso?: string; untilIso?: string }
): Promise<Array<Record<string, any>>> {
  assertPhase4Collection(collection);
  await ensureCoreDbReady();
  return withSystemTx((tx) => getAllInTx(tx, collection, opts));
}

export async function systemCreatePhase4Doc(
  collection: Phase4Collection,
  data: Record<string, unknown>,
  explicitId?: string
): Promise<Record<string, any>> {
  assertPhase4Collection(collection);
  await ensureCoreDbReady();
  const id = makeLegacyId(explicitId);
  return withSystemTx((tx) => upsertInTx(tx, collection, id, data, false));
}

export async function systemListLegacyFeedbackRecipients(): Promise<
  Array<{
    id: string;
    name: string;
    email: string;
    status: string;
    userType: string;
    companyIds: string[];
    companyId?: string;
    departments: string[];
    receiveFeedbackEmails: boolean;
  }>
> {
  await ensureCoreDbReady();
  return withSystemTx(async (tx) => {
    const res = await tx.query(
      `SELECT legacy_fs_id, name, email, status, user_type, company_ids, flags, extra
       FROM core_iam.legacy_user_profiles
       WHERE status != 'inactive'`
    );
    return (res.rows as any[]).map((r) => {
      const flags = r.flags && typeof r.flags === "object" ? r.flags : {};
      const extra = r.extra && typeof r.extra === "object" ? r.extra : {};
      return {
        id: r.legacy_fs_id,
        name: r.name || "Manager",
        email: r.email || "",
        status: r.status || "active",
        userType: r.user_type || "",
        companyIds: Array.isArray(r.company_ids) ? r.company_ids : [],
        companyId: extra.companyId ? String(extra.companyId) : undefined,
        departments: Array.isArray(extra.departments) ? extra.departments : [],
        receiveFeedbackEmails: Boolean(flags.receiveFeedbackEmails),
      };
    });
  });
}
