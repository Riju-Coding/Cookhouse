import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler, setAuthCookies } from "@/src/core/http/handler";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { ForbiddenError } from "@/src/core/errors/problem";
import { provisionOrganization, createLocation, ensureSystemRolesSeeded } from "@/src/core/tenancy/organizations.service";
import { createUserAccount, grantOrgMembership, loginWithPassword } from "@/src/core/iam/auth.service";

const BootstrapSchema = z.object({
  adminEmail: z.string().email(),
  // No default password: a default in source code is a shared secret anyone with the repo knows.
  adminPassword: z.string().min(12),
  adminName: z.string().min(2).default("Platform Architect"),
});

/**
 * First-time development bootstrap endpoint ONLY.
 * Hard-disabled in production, off unless INHOUSE_ALLOW_DEV_BOOTSTRAP=1 (local env files point at the
 * real Cloud SQL database), and blocked once the admin account exists.
 */
export const POST = withApiHandler({ requireAuth: false }, async ({ req, ipAddress }) => {
  if (process.env.NODE_ENV === "production") {
    throw new ForbiddenError("Bootstrap endpoint is permanently disabled in production.");
  }
  if (process.env.INHOUSE_ALLOW_DEV_BOOTSTRAP !== "1") {
    throw new ForbiddenError("Dev bootstrap is disabled. Set INHOUSE_ALLOW_DEV_BOOTSTRAP=1 against a throwaway database only.");
  }
  await ensureCoreDbReady();

  const input = BootstrapSchema.parse(await req.json().catch(() => ({})));
  const existingUser = await withSystemTx((tx) =>
    tx.query("SELECT id FROM core_iam.users WHERE lower(email) = lower($1) LIMIT 1", [input.adminEmail])
  );
  if (existingUser.rowCount > 0) {
    throw new ForbiddenError("Dev admin account already exists. Click Sign In (Server IAM) instead.");
  }

  await ensureSystemRolesSeeded();

  const existingOrgs = await withSystemTx((tx) =>
    tx.query<{ id: string; org_type: string; display_name: string; slug: string }>(
      "SELECT id, org_type::text, display_name, slug FROM core_tenancy.organizations ORDER BY created_at ASC"
    )
  );

  const findOrg = (type: string, preferredSlug?: string) =>
    existingOrgs.rows.find((o) => o.org_type === type && (!preferredSlug || o.slug === preferredSlug)) ??
    existingOrgs.rows.find((o) => o.org_type === type);

  const opOrgRow = findOrg("PLATFORM_OPERATOR");
  const opOrg = opOrgRow
    ? { id: opOrgRow.id, displayName: opOrgRow.display_name, slug: opOrgRow.slug }
    : await provisionOrganization(null, {
        orgType: "PLATFORM_OPERATOR",
        legalName: "INhouseFM Technologies Pvt Ltd",
        displayName: "INhouseFM HQ (Operator)",
        slug: "inhousefm-hq",
        timezone: "Asia/Kolkata",
      });

  const vendorRow = findOrg("VENDOR", "cookhouse-primary-vendor");
  const vendorOrg = vendorRow
    ? { id: vendorRow.id, displayName: vendorRow.display_name, slug: vendorRow.slug }
    : await provisionOrganization(null, {
        orgType: "VENDOR",
        legalName: "Cookhouse Hospitality Services Pvt Ltd",
        displayName: "Cookhouse Kitchens (Vendor)",
        slug: "cookhouse-vendor",
        fssaiLicense: "11524001000999",
        timezone: "Asia/Kolkata",
      });

  const clientRow = findOrg("CLIENT");
  const clientOrg = clientRow
    ? { id: clientRow.id, displayName: clientRow.display_name, slug: clientRow.slug }
    : await provisionOrganization(null, {
        orgType: "CLIENT",
        legalName: "Vertex Corporate Tech Park India Pvt Ltd",
        displayName: "Vertex Tech Park (Client)",
        slug: "vertex-client",
        timezone: "Asia/Kolkata",
      });

  const adminUser = await createUserAccount({
    email: input.adminEmail,
    fullName: input.adminName,
    password: input.adminPassword,
  });

  await grantOrgMembership(null, {
    userId: adminUser.id,
    tenantId: opOrg.id,
    roleSlugs: ["platform_super_admin"],
    scopedLocationIds: [],
    department: "Platform Architecture",
    designation: "Principal Admin",
  });
  await grantOrgMembership(null, {
    userId: adminUser.id,
    tenantId: vendorOrg.id,
    roleSlugs: ["vendor_owner"],
    scopedLocationIds: [],
    designation: "Vendor Director",
  });
  await grantOrgMembership(null, {
    userId: adminUser.id,
    tenantId: clientOrg.id,
    roleSlugs: ["client_corp_admin"],
    scopedLocationIds: [],
    designation: "Client Ops Lead",
  });

  const session = await loginWithPassword({
    email: input.adminEmail,
    password: input.adminPassword,
    preferredTenantId: opOrg.id,
    ipAddress,
  });

  if (session.status !== "AUTHENTICATED") {
    return NextResponse.json(session, { status: 202 });
  }

  // Create initial sample site ONLY if starter client org was newly provisioned
  if (!clientRow) {
    const operatorCtx = {
      tenantId: clientOrg.id,
      userId: adminUser.id,
      orgType: "CLIENT" as const,
      membershipId: "",
      roleSlugs: ["client_corp_admin"],
      permissions: new Set(["org.location:manage"]),
      scopedLocationIds: [],
      traceId: "bootstrap",
    };
    await createLocation(operatorCtx, { locationKind: "SITE", name: "Pune Hinjewadi Campus", code: "PNQ-01" });
  }

  const res = NextResponse.json({
    status: "BOOTSTRAPPED",
    seededOrgs: [opOrg, vendorOrg, clientOrg],
    activeTenant: session.activeTenant,
    availableTenants: session.availableTenants,
  });
  setAuthCookies(res, { accessToken: session.accessToken, refreshToken: session.refreshToken });
  return res;
});
