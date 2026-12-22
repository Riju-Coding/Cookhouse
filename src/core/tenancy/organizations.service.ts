import { z } from "zod";
import { withSystemTx, withTenantTx } from "@/src/core/db/tenant-tx";
import { invalidateLegacyCollections } from "@/src/core/cache/legacy-collection-cache";
import type { OrgType, TenantContext } from "@/src/core/db/types";
import { encryptSecret, uuidv7 } from "@/src/core/security/crypto";
import { ConflictError, NotFoundError } from "@/src/core/errors/problem";
import { authorize } from "@/src/core/iam/policy";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { seedSystemPermissionSets } from "@/src/core/iam/permission-catalog";

export const SYSTEM_ROLE_TEMPLATES: Record<
  string,
  { name: string; orgType: OrgType | null; permissions: string[] }
> = {
  platform_super_admin: {
    name: "Platform Super Admin",
    orgType: "PLATFORM_OPERATOR",
    // Full founder/master access across all INhouseFM modules including HR & Payroll
    permissions: [
      "platform.tenant:provision",
      "platform.flags:manage",
      "org.location:manage",
      "org.location:read",
      "org.contract:manage",
      "org.contract:read",
      "iam.membership:manage",
      "iam.membership:read",
      "audit.log:read",
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "work.item:internal_note",
      "docs.vault:write",
      "docs.vault:read",
      "itsm.ticket:triage",
      "itsm.kb:publish",
      "projects.work:manage",
      "comms.channel:post",
      "itam.asset:manage",
      "grc.risk:manage",
      "devops.vault:manage",
      "devops.deploy:request",
      "devops.release:approve",
      "devops.release:test",
      "automation.flow:manage",
      "automation.flow:activate",
      "analytics.bi:read",
      "analytics.report:export",
      "secops.hardening:audit",
      "people.directory:read",
      "people.directory:manage",
      "people.hrms_config:manage",
      "hrms.employee:manage",
      "hrms.attendance:self",
      "hrms.leave:approve",
      "hrms.pii:read",
      "hrms.payroll:export",
    ],
  },
  internal_hr_exec: {
    name: "Internal HR & Payroll Executive",
    orgType: "PLATFORM_OPERATOR",
    permissions: [
      "iam.membership:read",
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "work.item:internal_note",
      "docs.vault:write",
      "docs.vault:read",
      "hrms.employee:manage",
      "hrms.attendance:self",
      "hrms.leave:approve",
      "hrms.pii:read",
      "hrms.payroll:export",
      "people.directory:read",
      "people.directory:manage",
      "people.hrms_config:manage",
      "audit.log:read",
    ],
  },
  internal_ops_manager: {
    name: "Internal Operations & Vendor Onboarding Manager",
    orgType: "PLATFORM_OPERATOR",
    permissions: [
      "org.location:manage",
      "org.location:read",
      "org.contract:manage",
      "org.contract:read",
      "iam.membership:read",
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "work.item:internal_note",
      "hrms.attendance:self",
      "people.directory:read",
      "analytics.bi:read",
      "platform.mail:send",
    ],
  },
  internal_finance_controller: {
    name: "Internal Finance & Billing Controller",
    orgType: "PLATFORM_OPERATOR",
    permissions: [
      "org.contract:read",
      "work.item:read",
      "work.item:approve",
      "analytics.bi:read",
      "analytics.report:export",
      "hrms.attendance:self",
      "audit.log:read",
    ],
  },
  internal_it_support: {
    name: "Internal IT & Service Desk Engineer",
    orgType: "PLATFORM_OPERATOR",
    permissions: [
      "org.location:read",
      "iam.membership:read",
      "work.item:create",
      "work.item:read",
      "work.item:internal_note",
      "itsm.ticket:triage",
      "itsm.kb:publish",
      "itam.asset:manage",
      "comms.channel:post",
      "hrms.attendance:self",
      "docs.vault:read",
      "platform.mail:send",
    ],
  },
  internal_developer: {
    name: "Internal Software Developer / DevOps",
    orgType: "PLATFORM_OPERATOR",
    permissions: [
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "work.item:internal_note",
      "projects.work:manage",
      "comms.channel:post",
      "itsm.ticket:triage",
      "itsm.kb:publish",
      "devops.deploy:request",
      "devops.release:approve",
      "devops.release:test",
      "people.directory:read",
      "hrms.attendance:self",
      "docs.vault:read",
    ],
  },
  internal_lead_developer: {
    name: "Main Developer / Principal Tech Lead",
    orgType: "PLATFORM_OPERATOR",
    permissions: [
      "org.location:read",
      "org.contract:read",
      "iam.membership:read",
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "work.item:internal_note",
      "docs.vault:write",
      "docs.vault:read",
      "itsm.ticket:triage",
      "itsm.kb:publish",
      "projects.work:manage",
      "comms.channel:post",
      "itam.asset:manage",
      "devops.vault:manage",
      "devops.deploy:request",
      "devops.release:approve",
      "devops.release:test",
      "platform.mail:manage",
      "automation.flow:manage",
      "analytics.bi:read",
      "people.directory:read",
      "hrms.attendance:self",
      "platform.mail:send",
      "platform.mail:approve",
    ],
  },
  internal_qa_tester: {
    name: "QA Tester",
    orgType: "PLATFORM_OPERATOR",
    // Tests releases on the testing environment and signs them off; cannot ship to Live.
    permissions: ["devops.release:test", "work.item:create", "work.item:read", "comms.channel:post"],
  },
  internal_employee: {
    name: "Internal INhouseFM Employee",
    orgType: "PLATFORM_OPERATOR",
    permissions: [
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "comms.channel:post",
      "hrms.attendance:self",
      "hrms.leave:approve",
      "docs.vault:read",
    ],
  },
  vendor_owner: {
    name: "Vendor Owner",
    orgType: "VENDOR",
    permissions: [
      "org.location:manage",
      "org.location:read",
      "org.contract:read",
      "iam.membership:manage",
      "iam.membership:read",
      "audit.log:read",
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "work.item:internal_note",
      "docs.vault:write",
      "docs.vault:read",
      "erp.vendor:manage",
      "erp.ingredient:manage",
      "erp.recipe:manage",
      "erp.costing:read",
      "erp.procurement:manage",
      "erp.procurement:approve",
      "erp.stock:ledger_write",
      "erp.production:manage",
      "erp.fssai:log",
      "erp.billing:manage",
      "vendor.menu:publish",
      "vendor.qr:redeem",
      "automation.flow:manage",
      "analytics.bi:read",
      "analytics.report:export",
      "people.directory:read",
      "people.directory:manage",
      "people.hrms_config:manage",
      "hrms.employee:manage",
      "hrms.attendance:self",
      "hrms.leave:approve",
      "hrms.pii:read",
      "hrms.payroll:export",
      "platform.mail:send",
    ],
  },
  vendor_hr_manager: {
    name: "Vendor HR & Workforce Compliance Manager",
    orgType: "VENDOR",
    permissions: [
      "org.location:read",
      "iam.membership:manage",
      "iam.membership:read",
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "docs.vault:write",
      "docs.vault:read",
      "erp.vendor:manage",
      "people.directory:read",
      "people.directory:manage",
      "people.hrms_config:manage",
      "hrms.employee:manage",
      "hrms.attendance:self",
      "hrms.leave:approve",
      "hrms.pii:read",
      "hrms.payroll:export",
      "platform.mail:send",
    ],
  },
  vendor_kitchen_manager: {
    name: "Vendor Kitchen Manager",
    orgType: "VENDOR",
    permissions: [
      "org.location:read",
      "org.contract:read",
      "work.item:create",
      "work.item:read",
      "work.item:internal_note",
      "docs.vault:write",
      "docs.vault:read",
      "erp.ingredient:manage",
      "erp.recipe:manage",
      "erp.stock:ledger_write",
      "erp.production:manage",
      "erp.fssai:log",
      "vendor.menu:publish",
      "vendor.qr:redeem",
      "people.directory:read",
      "hrms.attendance:self",
      "platform.mail:send",
    ],
  },
  vendor_executive_chef: {
    name: "Vendor Executive Chef & R&D",
    orgType: "VENDOR",
    permissions: [
      "org.location:read",
      "erp.ingredient:manage",
      "erp.recipe:manage",
      "erp.production:manage",
      "vendor.menu:publish",
      "hrms.attendance:self",
    ],
  },
  vendor_qa_officer: {
    name: "Vendor Food Safety & QA Officer",
    orgType: "VENDOR",
    permissions: [
      "org.location:read",
      "docs.vault:write",
      "docs.vault:read",
      "erp.fssai:log",
      "erp.production:manage",
      "people.directory:read",
      "hrms.attendance:self",
    ],
  },
  vendor_procurement_accounts: {
    name: "Vendor Procurement & GST Accounts",
    orgType: "VENDOR",
    permissions: [
      "org.location:read",
      "org.contract:read",
      "erp.costing:read",
      "erp.procurement:manage",
      "erp.stock:ledger_write",
      "erp.billing:manage",
      "analytics.bi:read",
      "analytics.report:export",
      "hrms.attendance:self",
    ],
  },
  vendor_site_supervisor: {
    name: "Vendor Site & Counter Supervisor",
    orgType: "VENDOR",
    permissions: [
      "org.location:read",
      "erp.production:manage",
      "erp.fssai:log",
      "vendor.qr:redeem",
      "people.directory:read",
      "hrms.attendance:self",
    ],
  },
  client_corp_admin: {
    name: "Client Corporate Admin",
    orgType: "CLIENT",
    permissions: [
      "org.location:manage",
      "org.location:read",
      "org.contract:read",
      "iam.membership:manage",
      "iam.membership:read",
      "audit.log:read",
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "work.item:internal_note",
      "docs.vault:write",
      "docs.vault:read",
      "client.employee:manage",
      "client.menu:approve",
      "client.meal:order",
      "client.guest:approve",
      "automation.flow:manage",
      "analytics.bi:read",
      "analytics.report:export",
      "client.mobile:self",
      "people.directory:read",
      "people.directory:manage",
      "people.hrms_config:manage",
      "hrms.employee:manage",
      "hrms.attendance:self",
      "hrms.leave:approve",
      "hrms.pii:read",
      "hrms.payroll:export",
      "platform.mail:send",
    ],
  },
  client_hr_admin: {
    name: "Client Corporate HR Admin",
    orgType: "CLIENT",
    permissions: [
      "org.location:read",
      "iam.membership:manage",
      "iam.membership:read",
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "client.employee:manage",
      "people.directory:read",
      "people.directory:manage",
      "people.hrms_config:manage",
      "hrms.employee:manage",
      "hrms.attendance:self",
      "hrms.leave:approve",
      "hrms.pii:read",
      "hrms.payroll:export",
      "platform.mail:send",
    ],
  },
  client_building_admin: {
    name: "Client Building Admin",
    orgType: "CLIENT",
    permissions: [
      "org.location:read",
      "org.contract:read",
      "work.item:create",
      "work.item:read",
      "work.item:approve",
      "docs.vault:read",
      "client.menu:approve",
      "client.guest:approve",
      "analytics.bi:read",
      "client.mobile:self",
      "people.directory:read",
    ],
  },
  client_finance_approver: {
    name: "Client Finance & Recon Approver",
    orgType: "CLIENT",
    permissions: [
      "org.contract:read",
      "work.item:read",
      "work.item:approve",
      "analytics.bi:read",
      "analytics.report:export",
      "people.directory:read",
    ],
  },
  client_employee: {
    name: "Client Corporate Employee",
    orgType: "CLIENT",
    permissions: [
      "org.location:read",
      "work.item:create",
      "work.item:read",
      "client.meal:order",
      "client.mobile:self",
      "hrms.attendance:self",
    ],
  },
  // Dedicated stock roles: their stock permissions come from permission sets
  // (see SYSTEM_ROLE_PERMISSION_SETS in src/core/iam/permission-catalog.ts).
  vendor_stock_viewer: {
    name: "Stock Viewer",
    orgType: "VENDOR",
    permissions: ["org.location:read"],
  },
  vendor_store_keeper: {
    name: "Store Keeper",
    orgType: "VENDOR",
    permissions: ["org.location:read"],
  },
  vendor_stock_controller: {
    name: "Stock Controller",
    orgType: "VENDOR",
    permissions: ["org.location:read"],
  },
};

/**
 * Idempotently seeds canonical system roles & permission mappings.
 */
export async function ensureSystemRolesSeeded(): Promise<Map<string, string>> {
  return withSystemTx(async (tx) => {
    // Several instances boot at once (serverless, dev workers): seed one at a time.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('inhousefm.seed_system_roles'))");

    // Set-based on purpose: this runs on every cold start, and one statement per row
    // (~350 round trips) is many seconds against a remote database.
    const templates = Object.entries(SYSTEM_ROLE_TEMPLATES);
    // roles_system_slug_key (0027) makes a concurrent duplicate impossible.
    await tx.query(
      `INSERT INTO core_iam.roles (id, tenant_id, name, slug, org_type_scope, is_system)
       SELECT t.id, NULL, t.name, t.slug, t.org_type::core_tenancy.org_type, true
       FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[]) AS t(id, name, slug, org_type)
       ON CONFLICT (slug) WHERE tenant_id IS NULL DO NOTHING`,
      [
        templates.map(() => uuidv7()),
        templates.map(([, spec]) => spec.name),
        templates.map(([slug]) => slug),
        templates.map(([, spec]) => spec.orgType),
      ]
    );

    const slugToId = new Map<string, string>();
    const existing = await tx.query<{ id: string; slug: string }>(
      "SELECT id, slug FROM core_iam.roles WHERE tenant_id IS NULL"
    );
    for (const row of existing.rows) {
      slugToId.set(row.slug, row.id);
    }

    // Only permissions the database knows: a permission added in code before its migration
    // has run must not stop every server from starting (role_permissions has a foreign key).
    const known = new Set((await tx.query<{ key: string }>("SELECT key FROM core_iam.permissions")).rows.map((r) => r.key));
    const pairs = templates.flatMap(([slug, spec]) =>
      spec.permissions.filter((permKey) => known.has(permKey)).map((permKey) => [slugToId.get(slug)!, permKey] as const)
    );
    await tx.query(
      `INSERT INTO core_iam.role_permissions (role_id, permission_key)
       SELECT * FROM unnest($1::uuid[], $2::text[])
       ON CONFLICT DO NOTHING`,
      [pairs.map((p) => p[0]), pairs.map((p) => p[1])]
    );

    await seedSystemPermissionSets(tx, slugToId);

    return slugToId;
  });
}

export const CreateOrganizationSchema = z.object({
  orgType: z.enum(["PLATFORM_OPERATOR", "VENDOR", "CLIENT"]),
  legalName: z.string().min(2).max(160),
  displayName: z.string().min(2).max(120),
  slug: z.string().regex(/^[a-z0-9-]+$/).min(2).max(60),
  gstin: z.string().length(15).optional(),
  pan: z.string().length(10).optional(),
  fssaiLicense: z.string().min(6).max(20).optional(),
  timezone: z.string().default("Asia/Kolkata"),
});

export async function provisionOrganization(
  ctx: TenantContext | null, // null ONLY during initial bootstrap test/setup
  rawInput: z.input<typeof CreateOrganizationSchema>
) {
  if (ctx) {
    authorize(ctx, "platform.tenant:provision");
  }
  const input = CreateOrganizationSchema.parse(rawInput);

  const legacyCacheResult = await withSystemTx(async (tx) => {
    const dup = await tx.query("SELECT id FROM core_tenancy.organizations WHERE slug = $1", [input.slug]);
    if (dup.rowCount > 0) {
      throw new ConflictError(`Organization slug '${input.slug}' already exists.`);
    }

    const id = uuidv7();
    const panEnc = input.pan ? encryptSecret(input.pan) : null;

    await tx.query(
      `INSERT INTO core_tenancy.organizations (
         id, org_type, legal_name, display_name, slug, gstin, pan_encrypted, fssai_license, timezone, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ACTIVE')`,
      [
        id,
        input.orgType,
        input.legalName,
        input.displayName,
        input.slug,
        input.gstin ?? null,
        panEnc,
        input.fssaiLicense ?? null,
        input.timezone,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: id,
      actorUserId: ctx?.userId ?? null,
      action: "organization.provisioned",
      resourceType: "organization",
      resourceId: id,
      ipAddress: ctx?.ipAddress,
      diff: { orgType: input.orgType, slug: input.slug, displayName: input.displayName },
    });

    return { id, ...input, pan: undefined, status: "ACTIVE" as const };
  });
  // The legacy companies/vendors/buildings lists read these tables through a cache.
  await invalidateLegacyCollections("phase3", ["companies", "vendors", "buildings"]);
  return legacyCacheResult;
}

export const CreateLocationSchema = z.object({
  parentId: z.string().uuid().optional(),
  locationKind: z.enum([
    "SITE",
    "BUILDING",
    "CAFETERIA",
    "COUNTER",
    "CENTRAL_KITCHEN",
    "SITE_KITCHEN",
    "WAREHOUSE",
    "COLD_ROOM",
  ]),
  name: z.string().min(2).max(120),
  code: z.string().max(32).optional(),
  geoLat: z.number().min(-90).max(90).optional(),
  geoLng: z.number().min(-180).max(180).optional(),
  geofenceM: z.number().int().positive().optional(),
  capacity: z.number().int().nonnegative().optional(),
});

export async function createLocation(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateLocationSchema>
) {
  authorize(ctx, "org.location:manage", { tenantId: ctx.tenantId });
  const input = CreateLocationSchema.parse(rawInput);

  const legacyCacheResult = await withTenantTx(ctx, async (tx) => {
    if (input.parentId) {
      const parentCheck = await tx.query(
        "SELECT id FROM core_tenancy.org_locations WHERE id = $1 AND tenant_id = $2",
        [input.parentId, ctx.tenantId]
      );
      if (parentCheck.rowCount === 0) {
        throw new NotFoundError("Parent location does not exist inside active organization.");
      }
    }

    const id = uuidv7();
    await tx.query(
      `INSERT INTO core_tenancy.org_locations (
         id, tenant_id, parent_id, location_kind, name, code, geo_lat, geo_lng, geofence_m, capacity
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        ctx.tenantId,
        input.parentId ?? null,
        input.locationKind,
        input.name,
        input.code ?? null,
        input.geoLat ?? null,
        input.geoLng ?? null,
        input.geofenceM ?? null,
        input.capacity ?? null,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "location.created",
      resourceType: "org_location",
      resourceId: id,
      ipAddress: ctx.ipAddress,
      diff: { name: input.name, kind: input.locationKind },
    });

    return { id, tenantId: ctx.tenantId, ...input };
  });
  // The legacy companies/vendors/buildings lists read these tables through a cache.
  await invalidateLegacyCollections("phase3", ["companies", "vendors", "buildings"]);
  return legacyCacheResult;
}

export async function listLocations(ctx: TenantContext) {
  authorize(ctx, "org.location:read", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      `SELECT id, tenant_id, parent_id, location_kind, name, code, geo_lat, geo_lng, geofence_m, capacity, is_active, created_at
       FROM core_tenancy.org_locations
       ORDER BY location_kind, name`
    );
    return res.rows;
  });
}

export const CreateContractSchema = z.object({
  vendorOrgId: z.string().uuid(),
  clientOrgId: z.string().uuid(),
  contractCode: z.string().min(2).max(50),
  taxMode: z.enum(["GST_5_NO_ITC", "GST_18_WITH_ITC"]),
  sacCode: z.string().default("996333"),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  mgPolicy: z.record(z.unknown()).default({}),
});

export async function createB2BContract(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateContractSchema>
) {
  authorize(ctx, "org.contract:manage");
  const input = CreateContractSchema.parse(rawInput);

  return withSystemTx(async (tx) => {
    const orgs = await tx.query<{ id: string; org_type: OrgType }>(
      "SELECT id, org_type FROM core_tenancy.organizations WHERE id IN ($1, $2)",
      [input.vendorOrgId, input.clientOrgId]
    );
    const vendor = orgs.rows.find((o) => o.id === input.vendorOrgId && o.org_type === "VENDOR");
    const client = orgs.rows.find((o) => o.id === input.clientOrgId && o.org_type === "CLIENT");
    if (!vendor || !client) {
      throw new NotFoundError("Valid VENDOR and CLIENT organizations are required to establish a contract.");
    }

    const id = uuidv7();
    await tx.query(
      `INSERT INTO core_tenancy.vendor_client_contracts (
         id, vendor_org_id, client_org_id, contract_code, tax_mode, sac_code, effective_from, effective_to, mg_policy_json, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, $9::jsonb, 'ACTIVE')`,
      [
        id,
        input.vendorOrgId,
        input.clientOrgId,
        input.contractCode,
        input.taxMode,
        input.sacCode,
        input.effectiveFrom,
        input.effectiveTo ?? null,
        JSON.stringify(input.mgPolicy),
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "contract.created",
      resourceType: "vendor_client_contract",
      resourceId: id,
      diff: { vendorOrgId: input.vendorOrgId, clientOrgId: input.clientOrgId, contractCode: input.contractCode },
    });

    return { id, ...input, status: "ACTIVE" as const };
  });
}

export async function listB2BContracts(ctx: TenantContext) {
  authorize(ctx, "org.contract:read");
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      `SELECT id, vendor_org_id, client_org_id, contract_code, tax_mode, sac_code, effective_from, effective_to, mg_policy_json, status
       FROM core_tenancy.vendor_client_contracts
       ORDER BY effective_from DESC`
    );
    return res.rows;
  });
}
