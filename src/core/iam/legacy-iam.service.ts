import type { NextRequest } from "next/server";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import { resolveTenantContextFromToken } from "@/src/core/iam/auth.service";
import { verifyFirebaseIdTokenServer } from "@/src/core/iam/firebase-bridge";
import { ACCESS_COOKIE_NAME, CSRF_COOKIE_NAME } from "@/src/core/http/handler";
import { uuidv7 } from "@/src/core/security/crypto";
import { loadUserPermissionsAcrossMemberships, routesForPermissions } from "@/src/core/iam/permission-catalog";

export type LegacyUserType = "super_admin" | "vendor_staff" | "company_user" | "employee";

export interface LegacyUserRecord {
  id: string;
  coreUserId?: string | null;
  firebaseUid?: string | null;
  name: string;
  email: string;
  phone: string;
  userType: LegacyUserType;
  roleId: string;
  roleKey: string;
  vendorId: string;
  companyIds: string[];
  buildingIds: string[];
  cafeteriaIds: string[];
  managerId: string;
  status: "active" | "inactive";
  permissions?: Record<string, boolean>;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface LegacyRoleRecord {
  id: string;
  name: string;
  key: string;
  userType: LegacyUserType;
  permissions: Record<string, boolean>;
  status: "active" | "inactive";
  isSystem: boolean;
  entityId?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface LegacyPermissionRecord {
  id: string;
  name: string;
  key: string;
  description: string;
  pageName: string;
  status: "active" | "inactive";
  createdAt?: string;
  updatedAt?: string;
}

export interface LegacyAccessPathRecord {
  id: string;
  userType: LegacyUserType;
  roleId?: string | null;
  userId?: string | null;
  entityId?: string | null;
  entityName?: string | null;
  allowedRoutes: string[];
  deniedRoutes: string[];
  label: string;
  status: "active" | "inactive";
  updatedBy: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface LegacyCallerContext {
  coreUserId: string | null;
  legacyUserId: string;
  email: string | null;
  userType: LegacyUserType;
  isSuperAdmin: boolean;
  isAdminManager: boolean;
  vendorId: string;
  companyIds: string[];
  /**
   * Effective core permissions (role permissions + permission sets + unexpired grants).
   * Cookie sessions: the active organization. Firebase sessions: all active memberships.
   */
  permissions?: ReadonlySet<string>;
}

export const SUPER_ADMIN_EMAIL = "it-team@cookhouse.in";

/** Super admins can do everything; everyone else needs the permission explicitly. */
export function callerCan(caller: LegacyCallerContext, permissionKey: string): boolean {
  return caller.isSuperAdmin || Boolean(caller.permissions?.has(permissionKey));
}

export function assertCallerCan(caller: LegacyCallerContext, permissionKey: string): void {
  if (!callerCan(caller, permissionKey)) {
    throw new ForbiddenError(`You do not have permission for this action (${permissionKey}).`, "MISSING_PERMISSION");
  }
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
] as const;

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
] as const;

function mapUserRow(row: Record<string, any>): LegacyUserRecord {
  const flags = (row.flags && typeof row.flags === "object" ? row.flags : {}) as Record<string, unknown>;
  const extra = (row.extra && typeof row.extra === "object" ? row.extra : {}) as Record<string, unknown>;
  return {
    id: row.legacy_fs_id,
    coreUserId: row.core_user_id ?? null,
    firebaseUid: row.firebase_uid ?? null,
    name: row.name ?? "",
    email: row.email ?? "",
    phone: row.phone ?? "",
    userType: (row.user_type || "company_user") as LegacyUserType,
    roleId: row.role_id ?? "",
    roleKey: row.role_key ?? "",
    vendorId: row.vendor_id ?? "",
    companyIds: Array.isArray(row.company_ids) ? row.company_ids : [],
    buildingIds: Array.isArray(row.building_ids) ? row.building_ids : [],
    cafeteriaIds: Array.isArray(row.cafeteria_ids) ? row.cafeteria_ids : [],
    managerId: row.manager_id ?? "",
    status: row.status === "inactive" ? "inactive" : "active",
    ...flags,
    ...extra,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : undefined,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

function mapRoleRow(row: Record<string, any>): LegacyRoleRecord {
  return {
    id: row.legacy_fs_id,
    name: row.name ?? "",
    key: row.key ?? "",
    userType: (row.user_type || "super_admin") as LegacyUserType,
    permissions: row.permissions && typeof row.permissions === "object" ? row.permissions : {},
    status: row.status === "inactive" ? "inactive" : "active",
    isSystem: Boolean(row.is_system),
    entityId: row.entity_id ?? null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : undefined,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

function mapPermissionRow(row: Record<string, any>): LegacyPermissionRecord {
  return {
    id: row.legacy_fs_id,
    name: row.name ?? "",
    key: row.key ?? "",
    description: row.description ?? "",
    pageName: row.page_name ?? "",
    status: row.status === "inactive" ? "inactive" : "active",
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : undefined,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

function mapAccessPathRow(row: Record<string, any>): LegacyAccessPathRecord {
  return {
    id: row.legacy_fs_id,
    userType: (row.user_type || "company_user") as LegacyUserType,
    roleId: row.role_id ?? null,
    userId: row.user_id ?? null,
    entityId: row.entity_id ?? null,
    entityName: row.entity_name ?? null,
    allowedRoutes: Array.isArray(row.allowed_routes) ? row.allowed_routes : [],
    deniedRoutes: Array.isArray(row.denied_routes) ? row.denied_routes : [],
    label: row.label ?? "",
    status: row.status === "inactive" ? "inactive" : "active",
    updatedBy: row.updated_by ?? "",
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : undefined,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

function splitFlagsAndExtra(input: Record<string, unknown>, baseFlags: Record<string, unknown> = {}, baseExtra: Record<string, unknown> = {}) {
  const flags: Record<string, unknown> = { ...baseFlags };
  const extra: Record<string, unknown> = { ...baseExtra };
  for (const k of FLAG_KEYS) {
    if (input[k] !== undefined) flags[k] = Boolean(input[k]);
  }
  for (const k of EXTRA_KEYS) {
    if (input[k] !== undefined) extra[k] = input[k];
  }
  return { flags, extra };
}

// ─── PRIVILEGE GUARDS ─────────────────────────────────────────────────────────

const LEGACY_USER_TYPES: readonly LegacyUserType[] = ["super_admin", "vendor_staff", "company_user", "employee"];

/** User types only a super admin may grant (full access / internal staff). */
const PRIVILEGED_USER_TYPES: ReadonlySet<LegacyUserType> = new Set<LegacyUserType>(["super_admin", "employee"]);

/**
 * Fields a user may change on their own profile without being an admin manager.
 * Everything that affects access (type, role, org scope, status, flags, email) is excluded.
 */
const SELF_EDITABLE_KEYS: ReadonlySet<string> = new Set([
  "name",
  "phone",
  "complianceDocuments",
  "registeredDeviceId",
  "registeredDeviceModel",
  "registeredDeviceAt",
  "devices",
  "fcmToken",
  "tokenUpdatedAt",
]);

export function parseLegacyUserType(raw: unknown): LegacyUserType {
  const value = String(raw ?? "").trim();
  if ((LEGACY_USER_TYPES as readonly string[]).includes(value)) return value as LegacyUserType;
  throw new ValidationError(`User type must be one of: ${LEGACY_USER_TYPES.join(", ")}.`);
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v)) : [];
}

/** Same visibility rule as listLegacyUsers, plus vendor staff managing client users of their companies (users page). */
function isLegacyUserInCallerScope(caller: LegacyCallerContext, row: Record<string, any>): boolean {
  if (caller.isSuperAdmin) return true;
  if (row.legacy_fs_id === caller.legacyUserId) return true;
  const rowCompanies = asStringArray(row.company_ids);
  const overlapsCaller = rowCompanies.some((c) => caller.companyIds.includes(c));
  if (caller.userType === "vendor_staff" && caller.vendorId) {
    return row.vendor_id === caller.vendorId || (row.user_type === "company_user" && overlapsCaller);
  }
  if (caller.userType === "company_user" && caller.companyIds.length > 0) {
    return overlapsCaller;
  }
  return false;
}

/**
 * Checks the record an admin manager is about to write: no privileged user type,
 * and the user stays inside the caller's own vendor / companies.
 */
export function assertLegacyUserAssignable(
  caller: LegacyCallerContext,
  next: { userType: LegacyUserType; vendorId: string; companyIds: string[] }
): void {
  if (caller.isSuperAdmin) return;
  if (PRIVILEGED_USER_TYPES.has(next.userType)) {
    throw new ForbiddenError("Only a super admin can grant this user type.");
  }
  if (next.userType === "vendor_staff") {
    if (caller.userType !== "vendor_staff" || !caller.vendorId || next.vendorId !== caller.vendorId) {
      throw new ForbiddenError("You can only manage staff of your own vendor.");
    }
    return;
  }
  // company_user
  const outside = next.companyIds.filter((c) => !caller.companyIds.includes(c));
  if (next.companyIds.length === 0 || outside.length > 0) {
    throw new ForbiddenError("You can only assign companies you are assigned to.");
  }
}

/** Roles are shared across vendors/companies: privileged or system roles are super-admin only. */
function assertCanManageLegacyRole(caller: LegacyCallerContext, userType: LegacyUserType, isSystem: boolean): void {
  if (caller.isSuperAdmin) return;
  if (PRIVILEGED_USER_TYPES.has(userType) || isSystem) {
    throw new ForbiddenError("Only a super admin can manage this role.");
  }
}

function newLegacyId(): string {
  return `pg_${uuidv7().replace(/-/g, "").slice(0, 20)}`;
}

/**
 * Resolves the authenticated caller from either an INhouseFM session cookie/JWT
 * or a server-verified Firebase ID token Bearer header.
 */
export async function resolveLegacyCaller(
  req: NextRequest,
  opts: { requireCsrfOnCookieWrite?: boolean; traceId?: string; ipAddress?: string } = {}
): Promise<LegacyCallerContext> {
  const authHeader = req.headers.get("authorization");
  const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  const cookieToken = req.cookies.get(ACCESS_COOKIE_NAME)?.value ?? null;

  // Enforce CSRF double-submit when cookie auth is used without Bearer token on state-changing routes
  if (
    opts.requireCsrfOnCookieWrite &&
    !bearer &&
    cookieToken &&
    !["GET", "HEAD", "OPTIONS"].includes(req.method)
  ) {
    const csrfCookie = req.cookies.get(CSRF_COOKIE_NAME)?.value;
    const csrfHeader = req.headers.get("x-csrf-token");
    if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
      throw new ForbiddenError("Invalid or missing CSRF verification token.", "CSRF_FAILED");
    }
  }

  let matchedEmail: string | null = null;
  let matchedCoreUserId: string | null = null;
  let matchedFirebaseUid: string | null = null;
  let isPlatformAdminToken = false;
  let tokenPermissions: ReadonlySet<string> | null = null;

  // 1. Try INhouseFM session token (Bearer or cookie)
  const inhouseToken = cookieToken || bearer;
  if (inhouseToken) {
    try {
      const ctx = await resolveTenantContextFromToken(inhouseToken, {
        traceId: opts.traceId ?? "legacy-iam",
        ipAddress: opts.ipAddress ?? "127.0.0.1",
      });
      matchedCoreUserId = ctx.userId;
      isPlatformAdminToken = ctx.roleSlugs.includes("platform_super_admin");
      tokenPermissions = ctx.permissions;
    } catch {
      if (!bearer) {
        throw new UnauthorizedError("Invalid or expired session.");
      }
    }
  }

  // 2. Fall back to Firebase ID token verification when Bearer token was provided
  if (!matchedCoreUserId && bearer) {
    try {
      const claims = await verifyFirebaseIdTokenServer(bearer);
      matchedFirebaseUid = claims.uid;
      matchedEmail = claims.email?.toLowerCase() ?? null;
    } catch {
      throw new UnauthorizedError("Invalid authentication credentials.");
    }
  }

  if (!matchedCoreUserId && !matchedFirebaseUid && !matchedEmail) {
    throw new UnauthorizedError("Authentication required.");
  }

  return withSystemTx(async (tx) => {
    const res = await tx.query<Record<string, any>>(
      `SELECT * FROM core_iam.legacy_user_profiles
       WHERE ($1::uuid IS NOT NULL AND core_user_id = $1)
          OR ($2::text IS NOT NULL AND (firebase_uid = $2 OR legacy_fs_id = $2))
          OR ($3::text IS NOT NULL AND lower(email) = lower($3))
       ORDER BY updated_at DESC
       LIMIT 1`,
      [matchedCoreUserId, matchedFirebaseUid, matchedEmail]
    );
    const legacy = res.rows[0];
    if (!legacy && !matchedCoreUserId) {
      throw new ForbiddenError("User profile is not provisioned in Cloud SQL.");
    }

    let coreEmail = matchedEmail;
    if (!coreEmail && matchedCoreUserId) {
      const cu = await tx.query<{ email: string }>("SELECT email FROM core_iam.users WHERE id = $1", [matchedCoreUserId]);
      coreEmail = cu.rows[0]?.email?.toLowerCase() ?? null;
    }

    const email = (legacy?.email || coreEmail || null) as string | null;
    const userType = (legacy?.user_type || (isPlatformAdminToken ? "super_admin" : "company_user")) as LegacyUserType;
    const isSuperAdmin =
      isPlatformAdminToken ||
      userType === "super_admin" ||
      (email ? email.toLowerCase() === SUPER_ADMIN_EMAIL : false);

    if (legacy && legacy.status === "inactive" && !isSuperAdmin) {
      throw new ForbiddenError("Account is disabled. Contact your administrator.");
    }

    const isAdminManager =
      isSuperAdmin ||
      ["vendor_owner", "vendor_hr_manager", "client_corp_admin", "KEY_ACCOUNT_MANAGER"].includes(
        String(legacy?.role_key || "")
      ) ||
      Boolean(legacy?.flags?.canApproveRequests);

    const coreUserId: string | null = matchedCoreUserId ?? legacy?.core_user_id ?? null;
    const permissions =
      tokenPermissions ?? (coreUserId ? await loadUserPermissionsAcrossMemberships(tx, coreUserId) : new Set<string>());

    return {
      coreUserId,
      permissions,
      legacyUserId: legacy?.legacy_fs_id || matchedCoreUserId || matchedFirebaseUid || "",
      email,
      userType,
      isSuperAdmin,
      isAdminManager,
      vendorId: legacy?.vendor_id || "",
      companyIds: Array.isArray(legacy?.company_ids) ? legacy.company_ids : [],
    };
  });
}

/**
 * Resolves the caller's full UserProfile, merged Role + Flag permissions, and allowed routes
 * directly from Cloud SQL `core_iam.legacy_*` tables.
 */
export async function getLegacySessionProfile(caller: LegacyCallerContext) {
  return withSystemTx(async (tx) => {
    const userRes = await tx.query<Record<string, any>>(
      `SELECT * FROM core_iam.legacy_user_profiles
       WHERE legacy_fs_id = $1
          OR ($2::uuid IS NOT NULL AND core_user_id = $2)
          OR ($3::text IS NOT NULL AND lower(email) = lower($3))
       ORDER BY updated_at DESC
       LIMIT 1`,
      [caller.legacyUserId, caller.coreUserId, caller.email]
    );

    let profile: LegacyUserRecord;
    if (userRes.rows[0]) {
      profile = mapUserRow(userRes.rows[0]);
    } else if (caller.coreUserId) {
      const cuRes = await tx.query<{ id: string; email: string; full_name: string; phone_e164: string | null; status: string }>(
        "SELECT id, email, full_name, phone_e164, status FROM core_iam.users WHERE id = $1",
        [caller.coreUserId]
      );
      const cu = cuRes.rows[0];
      if (!cu) throw new NotFoundError("Authenticated user not found.");
      profile = {
        id: cu.id,
        coreUserId: cu.id,
        name: cu.full_name,
        email: cu.email,
        phone: cu.phone_e164 ?? "",
        userType: caller.userType,
        roleId: "",
        roleKey: caller.isSuperAdmin ? "SUPER_ADMIN" : "",
        vendorId: "",
        companyIds: [],
        buildingIds: [],
        cafeteriaIds: [],
        managerId: "",
        status: cu.status === "ACTIVE" ? "active" : "inactive",
      };
    } else {
      throw new NotFoundError("User profile not found.");
    }

    const permissions: Record<string, boolean> = {};
    if (profile.roleId) {
      const roleRes = await tx.query<Record<string, any>>(
        "SELECT permissions FROM core_iam.legacy_roles WHERE legacy_fs_id = $1 LIMIT 1",
        [profile.roleId]
      );
      const rolePerms = roleRes.rows[0]?.permissions;
      if (rolePerms && typeof rolePerms === "object") {
        Object.assign(permissions, rolePerms);
      }
    }

    if (profile.canRequestChanges === true) permissions["CAN_REQUEST_CHANGES"] = true;
    if (profile.canRequestMealPlanAssignment === true) permissions["CAN_REQUEST_MEAL_PLAN_ASSIGNMENT"] = true;
    if (profile.canRequestStructureUpdates === true) permissions["CAN_REQUEST_STRUCTURE_CHANGES"] = true;
    if (profile.canCutStructureItems === true) permissions["CAN_CUT_STRUCTURE_ITEMS"] = true;
    if (profile.canApproveStructureRequests === true) permissions["CAN_APPROVE_STRUCTURE_REQUESTS"] = true;
    if (profile.canApproveRequests === true) permissions["CAN_APPROVE_REQUESTS"] = true;

    // Core permission keys (e.g. "stock.purchase:create") so the UI can show only allowed actions.
    for (const key of caller.permissions ?? []) permissions[key] = true;

    profile.permissions = permissions;

    const isSuperAdmin =
      profile.userType === "super_admin" ||
      profile.email.toLowerCase() === SUPER_ADMIN_EMAIL ||
      caller.isSuperAdmin;

    let allowedRoutes: string[] = [];
    if (isSuperAdmin) {
      allowedRoutes = ["__ALL__"];
    } else if (profile.roleKey === "DEVELOPER") {
      allowedRoutes = ["/admin", "/admin/task-manager", "/admin/ticketing"];
    } else if (profile.userType === "employee") {
      allowedRoutes = ["/admin", "/admin/task-manager"];
    } else {
      const entityId =
        profile.userType === "vendor_staff" && profile.vendorId
          ? profile.vendorId
          : profile.userType === "company_user" && profile.companyIds.length > 0
            ? profile.companyIds[0]
            : null;

      if (!entityId && !profile.roleId) {
        allowedRoutes = ["/admin"];
      } else {
        const pathsRes = await tx.query<Record<string, any>>(
          "SELECT * FROM core_iam.legacy_access_paths WHERE status = 'active'"
        );
        const routes = new Set<string>();
        const denied = new Set<string>();
        for (const row of pathsRes.rows) {
          const matchesUser = row.user_id === profile.id;
          const matchesRole = profile.roleId ? row.role_id === profile.roleId : false;
          const matchesType =
            !profile.roleId && row.user_type === profile.userType && !row.user_id && !row.role_id;
          const matchesEntity = row.entity_id ? row.entity_id === entityId : true;
          if (!matchesEntity) continue;
          if (!matchesUser && !matchesType && !matchesRole) continue;
          for (const r of Array.isArray(row.allowed_routes) ? row.allowed_routes : []) routes.add(r);
          for (const r of Array.isArray(row.denied_routes) ? row.denied_routes : []) denied.add(r);
        }
        for (const r of denied) routes.delete(r);
        routes.add("/admin");
        allowedRoutes = Array.from(routes);
      }
    }

    if (!isSuperAdmin && caller.permissions) {
      const merged = new Set(allowedRoutes);
      for (const route of routesForPermissions(caller.permissions)) merged.add(route);
      merged.add("/admin");
      allowedRoutes = Array.from(merged);
    }

    return { profile, allowedRoutes, isSuperAdmin };
  });
}

export interface LegacyAccountCheckOutput {
  exists: boolean;
  userId?: string;
  name?: string;
  userType?: LegacyUserType;
  status?: "active" | "inactive";
  hasFirebaseUid?: boolean;
  entityName?: string | null;
}

/**
 * Minimal pre-login / self-registration check (never returns PII or user lists).
 */
export async function checkLegacyAccountByEmail(
  email: string,
  expectedUserType?: LegacyUserType
): Promise<LegacyAccountCheckOutput> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return { exists: false };

  return withSystemTx(async (tx) => {
    const res = await tx.query<Record<string, any>>(
      `SELECT legacy_fs_id, name, user_type, status, firebase_uid, vendor_id, company_ids
       FROM core_iam.legacy_user_profiles
       WHERE lower(email) = lower($1)
         AND ($2::text IS NULL OR user_type = $2)
       ORDER BY updated_at DESC
       LIMIT 1`,
      [normalized, expectedUserType ?? null]
    );
    const row = res.rows[0];
    if (!row) {
      return { exists: false };
    }

    let entityName: string | null = null;
    if (row.user_type === "vendor_staff" && row.vendor_id) {
      const org = await tx.query<{ display_name: string }>(
        "SELECT display_name FROM core_tenancy.organizations WHERE legacy_fs_id = $1 LIMIT 1",
        [row.vendor_id]
      );
      entityName = org.rows[0]?.display_name ?? null;
    } else if (row.user_type === "company_user" && Array.isArray(row.company_ids) && row.company_ids[0]) {
      const org = await tx.query<{ display_name: string }>(
        "SELECT display_name FROM core_tenancy.organizations WHERE legacy_fs_id = $1 LIMIT 1",
        [row.company_ids[0]]
      );
      entityName = org.rows[0]?.display_name ?? null;
    }

    return {
      exists: true,
      userId: row.legacy_fs_id,
      name: row.name || "",
      userType: row.user_type as LegacyUserType,
      status: row.status === "inactive" ? "inactive" : "active",
      hasFirebaseUid: Boolean(row.firebase_uid),
      entityName,
    };
  });
}

export async function linkLegacyFirebaseRegistration(input: {
  userId: string;
  firebaseUid: string;
  name?: string;
}) {
  return withSystemTx(async (tx) => {
    const res = await tx.query<Record<string, any>>(
      `UPDATE core_iam.legacy_user_profiles
       SET firebase_uid = $2,
           name = COALESCE(NULLIF($3, ''), name),
           updated_at = now()
       WHERE legacy_fs_id = $1
       RETURNING core_user_id, email`,
      [input.userId, input.firebaseUid, input.name ?? ""]
    );
    const row = res.rows[0];
    if (!row) throw new NotFoundError("Account not found.");
    if (row.core_user_id) {
      await tx.query(
        "UPDATE core_iam.users SET firebase_uid = $2, full_name = COALESCE(NULLIF($3, ''), full_name) WHERE id = $1",
        [row.core_user_id, input.firebaseUid, input.name ?? ""]
      );
    }
    return { linked: true };
  });
}

// ─── USERS CRUD ───────────────────────────────────────────────────────────────

export async function listLegacyUsers(
  caller: LegacyCallerContext,
  filter?: { vendorId?: string; companyId?: string }
): Promise<LegacyUserRecord[]> {
  return withSystemTx(async (tx) => {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filter?.vendorId) {
      params.push(filter.vendorId);
      clauses.push(`vendor_id = $${params.length}`);
    }
    if (filter?.companyId) {
      params.push(JSON.stringify([filter.companyId]));
      clauses.push(`company_ids @> $${params.length}::jsonb`);
    }

    if (!caller.isSuperAdmin) {
      if (caller.userType === "vendor_staff" && caller.vendorId) {
        params.push(caller.vendorId);
        clauses.push(`vendor_id = $${params.length}`);
      } else if (caller.userType === "company_user" && caller.companyIds.length > 0) {
        params.push(caller.companyIds);
        clauses.push(`EXISTS (SELECT 1 FROM jsonb_array_elements_text(company_ids) cid WHERE cid = ANY($${params.length}::text[]))`);
      } else {
        params.push(caller.legacyUserId);
        clauses.push(`legacy_fs_id = $${params.length}`);
      }
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const res = await tx.query<Record<string, any>>(
      `SELECT * FROM core_iam.legacy_user_profiles ${whereSql} ORDER BY lower(name) ASC, created_at ASC`,
      params
    );
    return res.rows.map(mapUserRow);
  });
}

export async function createLegacyUser(
  caller: LegacyCallerContext,
  data: Record<string, unknown>
): Promise<LegacyUserRecord> {
  if (!caller.isAdminManager) {
    throw new ForbiddenError("Insufficient permissions to create users.");
  }

  return withSystemTx(async (tx) => {
    const id = typeof data.id === "string" && data.id ? data.id : newLegacyId();
    const emailRaw = String(data.email || "").trim().toLowerCase();
    const email = emailRaw && emailRaw.includes("@") ? emailRaw : null;
    const name = String(data.name || email?.split("@")[0] || "Staff Member").trim();
    const phone = String(data.phone || "").trim();
    const status = data.status === "inactive" ? "inactive" : "active";
    const userType = parseLegacyUserType(data.userType || "company_user");
    const vendorId = String(data.vendorId || (caller.isSuperAdmin ? "" : userType === "vendor_staff" ? caller.vendorId : ""));
    assertLegacyUserAssignable(caller, {
      userType,
      vendorId,
      companyIds: asStringArray(data.companyIds),
    });

    let coreUserId: string | null = null;
    if (email) {
      const existing = await tx.query<{ id: string }>(
        "SELECT id FROM core_iam.users WHERE lower(email) = lower($1) LIMIT 1",
        [email]
      );
      if (existing.rows[0]) {
        coreUserId = existing.rows[0].id;
      } else {
        coreUserId = uuidv7();
        await tx.query(
          `INSERT INTO core_iam.users (id, email, full_name, status)
           VALUES ($1, $2, $3, $4)`,
          [coreUserId, email, name, status === "inactive" ? "DISABLED" : "ACTIVE"]
        );
      }
    }

    const { flags, extra } = splitFlagsAndExtra(data);
    const res = await tx.query<Record<string, any>>(
      `INSERT INTO core_iam.legacy_user_profiles (
         legacy_fs_id, core_user_id, email, firebase_uid, name, phone, user_type,
         role_id, role_key, vendor_id, company_ids, building_ids, cafeteria_ids,
         manager_id, status, flags, extra
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14, $15, $16::jsonb, $17::jsonb)
       RETURNING *`,
      [
        id,
        coreUserId,
        email,
        typeof data.firebaseUid === "string" ? data.firebaseUid : null,
        name,
        phone,
        userType,
        String(data.roleId || ""),
        String(data.roleKey || ""),
        vendorId,
        JSON.stringify(Array.isArray(data.companyIds) ? data.companyIds : []),
        JSON.stringify(Array.isArray(data.buildingIds) ? data.buildingIds : []),
        JSON.stringify(Array.isArray(data.cafeteriaIds) ? data.cafeteriaIds : []),
        String(data.managerId || ""),
        status,
        JSON.stringify(flags),
        JSON.stringify(extra),
      ]
    );
    return mapUserRow(res.rows[0]);
  });
}

export async function updateLegacyUser(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, unknown>
): Promise<LegacyUserRecord> {
  const isSelfEdit = caller.legacyUserId === id;
  if (!caller.isAdminManager && !isSelfEdit) {
    throw new ForbiddenError("Insufficient permissions to update this user.");
  }
  if (!caller.isAdminManager) {
    // Self-service: only personal/device fields. Never type, role, scope, status, flags or email.
    const blocked = Object.keys(data).filter((k) => data[k] !== undefined && !SELF_EDITABLE_KEYS.has(k));
    if (blocked.length > 0) {
      throw new ForbiddenError(`You cannot change these fields on your own profile: ${blocked.join(", ")}.`);
    }
  }

  return withSystemTx(async (tx) => {
    const existingRes = await tx.query<Record<string, any>>(
      "SELECT * FROM core_iam.legacy_user_profiles WHERE legacy_fs_id = $1 LIMIT 1",
      [id]
    );
    const existing = existingRes.rows[0];
    if (!existing) throw new NotFoundError("User not found.");

    if (caller.isAdminManager && !caller.isSuperAdmin) {
      if (!isLegacyUserInCallerScope(caller, existing)) {
        throw new NotFoundError("User not found.");
      }
      if (PRIVILEGED_USER_TYPES.has(existing.user_type as LegacyUserType) && !isSelfEdit) {
        throw new ForbiddenError("Only a super admin can change this user.");
      }
      const touchesAccess = ["userType", "vendorId", "companyIds"].some((k) => data[k] !== undefined);
      if (touchesAccess) {
        assertLegacyUserAssignable(caller, {
          userType: parseLegacyUserType(data.userType !== undefined ? data.userType : existing.user_type),
          vendorId: String(data.vendorId !== undefined ? data.vendorId || "" : existing.vendor_id || ""),
          companyIds: asStringArray(data.companyIds !== undefined ? data.companyIds : existing.company_ids),
        });
      }
    } else if (data.userType !== undefined) {
      parseLegacyUserType(data.userType);
    }

    const { flags, extra } = splitFlagsAndExtra(data, existing.flags || {}, existing.extra || {});
    const emailRaw = data.email !== undefined ? String(data.email || "").trim().toLowerCase() : existing.email;
    const nextEmail = emailRaw && emailRaw.includes("@") ? emailRaw : null;
    const nextName = data.name !== undefined ? String(data.name || "") : existing.name;
    const nextStatus =
      data.status !== undefined ? (data.status === "inactive" ? "inactive" : "active") : existing.status;

    const updated = await tx.query<Record<string, any>>(
      `UPDATE core_iam.legacy_user_profiles SET
         name = $2,
         email = $3,
         phone = $4,
         user_type = $5,
         role_id = $6,
         role_key = $7,
         vendor_id = $8,
         company_ids = $9::jsonb,
         building_ids = $10::jsonb,
         cafeteria_ids = $11::jsonb,
         manager_id = $12,
         status = $13,
         flags = $14::jsonb,
         extra = $15::jsonb,
         firebase_uid = COALESCE($16, firebase_uid),
         updated_at = now()
       WHERE legacy_fs_id = $1
       RETURNING *`,
      [
        id,
        nextName,
        nextEmail,
        data.phone !== undefined ? String(data.phone || "") : existing.phone,
        data.userType !== undefined ? String(data.userType) : existing.user_type,
        data.roleId !== undefined ? String(data.roleId || "") : existing.role_id,
        data.roleKey !== undefined ? String(data.roleKey || "") : existing.role_key,
        data.vendorId !== undefined ? String(data.vendorId || "") : existing.vendor_id,
        JSON.stringify(data.companyIds !== undefined ? data.companyIds : existing.company_ids),
        JSON.stringify(data.buildingIds !== undefined ? data.buildingIds : existing.building_ids),
        JSON.stringify(data.cafeteriaIds !== undefined ? data.cafeteriaIds : existing.cafeteria_ids),
        data.managerId !== undefined ? String(data.managerId || "") : existing.manager_id,
        nextStatus,
        JSON.stringify(flags),
        JSON.stringify(extra),
        typeof data.firebaseUid === "string" ? data.firebaseUid : null,
      ]
    );

    if (existing.core_user_id) {
      await tx.query(
        "UPDATE core_iam.users SET full_name = $2, status = $3 WHERE id = $1",
        [existing.core_user_id, nextName || existing.name, nextStatus === "inactive" ? "DISABLED" : "ACTIVE"]
      );
    }

    return mapUserRow(updated.rows[0]);
  });
}

export async function deleteLegacyUser(caller: LegacyCallerContext, id: string): Promise<void> {
  if (!caller.isAdminManager) {
    throw new ForbiddenError("Insufficient permissions to delete users.");
  }
  await withSystemTx(async (tx) => {
    if (!caller.isSuperAdmin) {
      const target = await tx.query<Record<string, any>>(
        "SELECT legacy_fs_id, user_type, vendor_id, company_ids FROM core_iam.legacy_user_profiles WHERE legacy_fs_id = $1",
        [id]
      );
      const row = target.rows[0];
      if (!row || !isLegacyUserInCallerScope(caller, row)) throw new NotFoundError("User not found.");
      if (PRIVILEGED_USER_TYPES.has(row.user_type as LegacyUserType)) {
        throw new ForbiddenError("Only a super admin can delete this user.");
      }
    }
    const res = await tx.query(
      "DELETE FROM core_iam.legacy_user_profiles WHERE legacy_fs_id = $1 RETURNING core_user_id",
      [id]
    );
    if (res.rowCount === 0) throw new NotFoundError("User not found.");
    const coreId = res.rows[0]?.core_user_id;
    if (coreId) {
      await tx.query("UPDATE core_iam.users SET status = 'DISABLED' WHERE id = $1", [coreId]);
    }
  });
}

// ─── ROLES CRUD ───────────────────────────────────────────────────────────────

export async function listLegacyRoles(filter?: {
  userType?: string;
  entityId?: string | null;
  hasEntityFilter?: boolean;
}): Promise<LegacyRoleRecord[]> {
  return withSystemTx(async (tx) => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.userType) {
      params.push(filter.userType);
      clauses.push(`user_type = $${params.length}`);
    }
    if (filter?.hasEntityFilter) {
      if (filter.entityId === null) {
        clauses.push("entity_id IS NULL");
      } else if (filter.entityId !== undefined) {
        params.push(filter.entityId);
        clauses.push(`entity_id = $${params.length}`);
      }
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const res = await tx.query<Record<string, any>>(
      `SELECT * FROM core_iam.legacy_roles ${whereSql} ORDER BY lower(name) ASC`,
      params
    );
    return res.rows.map(mapRoleRow);
  });
}

export async function createLegacyRole(
  caller: LegacyCallerContext,
  data: Record<string, unknown>
): Promise<LegacyRoleRecord> {
  if (!caller.isAdminManager) throw new ForbiddenError("Insufficient permissions to create roles.");
  if (data.userType === undefined || data.userType === "") {
    throw new ValidationError("Choose which user type this role is for.");
  }
  const roleUserType = parseLegacyUserType(data.userType);
  assertCanManageLegacyRole(caller, roleUserType, Boolean(data.isSystem));
  return withSystemTx(async (tx) => {
    const id = typeof data.id === "string" && data.id ? data.id : newLegacyId();
    const res = await tx.query<Record<string, any>>(
      `INSERT INTO core_iam.legacy_roles (
         legacy_fs_id, name, key, user_type, permissions, status, is_system, entity_id
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
       RETURNING *`,
      [
        id,
        String(data.name || ""),
        String(data.key || ""),
        roleUserType,
        JSON.stringify(data.permissions && typeof data.permissions === "object" ? data.permissions : {}),
        data.status === "inactive" ? "inactive" : "active",
        Boolean(data.isSystem),
        typeof data.entityId === "string" ? data.entityId : null,
      ]
    );
    return mapRoleRow(res.rows[0]);
  });
}

export async function updateLegacyRole(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, unknown>
): Promise<LegacyRoleRecord> {
  if (!caller.isAdminManager) throw new ForbiddenError("Insufficient permissions to update roles.");
  return withSystemTx(async (tx) => {
    const curRes = await tx.query<Record<string, any>>(
      "SELECT * FROM core_iam.legacy_roles WHERE legacy_fs_id = $1",
      [id]
    );
    const cur = curRes.rows[0];
    if (!cur) throw new NotFoundError("Role not found.");
    const nextUserType = parseLegacyUserType(data.userType !== undefined ? data.userType : cur.user_type);
    assertCanManageLegacyRole(caller, cur.user_type as LegacyUserType, Boolean(cur.is_system));
    assertCanManageLegacyRole(caller, nextUserType, data.isSystem !== undefined ? Boolean(data.isSystem) : Boolean(cur.is_system));

    const res = await tx.query<Record<string, any>>(
      `UPDATE core_iam.legacy_roles SET
         name = $2,
         key = $3,
         user_type = $4,
         permissions = $5::jsonb,
         status = $6,
         is_system = $7,
         entity_id = $8,
         updated_at = now()
       WHERE legacy_fs_id = $1
       RETURNING *`,
      [
        id,
        data.name !== undefined ? String(data.name) : cur.name,
        data.key !== undefined ? String(data.key) : cur.key,
        nextUserType,
        JSON.stringify(data.permissions !== undefined ? data.permissions : cur.permissions),
        data.status !== undefined ? (data.status === "inactive" ? "inactive" : "active") : cur.status,
        data.isSystem !== undefined ? Boolean(data.isSystem) : cur.is_system,
        data.entityId !== undefined ? (data.entityId ? String(data.entityId) : null) : cur.entity_id,
      ]
    );
    return mapRoleRow(res.rows[0]);
  });
}

export async function deleteLegacyRole(caller: LegacyCallerContext, id: string): Promise<void> {
  if (!caller.isAdminManager) throw new ForbiddenError("Insufficient permissions to delete roles.");
  await withSystemTx(async (tx) => {
    const cur = await tx.query<{ is_system: boolean; user_type: string }>(
      "SELECT is_system, user_type FROM core_iam.legacy_roles WHERE legacy_fs_id = $1",
      [id]
    );
    if (!cur.rows[0]) throw new NotFoundError("Role not found.");
    assertCanManageLegacyRole(caller, cur.rows[0].user_type as LegacyUserType, cur.rows[0].is_system);
    if (cur.rows[0].is_system) throw new ForbiddenError("System roles cannot be deleted.");
    await tx.query("DELETE FROM core_iam.legacy_roles WHERE legacy_fs_id = $1", [id]);
  });
}

// ─── PERMISSIONS CRUD ─────────────────────────────────────────────────────────

export async function listLegacyPermissions(): Promise<LegacyPermissionRecord[]> {
  return withSystemTx(async (tx) => {
    const res = await tx.query<Record<string, any>>(
      "SELECT * FROM core_iam.legacy_permissions ORDER BY lower(page_name) ASC, lower(name) ASC"
    );
    return res.rows.map(mapPermissionRow);
  });
}

export async function createLegacyPermission(
  caller: LegacyCallerContext,
  data: Record<string, unknown>
): Promise<LegacyPermissionRecord> {
  if (!caller.isSuperAdmin) throw new ForbiddenError("Only Super Admin can create permissions.");
  return withSystemTx(async (tx) => {
    const id = typeof data.id === "string" && data.id ? data.id : newLegacyId();
    const res = await tx.query<Record<string, any>>(
      `INSERT INTO core_iam.legacy_permissions (
         legacy_fs_id, name, key, description, page_name, status
       ) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        id,
        String(data.name || ""),
        String(data.key || ""),
        String(data.description || ""),
        String(data.pageName || ""),
        data.status === "inactive" ? "inactive" : "active",
      ]
    );
    return mapPermissionRow(res.rows[0]);
  });
}

export async function updateLegacyPermission(
  caller: LegacyCallerContext,
  id: string,
  data: Record<string, unknown>
): Promise<LegacyPermissionRecord> {
  if (!caller.isSuperAdmin) throw new ForbiddenError("Only Super Admin can update permissions.");
  return withSystemTx(async (tx) => {
    const curRes = await tx.query<Record<string, any>>(
      "SELECT * FROM core_iam.legacy_permissions WHERE legacy_fs_id = $1",
      [id]
    );
    const cur = curRes.rows[0];
    if (!cur) throw new NotFoundError("Permission not found.");

    const res = await tx.query<Record<string, any>>(
      `UPDATE core_iam.legacy_permissions SET
         name = $2,
         key = $3,
         description = $4,
         page_name = $5,
         status = $6,
         updated_at = now()
       WHERE legacy_fs_id = $1
       RETURNING *`,
      [
        id,
        data.name !== undefined ? String(data.name) : cur.name,
        data.key !== undefined ? String(data.key) : cur.key,
        data.description !== undefined ? String(data.description) : cur.description,
        data.pageName !== undefined ? String(data.pageName) : cur.page_name,
        data.status !== undefined ? (data.status === "inactive" ? "inactive" : "active") : cur.status,
      ]
    );
    return mapPermissionRow(res.rows[0]);
  });
}

export async function deleteLegacyPermission(caller: LegacyCallerContext, id: string): Promise<void> {
  if (!caller.isSuperAdmin) throw new ForbiddenError("Only Super Admin can delete permissions.");
  await withSystemTx(async (tx) => {
    const res = await tx.query("DELETE FROM core_iam.legacy_permissions WHERE legacy_fs_id = $1", [id]);
    if (res.rowCount === 0) throw new NotFoundError("Permission not found.");
  });
}

// ─── ACCESS PATHS CRUD ────────────────────────────────────────────────────────

export async function listLegacyAccessPaths(filter?: {
  userType?: string;
  entityId?: string;
  status?: string;
}): Promise<LegacyAccessPathRecord[]> {
  return withSystemTx(async (tx) => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.userType) {
      params.push(filter.userType);
      clauses.push(`user_type = $${params.length}`);
    }
    if (filter?.entityId) {
      params.push(filter.entityId);
      clauses.push(`entity_id = $${params.length}`);
    }
    if (filter?.status) {
      params.push(filter.status);
      clauses.push(`status = $${params.length}`);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const res = await tx.query<Record<string, any>>(
      `SELECT * FROM core_iam.legacy_access_paths ${whereSql} ORDER BY created_at ASC`,
      params
    );
    return res.rows.map(mapAccessPathRow);
  });
}

export async function saveLegacyAccessPath(
  caller: LegacyCallerContext,
  data: Record<string, unknown> & { id?: string }
): Promise<LegacyAccessPathRecord> {
  if (!caller.isSuperAdmin && !caller.isAdminManager) {
    throw new ForbiddenError("Insufficient permissions to manage access paths.");
  }

  return withSystemTx(async (tx) => {
    const existingId = typeof data.id === "string" && data.id ? data.id : null;
    if (existingId) {
      const curRes = await tx.query<Record<string, any>>(
        "SELECT * FROM core_iam.legacy_access_paths WHERE legacy_fs_id = $1",
        [existingId]
      );
      const cur = curRes.rows[0];
      if (!cur) throw new NotFoundError("Access path not found.");

      const res = await tx.query<Record<string, any>>(
        `UPDATE core_iam.legacy_access_paths SET
           user_type = $2,
           role_id = $3,
           user_id = $4,
           entity_id = $5,
           entity_name = $6,
           allowed_routes = $7::jsonb,
           denied_routes = $8::jsonb,
           label = $9,
           status = $10,
           updated_by = $11,
           updated_at = now()
         WHERE legacy_fs_id = $1
         RETURNING *`,
        [
          existingId,
          data.userType !== undefined ? String(data.userType) : cur.user_type,
          data.roleId !== undefined ? (data.roleId ? String(data.roleId) : null) : cur.role_id,
          data.userId !== undefined ? (data.userId ? String(data.userId) : null) : cur.user_id,
          data.entityId !== undefined ? (data.entityId ? String(data.entityId) : null) : cur.entity_id,
          data.entityName !== undefined ? (data.entityName ? String(data.entityName) : null) : cur.entity_name,
          JSON.stringify(data.allowedRoutes !== undefined ? data.allowedRoutes : cur.allowed_routes),
          JSON.stringify(data.deniedRoutes !== undefined ? data.deniedRoutes : cur.denied_routes),
          data.label !== undefined ? String(data.label) : cur.label,
          data.status !== undefined ? (data.status === "inactive" ? "inactive" : "active") : cur.status,
          data.updatedBy !== undefined ? String(data.updatedBy) : cur.updated_by,
        ]
      );
      return mapAccessPathRow(res.rows[0]);
    }

    const newId = newLegacyId();
    const res = await tx.query<Record<string, any>>(
      `INSERT INTO core_iam.legacy_access_paths (
         legacy_fs_id, user_type, role_id, user_id, entity_id, entity_name,
         allowed_routes, denied_routes, label, status, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11)
       RETURNING *`,
      [
        newId,
        String(data.userType || "company_user"),
        data.roleId ? String(data.roleId) : null,
        data.userId ? String(data.userId) : null,
        data.entityId ? String(data.entityId) : null,
        data.entityName ? String(data.entityName) : null,
        JSON.stringify(Array.isArray(data.allowedRoutes) ? data.allowedRoutes : []),
        JSON.stringify(Array.isArray(data.deniedRoutes) ? data.deniedRoutes : []),
        String(data.label || ""),
        data.status === "inactive" ? "inactive" : "active",
        String(data.updatedBy || caller.email || caller.legacyUserId),
      ]
    );
    return mapAccessPathRow(res.rows[0]);
  });
}

export async function deleteLegacyAccessPath(caller: LegacyCallerContext, id: string): Promise<void> {
  if (!caller.isSuperAdmin && !caller.isAdminManager) {
    throw new ForbiddenError("Insufficient permissions to delete access paths.");
  }
  await withSystemTx(async (tx) => {
    const res = await tx.query("DELETE FROM core_iam.legacy_access_paths WHERE legacy_fs_id = $1", [id]);
    if (res.rowCount === 0) throw new NotFoundError("Access path not found.");
  });
}
