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
const withSystemTx = createTrackedSystemTx("phase5");

export const PHASE5_COLLECTIONS = new Set([
  "complianceForms",
  "complianceSubForms",
  "complianceTemplates",
  "complianceTemplateFields",
  "complianceRecords",
  "vendorComplianceTemplates",
  "vehicles",
  "tickets",
  "ticket_comments",
  "system_tasks",
  "reminders",
  "rewards",
  "user_reward_stats",
  "live_notifications",
  "techRounds",
  "techCandidates",
  "aiTrainingProfiles",
  "aiTrainingLogs",
] as const);

export type Phase5Collection =
  | "complianceForms"
  | "complianceSubForms"
  | "complianceTemplates"
  | "complianceTemplateFields"
  | "complianceRecords"
  | "vendorComplianceTemplates"
  | "vehicles"
  | "tickets"
  | "ticket_comments"
  | "system_tasks"
  | "reminders"
  | "rewards"
  | "user_reward_stats"
  | "live_notifications"
  | "techRounds"
  | "techCandidates"
  | "aiTrainingProfiles"
  | "aiTrainingLogs";

export function assertPhase5Collection(col: string): Phase5Collection {
  if (!PHASE5_COLLECTIONS.has(col as Phase5Collection)) {
    throw new ValidationError(`Unsupported Phase 5 collection: ${col}`);
  }
  return col as Phase5Collection;
}

function isAdminOrVendor(caller: LegacyCallerContext): boolean {
  return Boolean(
    caller.isSuperAdmin ||
      caller.isAdminManager ||
      caller.userType === "super_admin" ||
      caller.userType === "vendor_staff"
  );
}

const ADMIN_ONLY_COLS = new Set<Phase5Collection>([
  "techRounds",
  "techCandidates",
  "aiTrainingProfiles",
  "aiTrainingLogs",
]);

const COMPLIANCE_DEF_COLS = new Set<Phase5Collection>([
  "complianceForms",
  "complianceSubForms",
  "complianceTemplates",
  "complianceTemplateFields",
  "vendorComplianceTemplates",
  "vehicles",
]);

function assertPhase5ReadAccess(caller: LegacyCallerContext, col: Phase5Collection): void {
  if (isAdminOrVendor(caller)) return;
  if (ADMIN_ONLY_COLS.has(col)) {
    throw new ForbiddenError("Admin or Vendor permissions are required for this resource.");
  }
  if (caller.userType === "company_user" && col === "system_tasks") {
    throw new ForbiddenError("Admin or Vendor permissions are required for internal system tasks.");
  }
}

function assertPhase5WriteAccess(
  caller: LegacyCallerContext,
  col: Phase5Collection,
  op: "create" | "set" | "update" | "delete",
  data?: Record<string, unknown>,
  existingRow?: Record<string, any> | null
): void {
  if (isAdminOrVendor(caller)) return;

  if (ADMIN_ONLY_COLS.has(col) || COMPLIANCE_DEF_COLS.has(col) || col === "rewards" || col === "user_reward_stats") {
    throw new ForbiddenError("Vendor or Super Admin permissions are required for this operation.");
  }

  if (op === "delete") {
    throw new ForbiddenError("Vendor or Super Admin permissions are required to delete records.");
  }

  if (col === "complianceRecords") {
    if (op === "create" || op === "set") return;
    throw new ForbiddenError("Vendor or Super Admin permissions are required to update compliance records.");
  }

  if (col === "tickets" || col === "ticket_comments" || col === "live_notifications") {
    return;
  }

  if (col === "system_tasks") {
    if (caller.userType === "employee" && op === "update") return;
    throw new ForbiddenError("Only Admin/Vendor or assigned staff updating status may modify tasks.");
  }

  if (col === "reminders") {
    const incomingUid = typeof data?.userId === "string" ? data.userId.trim() : "";
    if (op === "create" || op === "set") {
      if (incomingUid && incomingUid !== caller.legacyUserId) {
        throw new ForbiddenError("Cannot create reminders for another user.");
      }
      return;
    }
    if (existingRow?.userId && existingRow.userId !== caller.legacyUserId) {
      throw new ForbiddenError("Cannot modify another user's reminder.");
    }
    return;
  }

  throw new ForbiddenError("Insufficient permissions for this operation.");
}

function makeLegacyId(explicitId?: string): string {
  if (typeof explicitId === "string" && explicitId.trim()) return explicitId.trim();
  return uuidv7().replace(/-/g, "").slice(0, 20);
}

function stripMeta(data: Record<string, unknown>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (k === "id" || v === undefined) continue;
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
  if (typeof (val as any)?.toDate === "function") return (val as any).toDate().toISOString();
  if (typeof (val as any)?.seconds === "number") return new Date((val as any).seconds * 1000).toISOString();
  return fallback ?? new Date().toISOString();
}

function toTimestampIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof (val as any)?.toDate === "function") return (val as any).toDate().toISOString();
  if (typeof (val as any)?.seconds === "number") return new Date((val as any).seconds * 1000).toISOString();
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
  if (Array.isArray(val)) return val.map(sanitizeJsonSafe).filter((v) => v !== undefined);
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
    id: r.legacy_fs_id,
    createdAt: r.payload?.createdAt ?? iso(r.created_at),
    updatedAt: iso(r.updated_at) ?? r.payload?.updatedAt,
  };
}

function mapCommentRow(r: any): Record<string, any> {
  const p = r.payload || {};
  return {
    ...p,
    id: r.legacy_fs_id,
    ticketId: p.ticketId ?? r.ticket_id ?? "",
    userId: p.userId ?? r.user_id ?? "",
    timestamp: p.timestamp ?? iso(r.commented_at),
    createdAt: iso(r.created_at) ?? p.createdAt,
  };
}

function mapRewardStatsRow(r: any): Record<string, any> {
  return {
    id: r.kam_id,
    kamId: r.kam_id,
    kamName: r.kam_name || "",
    totalPoints: Number(r.total_points || 0),
    badges: r.badges && typeof r.badges === "object" ? r.badges : {},
    updatedAt: iso(r.updated_at),
  };
}

function mapNotificationRow(r: any): Record<string, any> {
  const p = r.payload || {};
  return {
    ...p,
    id: r.legacy_fs_id,
    companyId: p.companyId ?? r.company_id ?? "",
    ticketId: p.ticketId ?? r.ticket_id ?? "",
    type: p.type ?? r.notif_type ?? "feedback_ticket",
    createdAt: iso(r.created_at) ?? p.createdAt,
  };
}

// ─── Internal Tx CRUD ─────────────────────────────────────────────────────────

async function getAllInTx(
  client: SqlClient,
  col: Phase5Collection,
  opts?: { userIdFilter?: string | null; limit?: number }
): Promise<Array<Record<string, any>>> {
  const limitSql = opts?.limit && opts.limit > 0 ? ` LIMIT ${Math.min(Math.floor(opts.limit), 2000)}` : "";

  switch (col) {
    case "complianceForms": {
      const res = await client.query(`SELECT * FROM itam_grc.legacy_compliance_forms ORDER BY name ASC, created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "complianceSubForms": {
      const res = await client.query(`SELECT * FROM itam_grc.legacy_compliance_sub_forms ORDER BY sort_order ASC, created_at ASC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "complianceTemplates": {
      const res = await client.query(`SELECT * FROM itam_grc.legacy_compliance_templates ORDER BY name ASC, created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "complianceTemplateFields": {
      const res = await client.query(`SELECT * FROM itam_grc.legacy_compliance_template_fields ORDER BY sort_order ASC, created_at ASC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "complianceRecords": {
      const res = await client.query(`SELECT * FROM itam_grc.legacy_compliance_records ORDER BY record_date DESC, created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "vendorComplianceTemplates": {
      const res = await client.query(`SELECT * FROM itam_grc.legacy_vendor_compliance_templates ORDER BY created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "vehicles": {
      const res = await client.query(`SELECT * FROM itam_grc.legacy_vehicles ORDER BY vehicle_number ASC, created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "tickets": {
      const res = await client.query(`SELECT * FROM itsm.legacy_tickets ORDER BY created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "ticket_comments": {
      const res = await client.query(`SELECT * FROM itsm.legacy_ticket_comments ORDER BY commented_at ASC${limitSql}`);
      return (res.rows as any[]).map(mapCommentRow);
    }
    case "system_tasks": {
      const res = await client.query(`SELECT * FROM projects.legacy_system_tasks ORDER BY created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "reminders": {
      const params: unknown[] = [];
      const whereSql = opts?.userIdFilter ? (params.push(opts.userIdFilter), ` WHERE user_id = $1`) : "";
      const res = await client.query(`SELECT * FROM projects.legacy_reminders${whereSql} ORDER BY due_at ASC${limitSql}`, params);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "rewards": {
      const params: unknown[] = [];
      const whereSql = opts?.userIdFilter ? (params.push(opts.userIdFilter), ` WHERE kam_id = $1`) : "";
      const res = await client.query(`SELECT * FROM projects.legacy_rewards${whereSql} ORDER BY rewarded_at DESC${limitSql}`, params);
      return (res.rows as any[]).map((r) => ({ ...mapStandardRow(r), timestamp: r.payload?.timestamp ?? iso(r.rewarded_at) }));
    }
    case "user_reward_stats": {
      const res = await client.query(`SELECT * FROM projects.legacy_user_reward_stats ORDER BY total_points DESC${limitSql}`);
      return (res.rows as any[]).map(mapRewardStatsRow);
    }
    case "live_notifications": {
      const res = await client.query(`SELECT * FROM core_platform.legacy_live_notifications ORDER BY created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapNotificationRow);
    }
    case "techRounds": {
      const res = await client.query(`SELECT * FROM hrms.legacy_tech_rounds ORDER BY created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "techCandidates": {
      const res = await client.query(`SELECT * FROM hrms.legacy_tech_candidates ORDER BY created_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "aiTrainingProfiles": {
      const res = await client.query(`SELECT * FROM core_platform.legacy_ai_training_profiles ORDER BY updated_at DESC${limitSql}`);
      return (res.rows as any[]).map(mapStandardRow);
    }
    case "aiTrainingLogs": {
      const res = await client.query(`SELECT * FROM core_platform.legacy_ai_training_logs ORDER BY logged_at DESC${limitSql}`);
      return (res.rows as any[]).map((r) => ({ ...mapStandardRow(r), timestamp: r.payload?.timestamp ?? iso(r.logged_at) }));
    }
  }
}

async function getOneInTx(
  client: SqlClient,
  col: Phase5Collection,
  id: string
): Promise<Record<string, any> | null> {
  switch (col) {
    case "complianceForms": {
      const res = await client.query("SELECT * FROM itam_grc.legacy_compliance_forms WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "complianceSubForms": {
      const res = await client.query("SELECT * FROM itam_grc.legacy_compliance_sub_forms WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "complianceTemplates": {
      const res = await client.query("SELECT * FROM itam_grc.legacy_compliance_templates WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "complianceTemplateFields": {
      const res = await client.query("SELECT * FROM itam_grc.legacy_compliance_template_fields WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "complianceRecords": {
      const res = await client.query("SELECT * FROM itam_grc.legacy_compliance_records WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "vendorComplianceTemplates": {
      const res = await client.query("SELECT * FROM itam_grc.legacy_vendor_compliance_templates WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "vehicles": {
      const res = await client.query("SELECT * FROM itam_grc.legacy_vehicles WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "tickets": {
      const res = await client.query("SELECT * FROM itsm.legacy_tickets WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "ticket_comments": {
      const res = await client.query("SELECT * FROM itsm.legacy_ticket_comments WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapCommentRow(res.rows[0]) : null;
    }
    case "system_tasks": {
      const res = await client.query("SELECT * FROM projects.legacy_system_tasks WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "reminders": {
      const res = await client.query("SELECT * FROM projects.legacy_reminders WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "rewards": {
      const res = await client.query("SELECT * FROM projects.legacy_rewards WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "user_reward_stats": {
      const res = await client.query("SELECT * FROM projects.legacy_user_reward_stats WHERE kam_id = $1", [id]);
      return res.rows[0] ? mapRewardStatsRow(res.rows[0]) : null;
    }
    case "live_notifications": {
      const res = await client.query("SELECT * FROM core_platform.legacy_live_notifications WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapNotificationRow(res.rows[0]) : null;
    }
    case "techRounds": {
      const res = await client.query("SELECT * FROM hrms.legacy_tech_rounds WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "techCandidates": {
      const res = await client.query("SELECT * FROM hrms.legacy_tech_candidates WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "aiTrainingProfiles": {
      const res = await client.query("SELECT * FROM core_platform.legacy_ai_training_profiles WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
    case "aiTrainingLogs": {
      const res = await client.query("SELECT * FROM core_platform.legacy_ai_training_logs WHERE legacy_fs_id = $1", [id]);
      return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
    }
  }
}

async function upsertInTx(
  client: SqlClient,
  col: Phase5Collection,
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
    case "complianceForms": {
      await client.query(
        `INSERT INTO itam_grc.legacy_compliance_forms
           (legacy_fs_id, name, vendor_id, company_id, building_id, status, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=EXCLUDED.name, vendor_id=EXCLUDED.vendor_id, company_id=EXCLUDED.company_id,
           building_id=EXCLUDED.building_id, status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=now()`,
        [
          id,
          String(payload.name || ""),
          String(payload.vendorId || ""),
          String(payload.companyId || ""),
          String(payload.buildingId || ""),
          String(payload.status || "active"),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "complianceSubForms": {
      await client.query(
        `INSERT INTO itam_grc.legacy_compliance_sub_forms
           (legacy_fs_id, form_id, sort_order, payload, updated_at)
         VALUES ($1,$2,$3,$4::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           form_id=EXCLUDED.form_id, sort_order=EXCLUDED.sort_order, payload=EXCLUDED.payload, updated_at=now()`,
        [id, String(payload.formId || ""), Math.trunc(Number(payload.order) || 0), JSON.stringify(payload)]
      );
      break;
    }
    case "complianceTemplates": {
      await client.query(
        `INSERT INTO itam_grc.legacy_compliance_templates
           (legacy_fs_id, name, template_type, vendor_id, status, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           name=EXCLUDED.name, template_type=EXCLUDED.template_type, vendor_id=EXCLUDED.vendor_id,
           status=EXCLUDED.status, payload=EXCLUDED.payload, updated_at=now()`,
        [
          id,
          String(payload.name || ""),
          String(payload.type || ""),
          String(payload.vendorId || ""),
          String(payload.status || "active"),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "complianceTemplateFields": {
      await client.query(
        `INSERT INTO itam_grc.legacy_compliance_template_fields
           (legacy_fs_id, template_id, sort_order, payload, updated_at)
         VALUES ($1,$2,$3,$4::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           template_id=EXCLUDED.template_id, sort_order=EXCLUDED.sort_order, payload=EXCLUDED.payload, updated_at=now()`,
        [id, String(payload.templateId || ""), Math.trunc(Number(payload.order) || 0), JSON.stringify(payload)]
      );
      break;
    }
    case "complianceRecords": {
      await client.query(
        `INSERT INTO itam_grc.legacy_compliance_records
           (legacy_fs_id, vendor_id, company_id, building_id, template_id, record_date, status, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=EXCLUDED.vendor_id, company_id=EXCLUDED.company_id, building_id=EXCLUDED.building_id,
           template_id=EXCLUDED.template_id, record_date=EXCLUDED.record_date, status=EXCLUDED.status,
           payload=EXCLUDED.payload, updated_at=now()`,
        [
          id,
          String(payload.vendorId || ""),
          String(payload.companyId || ""),
          String(payload.buildingId || ""),
          String(payload.templateId || payload.formId || ""),
          String(payload.date || ""),
          String(payload.status || "submitted"),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "vendorComplianceTemplates": {
      await client.query(
        `INSERT INTO itam_grc.legacy_vendor_compliance_templates
           (legacy_fs_id, vendor_id, category, status, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vendor_id=EXCLUDED.vendor_id, category=EXCLUDED.category, status=EXCLUDED.status,
           payload=EXCLUDED.payload, updated_at=now()`,
        [
          id,
          String(payload.vendorId || ""),
          String(payload.category || ""),
          String(payload.status || "active"),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "vehicles": {
      await client.query(
        `INSERT INTO itam_grc.legacy_vehicles
           (legacy_fs_id, vehicle_number, vendor_id, status, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           vehicle_number=EXCLUDED.vehicle_number, vendor_id=EXCLUDED.vendor_id, status=EXCLUDED.status,
           payload=EXCLUDED.payload, updated_at=now()`,
        [
          id,
          String(payload.vehicleNumber || ""),
          String(payload.vendorId || ""),
          String(payload.status || "active"),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "tickets": {
      const createdAt = toTimestampIso(payload.createdAt, existing?.createdAt ?? nowIso);
      const slaBreachAt = toTimestampIsoOrNull(payload.slaBreachAt);
      const nextPayload = {
        ...payload,
        createdAt,
        updatedAt: nowIso,
        ...(slaBreachAt ? { slaBreachAt } : {}),
      };
      await client.query(
        `INSERT INTO itsm.legacy_tickets
           (legacy_fs_id, company_id, assignee_id, creator_id, status, priority, category, sla_breach_at, payload, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::jsonb,$10::timestamptz,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           company_id=EXCLUDED.company_id, assignee_id=EXCLUDED.assignee_id, creator_id=EXCLUDED.creator_id,
           status=EXCLUDED.status, priority=EXCLUDED.priority, category=EXCLUDED.category,
           sla_breach_at=COALESCE(EXCLUDED.sla_breach_at, itsm.legacy_tickets.sla_breach_at),
           payload=EXCLUDED.payload, updated_at=now()`,
        [
          id,
          String(nextPayload.companyId || ""),
          nextPayload.assigneeId ? String(nextPayload.assigneeId) : null,
          String(nextPayload.creatorId || ""),
          String(nextPayload.status || "Open"),
          String(nextPayload.priority || "Medium"),
          nextPayload.category ? String(nextPayload.category) : null,
          slaBreachAt,
          JSON.stringify(nextPayload),
          createdAt,
        ]
      );
      break;
    }
    case "ticket_comments": {
      const ts = toTimestampIso(payload.timestamp, nowIso);
      const nextPayload = { ...payload, timestamp: ts };
      await client.query(
        `INSERT INTO itsm.legacy_ticket_comments
           (legacy_fs_id, ticket_id, user_id, commented_at, payload)
         VALUES ($1,$2,$3,$4::timestamptz,$5::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           ticket_id=EXCLUDED.ticket_id, user_id=EXCLUDED.user_id,
           commented_at=EXCLUDED.commented_at, payload=EXCLUDED.payload`,
        [id, String(nextPayload.ticketId || ""), String(nextPayload.userId || ""), ts, JSON.stringify(nextPayload)]
      );
      break;
    }
    case "system_tasks": {
      const createdAt = toTimestampIso(payload.createdAt, existing?.createdAt ?? nowIso);
      const nextPayload = { ...payload, createdAt, updatedAt: nowIso };
      await client.query(
        `INSERT INTO projects.legacy_system_tasks
           (legacy_fs_id, assignee_id, creator_id, status, priority, payload, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::timestamptz,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           assignee_id=EXCLUDED.assignee_id, creator_id=EXCLUDED.creator_id,
           status=EXCLUDED.status, priority=EXCLUDED.priority, payload=EXCLUDED.payload, updated_at=now()`,
        [
          id,
          String(nextPayload.assigneeId || ""),
          String(nextPayload.creatorId || ""),
          String(nextPayload.status || "To Do"),
          String(nextPayload.priority || "Medium"),
          JSON.stringify(nextPayload),
          createdAt,
        ]
      );
      break;
    }
    case "reminders": {
      const dueAt = toTimestampIso(payload.dueDate, nowIso);
      const nextPayload = { ...payload, dueDate: dueAt, createdAt: payload.createdAt ?? nowIso };
      await client.query(
        `INSERT INTO projects.legacy_reminders
           (legacy_fs_id, user_id, completed, due_at, payload, updated_at)
         VALUES ($1,$2,$3,$4::timestamptz,$5::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           user_id=EXCLUDED.user_id, completed=EXCLUDED.completed, due_at=EXCLUDED.due_at,
           payload=EXCLUDED.payload, updated_at=now()`,
        [id, String(nextPayload.userId || ""), Boolean(nextPayload.completed), dueAt, JSON.stringify(nextPayload)]
      );
      break;
    }
    case "rewards": {
      const ts = toTimestampIso(payload.timestamp, nowIso);
      const nextPayload = { ...payload, timestamp: ts };
      await client.query(
        `INSERT INTO projects.legacy_rewards
           (legacy_fs_id, kam_id, manager_id, ticket_id, points, rewarded_at, payload)
         VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           kam_id=EXCLUDED.kam_id, manager_id=EXCLUDED.manager_id, ticket_id=EXCLUDED.ticket_id,
           points=EXCLUDED.points, rewarded_at=EXCLUDED.rewarded_at, payload=EXCLUDED.payload`,
        [
          id,
          String(nextPayload.kamId || ""),
          String(nextPayload.managerId || ""),
          nextPayload.ticketId ? String(nextPayload.ticketId) : null,
          Math.trunc(Number(nextPayload.points) || 0),
          ts,
          JSON.stringify(nextPayload),
        ]
      );
      break;
    }
    case "user_reward_stats": {
      await client.query(
        `INSERT INTO projects.legacy_user_reward_stats (kam_id, kam_name, total_points, badges, updated_at)
         VALUES ($1,$2,$3,$4::jsonb,now())
         ON CONFLICT (kam_id) DO UPDATE SET
           kam_name=EXCLUDED.kam_name, total_points=EXCLUDED.total_points, badges=EXCLUDED.badges, updated_at=now()`,
        [
          id,
          String(payload.kamName || ""),
          Math.trunc(Number(payload.totalPoints) || 0),
          JSON.stringify(payload.badges || {}),
        ]
      );
      break;
    }
    case "live_notifications": {
      await client.query(
        `INSERT INTO core_platform.legacy_live_notifications
           (legacy_fs_id, company_id, ticket_id, notif_type, payload)
         VALUES ($1,$2,$3,$4,$5::jsonb)
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           company_id=EXCLUDED.company_id, ticket_id=EXCLUDED.ticket_id,
           notif_type=EXCLUDED.notif_type, payload=EXCLUDED.payload`,
        [
          id,
          String(payload.companyId || ""),
          String(payload.ticketId || ""),
          String(payload.type || "feedback_ticket"),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "techRounds": {
      await client.query(
        `INSERT INTO hrms.legacy_tech_rounds
           (legacy_fs_id, title, round_type, payload, updated_at)
         VALUES ($1,$2,$3,$4::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           title=EXCLUDED.title, round_type=EXCLUDED.round_type, payload=EXCLUDED.payload, updated_at=now()`,
        [id, String(payload.title || payload.name || ""), String(payload.type || payload.roundType || ""), JSON.stringify(payload)]
      );
      break;
    }
    case "techCandidates": {
      await client.query(
        `INSERT INTO hrms.legacy_tech_candidates
           (legacy_fs_id, email, round_id, status, payload, updated_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           email=EXCLUDED.email, round_id=EXCLUDED.round_id, status=EXCLUDED.status,
           payload=EXCLUDED.payload, updated_at=now()`,
        [
          id,
          String(payload.email || ""),
          String(payload.techRoundId || payload.roundId || ""),
          String(payload.status || "pending"),
          JSON.stringify(payload),
        ]
      );
      break;
    }
    case "aiTrainingProfiles": {
      const [svcPart = "", subPart = ""] = id.split("_");
      await client.query(
        `INSERT INTO core_platform.legacy_ai_training_profiles
           (legacy_fs_id, service_id, sub_service_id, payload, updated_at)
         VALUES ($1,$2,$3,$4::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           service_id=EXCLUDED.service_id, sub_service_id=EXCLUDED.sub_service_id, payload=EXCLUDED.payload, updated_at=now()`,
        [id, String(payload.serviceId || svcPart), String(payload.subServiceId || subPart), JSON.stringify(payload)]
      );
      break;
    }
    case "aiTrainingLogs": {
      const ts = toTimestampIso(payload.timestamp || payload.createdAt, nowIso);
      const nextPayload = { ...payload, timestamp: ts };
      await client.query(
        `INSERT INTO core_platform.legacy_ai_training_logs
           (legacy_fs_id, service_id, sub_service_id, logged_at, payload, updated_at)
         VALUES ($1,$2,$3,$4::timestamptz,$5::jsonb,now())
         ON CONFLICT (legacy_fs_id) DO UPDATE SET
           service_id=EXCLUDED.service_id, sub_service_id=EXCLUDED.sub_service_id, logged_at=EXCLUDED.logged_at,
           payload=EXCLUDED.payload, updated_at=now()`,
        [
          id,
          String(nextPayload.serviceId || ""),
          String(nextPayload.subServiceId || ""),
          ts,
          JSON.stringify(nextPayload),
        ]
      );
      break;
    }
  }

  const out = (await getOneInTx(client, col, id)) || { id, ...payload };
  if (col === "tickets" || col === "live_notifications" || col === "system_tasks") {
    const topic =
      col === "tickets" ? "ticket" : col === "live_notifications" ? "notification" : "approval";
    publishLiveEvent({
      topic,
      action: existing ? "updated" : "created",
      entityId: id,
      companyId: payload.companyId ? String(payload.companyId) : undefined,
      userId: payload.userId ? String(payload.userId) : undefined,
    }).catch(() => {});
  }
  return out;
}

async function deleteInTx(client: SqlClient, col: Phase5Collection, id: string): Promise<void> {
  noteLegacyWrite(client, col);
  const tableMap: Record<Phase5Collection, [string, string]> = {
    complianceForms: ["itam_grc.legacy_compliance_forms", "legacy_fs_id"],
    complianceSubForms: ["itam_grc.legacy_compliance_sub_forms", "legacy_fs_id"],
    complianceTemplates: ["itam_grc.legacy_compliance_templates", "legacy_fs_id"],
    complianceTemplateFields: ["itam_grc.legacy_compliance_template_fields", "legacy_fs_id"],
    complianceRecords: ["itam_grc.legacy_compliance_records", "legacy_fs_id"],
    vendorComplianceTemplates: ["itam_grc.legacy_vendor_compliance_templates", "legacy_fs_id"],
    vehicles: ["itam_grc.legacy_vehicles", "legacy_fs_id"],
    tickets: ["itsm.legacy_tickets", "legacy_fs_id"],
    ticket_comments: ["itsm.legacy_ticket_comments", "legacy_fs_id"],
    system_tasks: ["projects.legacy_system_tasks", "legacy_fs_id"],
    reminders: ["projects.legacy_reminders", "legacy_fs_id"],
    rewards: ["projects.legacy_rewards", "legacy_fs_id"],
    user_reward_stats: ["projects.legacy_user_reward_stats", "kam_id"],
    live_notifications: ["core_platform.legacy_live_notifications", "legacy_fs_id"],
    techRounds: ["hrms.legacy_tech_rounds", "legacy_fs_id"],
    techCandidates: ["hrms.legacy_tech_candidates", "legacy_fs_id"],
    aiTrainingProfiles: ["core_platform.legacy_ai_training_profiles", "legacy_fs_id"],
    aiTrainingLogs: ["core_platform.legacy_ai_training_logs", "legacy_fs_id"],
  };
  const [table, keyCol] = tableMap[col];
  await client.query(`DELETE FROM ${table} WHERE ${keyCol} = $1`, [id]);
}

// ─── Public Service Functions (Caller-Authorized) ────────────────────────────

export async function listPhase5Docs(
  caller: LegacyCallerContext,
  collection: string,
  opts?: { limit?: number }
): Promise<Array<Record<string, any>>> {
  return (await listPhase5DocsWithCacheMeta(caller, collection, opts)).items;
}

/** Same rows as listPhase5Docs, read through the Redis/memory cache, plus where they came from. */
export async function listPhase5DocsWithCacheMeta(
  caller: LegacyCallerContext,
  collection: string,
  opts?: { limit?: number }
): Promise<LegacyListResult<Record<string, any>>> {
  const col = assertPhase5Collection(collection);
  assertPhase5ReadAccess(caller, col);
  await ensureCoreDbReady();

  const userIdFilter =
    !isAdminOrVendor(caller) && (col === "reminders" || (col === "rewards" && caller.userType === "employee"))
      ? caller.legacyUserId
      : null;

  const scope = legacyListScopeKey({ user: userIdFilter, limit: opts?.limit });
  return readLegacyListCached("phase5", col, scope, () => withSystemTx((tx) => getAllInTx(tx, col, { ...opts, userIdFilter })));
}

export async function getPhase5Doc(
  caller: LegacyCallerContext,
  collection: string,
  id: string
): Promise<Record<string, any> | null> {
  const col = assertPhase5Collection(collection);
  assertPhase5ReadAccess(caller, col);
  if (!id || !id.trim()) throw new ValidationError("Document id is required");
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const doc = await getOneInTx(tx, col, id.trim());
    if (!doc) return null;
    if (!isAdminOrVendor(caller) && col === "reminders" && doc.userId && doc.userId !== caller.legacyUserId) {
      throw new ForbiddenError("You can only view your own reminders.");
    }
    return doc;
  });
}

export async function createPhase5Doc(
  caller: LegacyCallerContext,
  collection: string,
  data: Record<string, unknown>,
  explicitId?: string
): Promise<Record<string, any>> {
  const col = assertPhase5Collection(collection);
  assertPhase5WriteAccess(caller, col, "create", data);
  await ensureCoreDbReady();

  const nextData =
    !isAdminOrVendor(caller) && col === "reminders" && !data?.userId
      ? { ...data, userId: caller.legacyUserId }
      : data;

  const id = makeLegacyId(explicitId);
  return withSystemTx((tx) => upsertInTx(tx, col, id, nextData, false));
}

export async function setPhase5Doc(
  caller: LegacyCallerContext,
  collection: string,
  id: string,
  data: Record<string, unknown>,
  merge = false
): Promise<Record<string, any>> {
  const col = assertPhase5Collection(collection);
  if (!id || !id.trim()) throw new ValidationError("Document id is required");
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const existing = await getOneInTx(tx, col, id.trim());
    assertPhase5WriteAccess(caller, col, "set", data, existing);
    return upsertInTx(tx, col, id.trim(), data, merge);
  });
}

export async function updatePhase5Doc(
  caller: LegacyCallerContext,
  collection: string,
  id: string,
  data: Record<string, unknown>
): Promise<Record<string, any>> {
  const col = assertPhase5Collection(collection);
  if (!id || !id.trim()) throw new ValidationError("Document id is required");
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const existing = await getOneInTx(tx, col, id.trim());
    if (!existing) throw new NotFoundError(`${col}/${id} not found`);
    assertPhase5WriteAccess(caller, col, "update", data, existing);
    return upsertInTx(tx, col, id.trim(), data, true);
  });
}

export async function deletePhase5Doc(
  caller: LegacyCallerContext,
  collection: string,
  id: string
): Promise<void> {
  const col = assertPhase5Collection(collection);
  if (!id || !id.trim()) throw new ValidationError("Document id is required");
  await ensureCoreDbReady();
  assertPhase5WriteAccess(caller, col, "delete");
  await withSystemTx((tx) => deleteInTx(tx, col, id.trim()));
}

// ─── Atomic Domain Operations (Rewards Increment, Task Timeline) ────────────

export async function grantKamRewardAtomic(
  caller: LegacyCallerContext,
  data: {
    kamId: string;
    kamName: string;
    managerId: string;
    managerName: string;
    ticketId?: string;
    points: number;
    badgeType?: string;
    message: string;
  }
): Promise<{ rewardId: string; stats: Record<string, any> }> {
  if (!isAdminOrVendor(caller)) {
    throw new ForbiddenError("Vendor or Super Admin permissions are required to grant rewards.");
  }
  if (!data.kamId) throw new ValidationError("kamId is required");
  await ensureCoreDbReady();

  const rewardId = makeLegacyId();
  const points = Math.trunc(Number(data.points) || 0);

  return withSystemTx(async (tx) => {
    await upsertInTx(
      tx,
      "rewards",
      rewardId,
      { ...data, points, timestamp: new Date().toISOString() },
      false
    );

    const existingStats = await getOneInTx(tx, "user_reward_stats", data.kamId);
    const prevPoints = Number(existingStats?.totalPoints || 0);
    const prevBadges =
      existingStats?.badges && typeof existingStats.badges === "object" ? { ...existingStats.badges } : {};
    if (data.badgeType) {
      prevBadges[data.badgeType] = Number(prevBadges[data.badgeType] || 0) + 1;
    }

    const stats = await upsertInTx(
      tx,
      "user_reward_stats",
      data.kamId,
      {
        kamId: data.kamId,
        kamName: data.kamName || existingStats?.kamName || "",
        totalPoints: prevPoints + points,
        badges: prevBadges,
      },
      false
    );
    return { rewardId, stats };
  });
}

export async function appendSystemTaskTimeline(
  caller: LegacyCallerContext,
  taskId: string,
  input: {
    event: Record<string, unknown>;
    status?: string;
  }
): Promise<Record<string, any>> {
  if (!taskId || !taskId.trim()) throw new ValidationError("taskId is required");
  if (!isAdminOrVendor(caller) && caller.userType !== "employee") {
    throw new ForbiddenError("Insufficient permissions to update system task.");
  }
  await ensureCoreDbReady();

  return withSystemTx(async (tx) => {
    const existing = await getOneInTx(tx, "system_tasks", taskId.trim());
    if (!existing) throw new NotFoundError(`system_tasks/${taskId} not found`);

    const timeline = Array.isArray(existing.timeline) ? [...existing.timeline] : [];
    const safeEvent = sanitizeJsonSafe({
      id: Math.random().toString(36).slice(2, 11),
      ...input.event,
      createdAt: (input.event as any)?.createdAt || new Date().toISOString(),
    });
    timeline.push(safeEvent);

    return upsertInTx(
      tx,
      "system_tasks",
      taskId.trim(),
      {
        timeline,
        ...(input.status ? { status: input.status } : {}),
      },
      true
    );
  });
}

// ─── Trusted Server & Scoped Public Route Helpers ────────────────────────────

export async function systemListPhase5Docs(
  collection: Phase5Collection,
  opts?: { limit?: number }
): Promise<Array<Record<string, any>>> {
  assertPhase5Collection(collection);
  await ensureCoreDbReady();
  return withSystemTx((tx) => getAllInTx(tx, collection, opts));
}

export async function systemGetPhase5Doc(
  collection: Phase5Collection,
  id: string
): Promise<Record<string, any> | null> {
  assertPhase5Collection(collection);
  await ensureCoreDbReady();
  return withSystemTx((tx) => getOneInTx(tx, collection, id));
}

export async function systemCreatePhase5Doc(
  collection: Phase5Collection,
  data: Record<string, unknown>,
  explicitId?: string
): Promise<Record<string, any>> {
  assertPhase5Collection(collection);
  await ensureCoreDbReady();
  const id = makeLegacyId(explicitId);
  return withSystemTx((tx) => upsertInTx(tx, collection, id, data, false));
}

export async function systemSetPhase5Doc(
  collection: Phase5Collection,
  id: string,
  data: Record<string, unknown>,
  merge = true
): Promise<Record<string, any>> {
  assertPhase5Collection(collection);
  await ensureCoreDbReady();
  return withSystemTx((tx) => upsertInTx(tx, collection, id, data, merge));
}

export async function systemUpdatePhase5Doc(
  collection: Phase5Collection,
  id: string,
  data: Record<string, unknown>
): Promise<Record<string, any>> {
  assertPhase5Collection(collection);
  await ensureCoreDbReady();
  return withSystemTx(async (tx) => {
    const existing = await getOneInTx(tx, collection, id);
    if (!existing) throw new NotFoundError(`${collection}/${id} not found`);
    return upsertInTx(tx, collection, id, data, true);
  });
}

export async function systemListNotificationTargetUsers(): Promise<
  Array<{
    id: string;
    status: string;
    userType: string;
    companyIds: string[];
    companyId?: string;
    cafeteriaIds: string[];
    departments: string[];
    canViewTickets: boolean;
    devices?: Record<string, any>;
    fcmToken?: string;
  }>
> {
  await ensureCoreDbReady();
  return withSystemTx(async (tx) => {
    const res = await tx.query(
      `SELECT legacy_fs_id, status, user_type, company_ids, cafeteria_ids, flags, extra
       FROM core_iam.legacy_user_profiles
       WHERE status != 'inactive'`
    );
    return (res.rows as any[]).map((r) => {
      const flags = r.flags && typeof r.flags === "object" ? r.flags : {};
      const extra = r.extra && typeof r.extra === "object" ? r.extra : {};
      return {
        id: r.legacy_fs_id,
        status: r.status || "active",
        userType: r.user_type || "",
        companyIds: Array.isArray(r.company_ids) ? r.company_ids : [],
        companyId: extra.companyId ? String(extra.companyId) : undefined,
        cafeteriaIds: Array.isArray(r.cafeteria_ids) ? r.cafeteria_ids : [],
        departments: Array.isArray(extra.departments) ? extra.departments : [],
        canViewTickets: flags.canViewTickets !== false,
        devices: extra.devices && typeof extra.devices === "object" ? extra.devices : undefined,
        fcmToken: extra.fcmToken ? String(extra.fcmToken) : undefined,
      };
    });
  });
}

export async function publicFindPendingTechCandidateByEmail(email: string): Promise<Record<string, any> | null> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) return null;
  await ensureCoreDbReady();
  return withSystemTx(async (tx) => {
    const res = await tx.query(
      `SELECT * FROM hrms.legacy_tech_candidates
       WHERE lower(email) = $1 AND status = 'pending'
       ORDER BY created_at DESC LIMIT 1`,
      [cleanEmail]
    );
    return res.rows[0] ? mapStandardRow(res.rows[0]) : null;
  });
}
