import type { SqlClient } from "@/src/core/db/types";
import { uuidv7 } from "@/src/core/security/crypto";

/**
 * System Permission Sets: reusable bundles of permissions that roles are built from.
 * Keys follow `<module>.<feature>:<action>`. Sets only ever ADD access.
 */
export const SYSTEM_PERMISSION_SETS: Record<string, { name: string; description: string; permissions: string[] }> = {
  stock_viewer: {
    name: "Stock: Viewer",
    description: "Read-only view of opening stock, purchases, issues and the closing ledger.",
    permissions: ["stock.opening:view", "stock.purchase:view", "stock.issue:view", "stock.ledger:view"],
  },
  stock_store_keeper: {
    name: "Stock: Store Keeper",
    description: "Day-to-day store work: record and correct purchases and issues.",
    permissions: [
      "stock.opening:view",
      "stock.purchase:view",
      "stock.purchase:create",
      "stock.purchase:edit",
      "stock.issue:view",
      "stock.issue:create",
      "stock.issue:edit",
      "stock.ledger:view",
    ],
  },
  stock_controller: {
    name: "Stock: Controller",
    description: "Full stock control: opening stock, deletions, Excel imports and exports.",
    permissions: [
      "stock.opening:view",
      "stock.opening:edit",
      "stock.purchase:view",
      "stock.purchase:create",
      "stock.purchase:edit",
      "stock.purchase:delete",
      "stock.issue:view",
      "stock.issue:create",
      "stock.issue:edit",
      "stock.issue:delete",
      "stock.ledger:view",
      "stock.import:run",
      "stock.report:export",
      "stock.department:manage",
    ],
  },
  stock_approver: {
    name: "Stock: Change Approver",
    description:
      "Approves changes to stock entries older than yesterday and reviews the stock change log. Holders get an email for every back-dated change.",
    permissions: ["stock.change:approve", "stock.ledger:view"],
  },
};

/**
 * Which permission sets each system role template includes. Stock access comes only from
 * the dedicated stock roles (and owner / procurement): broad roles such as Kitchen Manager
 * are held by most vendor staff and must not carry stock costs or edit rights.
 */
export const SYSTEM_ROLE_PERMISSION_SETS: Record<string, string[]> = {
  vendor_owner: ["stock_controller", "stock_approver"],
  vendor_procurement_accounts: ["stock_controller"],
  vendor_stock_controller: ["stock_controller"],
  vendor_store_keeper: ["stock_store_keeper"],
  vendor_stock_viewer: ["stock_viewer"],
};

/**
 * Admin pages unlocked by a permission. The menu (allowedRoutes) is derived from these
 * for non-super-admin users, so a page appears exactly when its view permission is held.
 */
export const PERMISSION_ROUTES: ReadonlyArray<{ route: string; anyOf: readonly string[] }> = [
  {
    route: "/admin/stock-management",
    anyOf: ["stock.ledger:view", "stock.purchase:view", "stock.issue:view", "stock.opening:view", "stock.change:approve"],
  },
  {
    route: "/admin/inhouse-devops-pm",
    anyOf: ["devops.release:test", "devops.deploy:request", "devops.release:approve", "devops.vault:manage"],
  },
  { route: "/admin/mail-settings", anyOf: ["platform.mail:manage", "platform.mail:send", "platform.mail:approve"] },
  { route: "/admin/people", anyOf: ["people.directory:read", "people.directory:manage"] },
];

export function routesForPermissions(permissions: ReadonlySet<string>): string[] {
  return PERMISSION_ROUTES.filter((r) => r.anyOf.some((k) => permissions.has(k))).map((r) => r.route);
}

/** Union of effective permissions over every ACTIVE membership of a user (all organizations). */
export async function loadUserPermissionsAcrossMemberships(tx: SqlClient, userId: string): Promise<Set<string>> {
  const memberships = await tx.query<{ id: string }>(
    `SELECT m.id FROM core_iam.org_memberships m
     JOIN core_tenancy.organizations o ON o.id = m.tenant_id
     WHERE m.user_id = $1 AND m.status = 'ACTIVE' AND o.status = 'ACTIVE'`,
    [userId]
  );
  const all = new Set<string>();
  for (const m of memberships.rows) {
    const { permissions } = await loadEffectivePermissions(tx, m.id);
    for (const p of permissions) all.add(p);
  }
  return all;
}

/** The platform super admin role holds every permission in the catalog, current and future. */
export const FULL_ACCESS_ROLE_SLUG = "platform_super_admin";

/**
 * Idempotently seeds system permission sets, links them to system roles and grants the
 * full-access role every catalog permission. Runs inside ensureSystemRolesSeeded on boot.
 */
export async function seedSystemPermissionSets(tx: SqlClient, roleSlugToId: Map<string, string>): Promise<void> {
  const known = await tx.query<{ key: string }>("SELECT key FROM core_iam.permissions");
  const catalog = new Set(known.rows.map((r) => r.key));

  // Set-based: runs on every cold start (see ensureSystemRolesSeeded).
  const sets = Object.entries(SYSTEM_PERMISSION_SETS);
  await tx.query(
    `INSERT INTO core_iam.permission_sets (id, tenant_id, slug, name, description, is_system)
     SELECT t.id, NULL, t.slug, t.name, t.description, true
     FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[]) AS t(id, slug, name, description)
     ON CONFLICT DO NOTHING`,
    [
      sets.map(() => uuidv7()),
      sets.map(([slug]) => slug),
      sets.map(([, spec]) => spec.name),
      sets.map(([, spec]) => spec.description),
    ]
  );
  const existing = await tx.query<{ id: string; slug: string }>(
    "SELECT id, slug FROM core_iam.permission_sets WHERE tenant_id IS NULL"
  );
  const setIds = new Map(existing.rows.map((r) => [r.slug, r.id]));

  const items = sets.flatMap(([slug, spec]) =>
    spec.permissions.filter((key) => catalog.has(key)).map((key) => [setIds.get(slug)!, key] as const)
  );
  await tx.query(
    `INSERT INTO core_iam.permission_set_items (set_id, permission_key)
     SELECT * FROM unnest($1::uuid[], $2::text[])
     ON CONFLICT DO NOTHING`,
    [items.map((i) => i[0]), items.map((i) => i[1])]
  );

  const links = Object.entries(SYSTEM_ROLE_PERMISSION_SETS).flatMap(([roleSlug, setSlugs]) => {
    const roleId = roleSlugToId.get(roleSlug);
    if (!roleId) return [];
    return setSlugs.filter((setSlug) => setIds.has(setSlug)).map((setSlug) => [roleId, setIds.get(setSlug)!] as const);
  });
  await tx.query(
    `INSERT INTO core_iam.role_permission_sets (role_id, set_id)
     SELECT * FROM unnest($1::uuid[], $2::uuid[])
     ON CONFLICT DO NOTHING`,
    [links.map((l) => l[0]), links.map((l) => l[1])]
  );

  const fullAccessRoleId = roleSlugToId.get(FULL_ACCESS_ROLE_SLUG);
  if (fullAccessRoleId) {
    await tx.query(
      `INSERT INTO core_iam.role_permissions (role_id, permission_key)
       SELECT $1, key FROM core_iam.permissions
       ON CONFLICT DO NOTHING`,
      [fullAccessRoleId]
    );
  }
}

/**
 * Effective permissions of one membership: role permissions + role permission sets
 * + unexpired direct grants (single permissions or whole sets). Expired role assignments are ignored.
 */
export async function loadEffectivePermissions(
  tx: SqlClient,
  membershipId: string
): Promise<{ roleSlugs: string[]; permissions: Set<string> }> {
  const roles = await tx.query<{ slug: string }>(
    `SELECT DISTINCT r.slug
     FROM core_iam.membership_roles mr
     JOIN core_iam.roles r ON r.id = mr.role_id
     WHERE mr.membership_id = $1 AND (mr.expires_at IS NULL OR mr.expires_at > now())`,
    [membershipId]
  );
  const perms = await tx.query<{ permission_key: string }>(
    `WITH active_roles AS (
       SELECT mr.role_id FROM core_iam.membership_roles mr
       WHERE mr.membership_id = $1 AND (mr.expires_at IS NULL OR mr.expires_at > now())
     ),
     active_grants AS (
       SELECT g.permission_key, g.set_id FROM core_iam.membership_permission_grants g
       WHERE g.membership_id = $1 AND (g.expires_at IS NULL OR g.expires_at > now())
     )
     SELECT rp.permission_key FROM core_iam.role_permissions rp JOIN active_roles ar ON ar.role_id = rp.role_id
     UNION
     SELECT psi.permission_key FROM core_iam.role_permission_sets rps
       JOIN active_roles ar ON ar.role_id = rps.role_id
       JOIN core_iam.permission_set_items psi ON psi.set_id = rps.set_id
     UNION
     SELECT ag.permission_key FROM active_grants ag WHERE ag.permission_key IS NOT NULL
     UNION
     SELECT psi.permission_key FROM active_grants ag
       JOIN core_iam.permission_set_items psi ON psi.set_id = ag.set_id`,
    [membershipId]
  );
  return {
    roleSlugs: roles.rows.map((r) => r.slug),
    permissions: new Set(perms.rows.map((p) => p.permission_key)),
  };
}
