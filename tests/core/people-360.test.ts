import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { OrgType, TenantContext } from "@/src/core/db/types";
import { ensureSystemRolesSeeded, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import { createUserAccount, grantOrgMembership } from "@/src/core/iam/auth.service";
import { encryptSecret, uuidv7 } from "@/src/core/security/crypto";
import { canSeePay, getPerson360, listPeople } from "@/src/core/iam/people-360.service";

function ctxFor(tenantId: string, userId: string, orgType: OrgType, roleSlugs: string[], permissions: string[]): TenantContext {
  return { tenantId, userId, orgType, membershipId: uuidv7(), roleSlugs, permissions: new Set(permissions), scopedLocationIds: [], traceId: "t-p360" };
}

describe("People 360", () => {
  const ids: Record<string, string> = {};
  let superAdmin: TenantContext;
  let vendorHr: TenantContext;
  let vendorOwner: TenantContext;
  let clientAdmin: TenantContext;
  let cook: TenantContext;

  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();

    const op = await provisionOrganization(null, { orgType: "PLATFORM_OPERATOR", legalName: "INhouseFM", displayName: "INhouseFM", slug: "p3-op" });
    const vendor = await provisionOrganization(null, { orgType: "VENDOR", legalName: "Cookhouse", displayName: "Cookhouse", slug: "p3-vendor" });
    const demo = await provisionOrganization(null, { orgType: "CLIENT", legalName: "Demo Client", displayName: "Demo Client", slug: "p3-demo" });
    Object.assign(ids, { op: op.id, vendor: vendor.id, demo: demo.id });

    const mk = async (key: string, email: string, name: string, tenantId: string, role: string) => {
      const u = await createUserAccount({ email, fullName: name, password: "Saffron-Kitchen-48-Store" });
      await grantOrgMembership(null, { userId: u.id, tenantId, roleSlugs: [role] });
      ids[key] = u.id;
    };
    await mk("admin", "it@p3.test", "IT Team", op.id, "platform_super_admin");
    await mk("hr", "hr@cookhouse-p3.test", "Vendor HR", vendor.id, "vendor_hr_manager");
    await mk("owner", "owner@cookhouse-p3.test", "Vendor Owner", vendor.id, "vendor_owner");
    await mk("cook", "cook@cookhouse-p3.test", "Ravi Cook", vendor.id, "vendor_site_supervisor");
    await mk("clientAdmin", "admin@demo-p3.test", "Demo Admin", demo.id, "client_corp_admin");
    // A consultant who works for Cookhouse and also holds a Demo Client login.
    await mk("both", "both@p3.test", "Asha Both", vendor.id, "vendor_qa_officer");
    await grantOrgMembership(null, { userId: ids.both, tenantId: demo.id, roleSlugs: ["client_employee"] });

    // Ravi has an employee record with a salary, and one direct grant.
    await withSystemTx(async (tx) => {
      const emp = uuidv7();
      ids.emp = emp;
      await tx.query(
        `INSERT INTO people.unified_employees (id, tenant_id, ecosystem_type, user_id, employee_code, full_name)
         VALUES ($1, $2, 'VENDOR', $3, 'VND-001', 'Ravi Cook')`,
        [emp, vendor.id, ids.cook]
      );
      await tx.query(
        `INSERT INTO hrms_restricted.compensation_structures (id, tenant_id, unified_employee_id, breakup_enc, bank_account_enc, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [uuidv7(), vendor.id, emp, encryptSecret(JSON.stringify({ monthlyCtcInr: 30000, annualCtcInr: 360000, grossEarningsInr: 28200 })),
         encryptSecret("123456789012"), ids.admin]
      );
      const m = (await tx.query<{ id: string }>("SELECT id FROM core_iam.org_memberships WHERE user_id = $1 AND tenant_id = $2", [ids.cook, vendor.id])).rows[0];
      await tx.query(
        `INSERT INTO core_iam.membership_permission_grants (id, membership_id, permission_key, reason, granted_by)
         VALUES ($1, $2, 'platform.mail:send', 'Sends the daily stock card', $3)`,
        [uuidv7(), m.id, ids.admin]
      );
    });

    superAdmin = ctxFor(op.id, ids.admin, "PLATFORM_OPERATOR", ["platform_super_admin"], []);
    vendorHr = ctxFor(vendor.id, ids.hr, "VENDOR", ["vendor_hr_manager"], ["people.directory:read", "hrms.payroll:export"]);
    vendorOwner = ctxFor(vendor.id, ids.owner, "VENDOR", ["vendor_owner"], ["people.directory:read", "hrms.payroll:export"]);
    clientAdmin = ctxFor(demo.id, ids.clientAdmin, "CLIENT", ["client_corp_admin"], ["people.directory:read"]);
    cook = ctxFor(vendor.id, ids.cook, "VENDOR", ["vendor_site_supervisor"], []);
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("platform super admin sees everyone in every organisation", async () => {
    const list = await listPeople(superAdmin);
    expect(list.scope).toBe("platform");
    expect(list.people.map((p) => p.name)).toEqual(
      expect.arrayContaining(["IT Team", "Vendor HR", "Vendor Owner", "Ravi Cook", "Demo Admin", "Asha Both"])
    );
    expect(list.orgs.map((o) => o.name)).toEqual(expect.arrayContaining(["Cookhouse", "Demo Client", "INhouseFM"]));
    const both = list.people.find((p) => p.name === "Asha Both")!;
    expect(both.memberships.map((m) => m.orgName).sort()).toEqual(["Cookhouse", "Demo Client"]);
    const onlyDemo = await listPeople(superAdmin, { orgId: ids.demo });
    expect(onlyDemo.people.map((p) => p.name).sort()).toEqual(["Asha Both", "Demo Admin"]);
  });

  it("a vendor sees only its own employees, a company only its own, and never the other side's membership", async () => {
    const vendorList = await listPeople(vendorOwner);
    expect(vendorList.scope).toBe("organisation");
    expect(vendorList.orgs).toEqual([]);
    expect(vendorList.people.map((p) => p.name).sort()).toEqual(["Asha Both", "Ravi Cook", "Vendor HR", "Vendor Owner"]);
    expect(vendorList.people.find((p) => p.name === "Asha Both")!.memberships.map((m) => m.orgName)).toEqual(["Cookhouse"]);

    const clientList = await listPeople(clientAdmin);
    expect(clientList.people.map((p) => p.name).sort()).toEqual(["Asha Both", "Demo Admin"]);

    // Out of scope looks like it does not exist; a scoped viewer cannot widen with orgId.
    await expect(getPerson360(clientAdmin, ids.cook)).rejects.toMatchObject({ status: 404 });
    expect((await listPeople(clientAdmin, { orgId: ids.vendor })).people.map((p) => p.name)).not.toContain("Ravi Cook");
    const asha = await getPerson360(clientAdmin, ids.both);
    expect(asha.access.map((a) => a.orgName)).toEqual(["Demo Client"]);
  });

  it("needs the directory permission", async () => {
    await expect(listPeople(cook)).rejects.toMatchObject({ status: 403 });
    await expect(getPerson360(cook, ids.cook)).rejects.toMatchObject({ status: 403 });
  });

  it("shows roles, effective permissions with where each comes from, and direct grants", async () => {
    const p = await getPerson360(vendorOwner, ids.cook);
    expect(p.person.name).toBe("Ravi Cook");
    expect(p.person.canSignIn).toBe(true);
    const access = p.access[0];
    expect(access.orgName).toBe("Cookhouse");
    expect(access.roles.map((r) => r.slug)).toEqual(["vendor_site_supervisor"]);
    expect(access.grants).toEqual([expect.objectContaining({ label: "platform.mail:send", reason: "Sends the daily stock card" })]);
    const mailSend = access.permissions.find((x) => x.key === "platform.mail:send");
    expect(mailSend?.sources).toContain("Direct grant");
    expect(access.permissions.some((x) => x.sources.some((s) => s.startsWith("Role: ")))).toBe(true);
    expect(p.mail.canSend).toBe(true);
    expect(p.employee?.code).toBe("VND-001");
  });

  it("shows pay only to HR of the same organisation and to super admin, and logs each view", async () => {
    expect(canSeePay(vendorHr, ids.vendor)).toBe(true);
    expect(canSeePay(vendorOwner, ids.vendor)).toBe(false); // owners hold payroll export but are not HR
    expect(canSeePay(vendorHr, ids.demo)).toBe(false);
    expect(canSeePay(superAdmin, ids.vendor)).toBe(true);

    const byOwner = await getPerson360(vendorOwner, ids.cook);
    expect(byOwner.pay).toEqual({ visible: false, hasEmployeeRecord: true, structure: null });

    const byHr = await getPerson360(vendorHr, ids.cook);
    expect(byHr.pay.visible).toBe(true);
    expect(byHr.pay.structure).toMatchObject({ monthlyCtcInr: 30000, annualCtcInr: 360000, bankAccountMasked: "••••9012" });
    expect(JSON.stringify(byHr)).not.toContain("123456789012");

    const bySuper = await getPerson360(superAdmin, ids.cook);
    expect(bySuper.pay.structure?.monthlyCtcInr).toBe(30000);

    const views = await withSystemTx((tx) =>
      tx.query("SELECT actor_user_id FROM core_platform.audit_logs WHERE action = 'people.pay_viewed' AND resource_id = $1", [ids.cook])
    );
    expect(views.rows.length).toBe(2);
  });
});
