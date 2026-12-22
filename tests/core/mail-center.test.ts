import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { OrgType, TenantContext } from "@/src/core/db/types";
import { ensureSystemRolesSeeded, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import { createUserAccount, grantOrgMembership } from "@/src/core/iam/auth.service";
import { uuidv7 } from "@/src/core/security/crypto";
import { setMailTransportForTest } from "@/src/core/notify/mail.service";
import { renderMail, unknownPlaceholders } from "@/src/core/notify/mail-template";
import { canSeeMembership, type DirectoryMembership, type MailViewer, type VendorClientLinks } from "@/src/core/notify/mail-audience";
import {
  decideAutomation,
  getMailCenter,
  previewMail,
  runMailEvent,
  saveAutomation,
  saveList,
  saveTemplate,
  scheduleDue,
  sendFromCompose,
} from "@/src/core/notify/mail-center.service";

describe("Mail templates: safe markup and placeholders", () => {
  it("fills placeholders, escapes values and renders buttons, lists and links", () => {
    const body = [
      "Hello {{first_name}},",
      "",
      "Welcome to **{{organisation}}**. See [the site]({{live_link}}).",
      "",
      "- One",
      "- Two",
      "",
      "[[Choose my password|{{set_password_link}}]]",
    ].join("\n");
    const out = renderMail("Hi {{first_name}}", body, {
      first_name: "<Ravi>",
      organisation: "A & B",
      live_link: "https://app.test",
      set_password_link: "https://app.test/reset-password?welcome=1&token=abc",
    });
    expect(out.subject).toBe("Hi <Ravi>");
    expect(out.html).toContain("Hello &lt;Ravi&gt;,");
    expect(out.html).toContain("<strong>A &amp; B</strong>");
    expect(out.html).toContain('<a href="https://app.test" style="color:#4338ca">the site</a>');
    expect(out.html).toContain("<li style=\"margin:0 0 4px\">One</li>");
    expect(out.html).toContain('href="https://app.test/reset-password?welcome=1&amp;token=abc"');
    expect(out.text).toContain("Choose my password: https://app.test/reset-password?welcome=1&token=abc");
    expect(out.text).toContain("- Two");
  });

  it("never links to anything but http(s) or mailto, and drops a button with no link", () => {
    const out = renderMail("x", "[click](javascript:alert(1))\n\n[[Go|{{testing_link}}]]", { testing_link: "" });
    expect(out.html).not.toContain("javascript:");
    expect(out.html).toContain("click");
    expect(out.html).not.toContain(">Go<");
  });

  it("expands multi-line notes into a list and flags typos", () => {
    const out = renderMail("x", "**What to check**\n{{release_notes}}", { release_notes: "- Login\n- Stock card" });
    expect(out.html).toContain("Login");
    expect(unknownPlaceholders("{{frist_name}}", "{{email}}")).toEqual(["frist_name"]);
  });
});

describe("Mail audience: who may email whom", () => {
  const V = "vendor", C1 = "client-1", C2 = "client-2", P = "platform", V2 = "vendor-2";
  const links: VendorClientLinks = new Map([[V, new Set([C1, C2])]]);
  const m = (orgId: string, orgType: OrgType, companyOrgIds: string[] = []): DirectoryMembership => ({
    orgId, orgName: orgId, orgType, roles: [], roleNames: [], companyOrgIds,
  });
  const viewer = (orgId: string, orgType: OrgType, companyOrgIds: string[] = []): MailViewer => ({ userId: "u", orgId, orgType, companyOrgIds });

  it("platform staff see everyone", () => {
    expect(canSeeMembership(viewer(P, "PLATFORM_OPERATOR"), m(C1, "CLIENT"), links)).toBe(true);
    expect(canSeeMembership(viewer(P, "PLATFORM_OPERATOR"), m(V2, "VENDOR"), links)).toBe(true);
  });

  it("vendor staff see their vendor and its companies; company-scoped staff only their companies", () => {
    expect(canSeeMembership(viewer(V, "VENDOR"), m(V, "VENDOR"), links)).toBe(true);
    expect(canSeeMembership(viewer(V, "VENDOR"), m(C2, "CLIENT"), links)).toBe(true);
    expect(canSeeMembership(viewer(V, "VENDOR", [C1]), m(C2, "CLIENT"), links)).toBe(false);
    expect(canSeeMembership(viewer(V, "VENDOR", [C1]), m(C1, "CLIENT"), links)).toBe(true);
    expect(canSeeMembership(viewer(V, "VENDOR"), m(P, "PLATFORM_OPERATOR"), links)).toBe(false);
    expect(canSeeMembership(viewer(V, "VENDOR"), m(V2, "VENDOR"), links)).toBe(false);
    expect(canSeeMembership(viewer(V2, "VENDOR"), m(C1, "CLIENT"), links)).toBe(false);
  });

  it("company staff see their company and the vendor staff assigned to it, nothing else", () => {
    expect(canSeeMembership(viewer(C1, "CLIENT"), m(C1, "CLIENT"), links)).toBe(true);
    expect(canSeeMembership(viewer(C1, "CLIENT"), m(V, "VENDOR"), links)).toBe(true);
    expect(canSeeMembership(viewer(C1, "CLIENT"), m(V, "VENDOR", [C2]), links)).toBe(false);
    expect(canSeeMembership(viewer(C1, "CLIENT"), m(C2, "CLIENT"), links)).toBe(false);
    expect(canSeeMembership(viewer(C1, "CLIENT"), m(V2, "VENDOR"), links)).toBe(false);
    expect(canSeeMembership(viewer(C1, "CLIENT"), m(P, "PLATFORM_OPERATOR"), links)).toBe(false);
  });

  it("schedules: daily, weekly on the weekday, monthly clamped to the last day", () => {
    expect(scheduleDue({ frequency: "DAILY" }, "2026-12-22")).toBe(true);
    expect(scheduleDue({ frequency: "WEEKLY", weekday: 2 }, "2026-12-22")).toBe(true); // Tuesday
    expect(scheduleDue({ frequency: "WEEKLY", weekday: 1 }, "2026-12-22")).toBe(false);
    expect(scheduleDue({ frequency: "MONTHLY", monthDay: 31 }, "2027-02-28")).toBe(true);
    expect(scheduleDue({ frequency: "MONTHLY", monthDay: 31 }, "2027-02-27")).toBe(false);
  });
});

type Out = { to: string; subject: string; html: string; text: string; replyTo?: string };
const outbox: Out[] = [];

function ctxFor(tenantId: string, userId: string, orgType: OrgType, permissions: string[]): TenantContext {
  return { tenantId, userId, orgType, membershipId: uuidv7(), roleSlugs: [], permissions: new Set(permissions), scopedLocationIds: [], traceId: "t-mc" };
}

describe("Mail Center on the database", () => {
  let admin: TenantContext;
  let approver: TenantContext;
  let vendorMgr: TenantContext;
  let clientAdmin: TenantContext;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    for (const k of ["VERCEL_URL", "VERCEL_ENV", "VERCEL_PROJECT_PRODUCTION_URL"]) delete process.env[k];
    process.env.INHOUSE_APP_URL = "https://cookhouse.test";
    process.env.INHOUSE_SMTP_HOST = "smtp.example.com";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();
    setMailTransportForTest(async (_server, msg) => {
      outbox.push({
        to: String((msg.to as string[])[0]),
        subject: String(msg.subject),
        html: String(msg.html),
        text: String(msg.text),
        replyTo: msg.replyTo ? String(msg.replyTo) : undefined,
      });
      return { messageId: `<${outbox.length}@test>` };
    });

    const op = await provisionOrganization(null, { orgType: "PLATFORM_OPERATOR", legalName: "INhouseFM", displayName: "INhouseFM", slug: "mc-op" });
    const vendor = await provisionOrganization(null, { orgType: "VENDOR", legalName: "Cookhouse", displayName: "Cookhouse", slug: "mc-vendor" });
    const srf = await provisionOrganization(null, { orgType: "CLIENT", legalName: "SRF", displayName: "SRF", slug: "mc-srf" });
    const other = await provisionOrganization(null, { orgType: "CLIENT", legalName: "Other Co", displayName: "Other Co", slug: "mc-other" });
    Object.assign(ids, { op: op.id, vendor: vendor.id, srf: srf.id, other: other.id });
    // SRF is served by Cookhouse (as the companies page records it); Other Co is not.
    await withSystemTx(async (tx) => {
      await tx.query("UPDATE core_tenancy.organizations SET legacy_fs_id = 'v-cookhouse' WHERE id = $1", [vendor.id]);
      await tx.query(`UPDATE core_tenancy.organizations SET legacy_profile = '{"vendorIds": ["v-cookhouse"]}'::jsonb WHERE id = $1`, [srf.id]);
    });

    const mk = async (key: string, email: string, name: string, tenantId: string, role: string) => {
      const u = await createUserAccount({ email, fullName: name, password: "Saffron-Kitchen-48-Store" });
      await grantOrgMembership(null, { userId: u.id, tenantId, roleSlugs: [role] });
      ids[key] = u.id;
    };
    await mk("admin", "it@inhouse.test", "IT Team", op.id, "platform_super_admin");
    await mk("dev", "headdev@inhouse.test", "Head Dev", op.id, "internal_lead_developer");
    await mk("tester", "qa@inhouse.test", "QA Person", op.id, "internal_qa_tester");
    await mk("mgr", "mgr@cookhouse.test", "Kitchen Manager", vendor.id, "vendor_kitchen_manager");
    await mk("cook", "cook@cookhouse.test", "Ravi Cook", vendor.id, "vendor_site_supervisor");
    await mk("srfAdmin", "admin@srf.test", "SRF Admin", srf.id, "client_corp_admin");
    await mk("otherAdmin", "admin@other.test", "Other Admin", other.id, "client_corp_admin");

    admin = ctxFor(op.id, ids.admin, "PLATFORM_OPERATOR", ["platform.mail:manage", "platform.mail:send", "platform.mail:approve"]);
    approver = ctxFor(op.id, ids.dev, "PLATFORM_OPERATOR", ["platform.mail:send", "platform.mail:approve"]);
    vendorMgr = ctxFor(vendor.id, ids.mgr, "VENDOR", ["platform.mail:send"]);
    clientAdmin = ctxFor(srf.id, ids.srfAdmin, "CLIENT", ["platform.mail:send"]);
  });

  beforeEach(() => {
    outbox.length = 0;
  });

  afterAll(async () => {
    setMailTransportForTest(null);
    for (const k of ["INHOUSE_SMTP_HOST", "INHOUSE_APP_URL"]) delete process.env[k];
    resetEnvCacheForTest();
    await closeDbPools();
  });

  it("gives the send permission to managers and admins, approve to the lead developer", async () => {
    const perms = await withSystemTx((tx) =>
      tx.query<{ slug: string; permission_key: string }>(
        `SELECT r.slug, rp.permission_key FROM core_iam.role_permissions rp JOIN core_iam.roles r ON r.id = rp.role_id
         WHERE rp.permission_key LIKE 'platform.mail:%' AND r.tenant_id IS NULL`
      )
    );
    const has = (slug: string, key: string) => perms.rows.some((r) => r.slug === slug && r.permission_key === key);
    expect(has("vendor_kitchen_manager", "platform.mail:send")).toBe(true);
    expect(has("client_corp_admin", "platform.mail:send")).toBe(true);
    expect(has("internal_lead_developer", "platform.mail:approve")).toBe(true);
    expect(has("platform_super_admin", "platform.mail:approve")).toBe(true);
    expect(has("vendor_site_supervisor", "platform.mail:send")).toBe(false);
  });

  it("lists only the people each sender may email", async () => {
    const names = async (ctx: TenantContext) => (await getMailCenter(ctx)).people.map((p) => p.name).sort();
    expect(await names(vendorMgr)).toEqual(["Ravi Cook", "SRF Admin"]);
    expect(await names(clientAdmin)).toEqual(["Kitchen Manager", "Ravi Cook"]);
    expect((await names(admin)).length).toBe(6);
    const c = await getMailCenter(admin);
    expect(c.people.find((p) => p.name === "QA Person")?.isTester).toBe(true);
    expect(c.templates.map((t) => t.systemKey)).toEqual(expect.arrayContaining(["onboarding", "tester_invite", "general_notice"]));
  });

  it("refuses people outside your reach and addresses typed by non-administrators", async () => {
    await expect(
      sendFromCompose(vendorMgr, { subject: "Hi", body: "Hello", userIds: [ids.otherAdmin] })
    ).rejects.toThrow(/Choose at least one person/);
    await expect(sendFromCompose(vendorMgr, { subject: "Hi", body: "Hello", emails: ["x@outside.test"] })).rejects.toThrow(/mail administrators/);
    await expect(saveList(vendorMgr, { name: "Bad", userIds: [ids.otherAdmin] })).rejects.toThrow(/outside the people/);
    expect(outbox).toHaveLength(0);
  });

  it("sends one personal email each, replies to the sender, and logs the batch", async () => {
    const r = await sendFromCompose(vendorMgr, {
      subject: "Menu for {{organisation}}",
      body: "Hello {{first_name}},\n\nNew menu from {{sender_organisation}}.",
      userIds: [ids.cook, ids.srfAdmin, ids.otherAdmin],
    });
    expect(r).toMatchObject({ sent: 2, failed: 0, skipped: 1 });
    expect(outbox.map((o) => o.to).sort()).toEqual(["admin@srf.test", "cook@cookhouse.test"]);
    const srfMail = outbox.find((o) => o.to === "admin@srf.test")!;
    expect(srfMail.subject).toBe("Menu for SRF");
    expect(srfMail.text).toContain("Hello SRF,");
    expect(srfMail.text).toContain("New menu from Cookhouse.");
    expect(srfMail.replyTo).toBe("mgr@cookhouse.test");
    const log = await withSystemTx((tx) => tx.query("SELECT count(*)::int AS n FROM core_platform.mail_deliveries WHERE batch_id = $1", [r.batchId]));
    expect(log.rows[0]).toEqual({ n: 2 });
  });

  it("onboarding emails carry a one-time welcome link only the recipient gets", async () => {
    const c = await getMailCenter(admin);
    const onboarding = c.templates.find((t) => t.systemKey === "onboarding")!;
    const preview = await previewMail(admin, { subject: onboarding.subject, body: onboarding.body, userId: ids.cook });
    expect(preview.html).toContain("(created-when-sent)");
    const r = await sendFromCompose(admin, { templateId: onboarding.id, subject: onboarding.subject, body: onboarding.body, userIds: [ids.cook] });
    expect(r.sent).toBe(1);
    const mail = outbox[0];
    expect(mail.subject).toBe("Your Cookhouse Admin account is ready");
    const link = mail.text.match(/https:\/\/cookhouse\.test\/reset-password\?welcome=1&token=([A-Za-z0-9_-]+)/);
    expect(link).not.toBeNull();
    const tokens = await withSystemTx((tx) =>
      tx.query<{ purpose: string; hours: number }>(
        `SELECT purpose, round(extract(epoch from expires_at - created_at) / 3600)::int AS hours FROM core_iam.password_reset_tokens WHERE user_id = $1`,
        [ids.cook]
      )
    );
    expect(tokens.rows).toEqual([{ purpose: "ONBOARDING", hours: 72 }]);
  });

  it("rejects unknown placeholders and keeps platform templates for administrators", async () => {
    await expect(saveTemplate(vendorMgr, { name: "Typo", category: "NOTICE", subject: "Hi", body: "Hi {{frist_name}}" })).rejects.toThrow(/frist_name/);
    await expect(saveTemplate(vendorMgr, { name: "Mine", category: "NOTICE", subject: "Hi", body: "x", scope: "PLATFORM" })).rejects.toThrow(/platform.mail:manage/);
    const t = await saveTemplate(vendorMgr, { name: "Kitchen notice", category: "NOTICE", subject: "Hi", body: "Hello {{first_name}}" });
    expect(t.scope).toBe("ORG");
    expect((await getMailCenter(clientAdmin)).templates.some((x) => x.name === "Kitchen notice")).toBe(false);
  });

  it("automations send nothing until approved, once per new user, and need approval again after a change", async () => {
    const c = await getMailCenter(admin);
    const onboarding = c.templates.find((t) => t.systemKey === "onboarding")!;
    const a = await saveAutomation(admin, {
      name: "Welcome vendor users",
      triggerType: "USER_CREATED",
      triggerConfig: { orgTypes: ["VENDOR"] },
      templateId: onboarding.id,
      audience: { kind: "TRIGGER_USER" },
    });
    expect(a.status).toBe("PENDING_APPROVAL");

    const first = await createUserAccount({ email: "new1@cookhouse.test", fullName: "New One", password: "Saffron-Kitchen-48-Store" });
    await grantOrgMembership(null, { userId: first.id, tenantId: ids.vendor, roleSlugs: ["vendor_site_supervisor"] });
    expect(outbox).toHaveLength(0);

    await expect(decideAutomation(vendorMgr, { id: a.id, decision: "APPROVE" })).rejects.toThrow(/platform.mail:approve/);
    expect(await decideAutomation(approver, { id: a.id, decision: "APPROVE" })).toEqual({ status: "ACTIVE" });

    const second = await createUserAccount({ email: "new2@cookhouse.test", fullName: "New Two", password: "Saffron-Kitchen-48-Store" });
    await grantOrgMembership(null, { userId: second.id, tenantId: ids.vendor, roleSlugs: ["vendor_site_supervisor"] });
    expect(outbox.map((o) => o.to)).toEqual(["new2@cookhouse.test"]);
    expect(outbox[0].text).toContain("welcome=1&token=");

    // The same event again (another server, a retry) never mails twice.
    await runMailEvent({ type: "USER_CREATED", userId: second.id });
    expect(outbox).toHaveLength(1);

    // A client user does not match the VENDOR filter.
    const client = await createUserAccount({ email: "new3@srf.test", fullName: "New Three", password: "Saffron-Kitchen-48-Store" });
    await grantOrgMembership(null, { userId: client.id, tenantId: ids.srf, roleSlugs: ["client_employee"] });
    expect(outbox).toHaveLength(1);

    await saveAutomation(admin, {
      id: a.id,
      name: "Welcome vendor users",
      triggerType: "USER_CREATED",
      triggerConfig: {},
      templateId: onboarding.id,
      audience: { kind: "TRIGGER_USER" },
    });
    const after = (await getMailCenter(admin)).automations.find((x: any) => x.id === a.id) as any;
    expect(after.status).toBe("PENDING_APPROVAL");
    expect(after.run_count).toBe(1);
  });

  it("tester invites need something on the Testing site, so the link is never empty", async () => {
    const c = await getMailCenter(admin);
    const invite = c.templates.find((t) => t.systemKey === "tester_invite")!;
    const testers = c.people.filter((p) => p.isTester).map((p) => p.userId);
    expect(testers).toContain(ids.tester);
    await expect(
      sendFromCompose(admin, { templateId: invite.id, subject: invite.subject, body: invite.body, userIds: testers })
    ).rejects.toThrow(/Nothing is on the Testing site/);
    expect(outbox).toHaveLength(0);
  });
});
