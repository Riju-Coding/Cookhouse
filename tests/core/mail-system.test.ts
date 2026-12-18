import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SendMailOptions } from "nodemailer";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { ensureSystemRolesSeeded, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import { createUserAccount } from "@/src/core/iam/auth.service";
import { decryptSecret, uuidv7 } from "@/src/core/security/crypto";
import {
  MAX_ATTACHMENT_BYTES,
  describeMailSetup,
  sendMail,
  setMailTransportForTest,
  type ResolvedMailServer,
} from "@/src/core/notify/mail.service";
import {
  deleteMailServer,
  getMailSetup,
  saveMailServer,
  setDefaultMailServer,
  testMailServer,
} from "@/src/core/notify/mail-admin.service";

type Sent = { server: ResolvedMailServer; msg: SendMailOptions };
const sent: Sent[] = [];
let failWith: string | null = null;

function ctxFor(tenantId: string, userId: string, permissions: string[]): TenantContext {
  return { tenantId, userId, orgType: "PLATFORM_OPERATOR", membershipId: uuidv7(), roleSlugs: [], permissions: new Set(permissions), scopedLocationIds: [], traceId: "t-mail" };
}

const GMAIL = {
  name: "Cookhouse Gmail",
  host: "smtp.gmail.com",
  port: 465,
  security: "SSL" as const,
  username: "it-team@cookhouse.test",
  password: "abcd efgh ijkl mnop",
  fromName: "Cookhouse IT Team",
  fromEmail: "it-team@cookhouse.test",
};

describe("Mail system: servers from the dashboard, one sender, delivery log", () => {
  let admin: TenantContext;
  let outsider: TenantContext;

  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    for (const k of ["INHOUSE_SMTP_HOST", "INHOUSE_SMTP_USER", "INHOUSE_SMTP_PASS", "INHOUSE_SMTP_FROM"]) delete process.env[k];
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
    await ensureSystemRolesSeeded();
    const op = await provisionOrganization(null, { orgType: "PLATFORM_OPERATOR", legalName: "INhouseFM", displayName: "INhouseFM", slug: "mail-op" });
    const a = await createUserAccount({ email: "admin@mail.test", fullName: "Mail Admin", password: "Saffron-Kitchen-48-Store" });
    const b = await createUserAccount({ email: "staff@mail.test", fullName: "Staff", password: "Saffron-Kitchen-48-Store" });
    admin = ctxFor(op.id, a.id, ["platform.mail:manage"]);
    outsider = ctxFor(op.id, b.id, ["work.item:read"]);
    setMailTransportForTest(async (server, msg) => {
      if (failWith) throw new Error(failWith);
      sent.push({ server, msg });
      return { messageId: `<${sent.length}@test>` };
    });
  });

  beforeEach(() => {
    sent.length = 0;
    failWith = null;
  });

  afterAll(async () => {
    setMailTransportForTest(null);
    delete process.env.INHOUSE_SMTP_HOST;
    resetEnvCacheForTest();
    await closeDbPools();
  });

  it("with nothing set up, nothing is sent and the attempt is logged", async () => {
    expect(await describeMailSetup()).toEqual({ source: "none", server: null });
    const r = await sendMail({ to: "a@b.test", subject: "Hi", text: "x", purpose: "notification" });
    expect(r.status).toBe("NOT_CONFIGURED");
    expect(sent).toHaveLength(0);
    const log = await withSystemTx((tx) => tx.query("SELECT status FROM core_platform.mail_deliveries WHERE id = $1", [r.deliveryId]));
    expect(log.rows[0]).toEqual({ status: "NOT_CONFIGURED" });
  });

  it("falls back to the INHOUSE_SMTP_* variables when no server is set up", async () => {
    process.env.INHOUSE_SMTP_HOST = "smtp.fallback.test";
    process.env.INHOUSE_SMTP_PORT = "587";
    process.env.INHOUSE_SMTP_FROM = "Fallback <no-reply@fallback.test>";
    resetEnvCacheForTest();
    try {
      const r = await sendMail({ to: "a@b.test", subject: "Hi", text: "x", purpose: "notification" });
      expect(r.status).toBe("SENT");
      expect(sent[0].server).toMatchObject({ id: null, host: "smtp.fallback.test", port: 587, security: "STARTTLS" });
      expect(sent[0].msg.from).toEqual({ name: "Fallback", address: "no-reply@fallback.test" });
    } finally {
      for (const k of ["INHOUSE_SMTP_HOST", "INHOUSE_SMTP_PORT", "INHOUSE_SMTP_FROM"]) delete process.env[k];
      resetEnvCacheForTest();
    }
  });

  it("only mail managers can see or change servers", async () => {
    await expect(getMailSetup(outsider)).rejects.toThrow(/platform.mail:manage/);
    await expect(saveMailServer(outsider, GMAIL)).rejects.toThrow(/platform.mail:manage/);
  });

  it("refuses unsafe or wrong settings", async () => {
    await expect(saveMailServer(admin, { ...GMAIL, host: "10.0.0.5" })).rejects.toThrow(/private|SSRF/i);
    await expect(saveMailServer(admin, { ...GMAIL, host: "localhost" })).rejects.toThrow(/private|SSRF|host name/i);
    await expect(saveMailServer(admin, { ...GMAIL, host: "https://smtp.gmail.com" })).rejects.toThrow(/host name/);
    await expect(saveMailServer(admin, { ...GMAIL, security: "NONE" })).rejects.toThrow(/unencrypted/);
    await expect(saveMailServer(admin, { ...GMAIL, fromEmail: "not-an-email" })).rejects.toThrow();
    await expect(saveMailServer(admin, { ...GMAIL, fromName: "Evil\r\nBcc: x@y.test" })).rejects.toThrow();
    // A password without a username would never log in (Gmail: "530 Authentication Required").
    await expect(saveMailServer(admin, { ...GMAIL, username: "" })).rejects.toThrow(/Add the username/);
  });

  it("the first server becomes the default; its password is stored encrypted and never returned", async () => {
    const s = await saveMailServer(admin, GMAIL);
    expect(s).toMatchObject({ isDefault: true, enabled: true, hasPassword: true, host: "smtp.gmail.com" });
    expect(JSON.stringify(s)).not.toContain(GMAIL.password);

    const row = await withSystemTx((tx) =>
      tx.query<{ password_enc: Buffer }>("SELECT password_enc FROM core_platform.mail_servers WHERE id = $1", [s.id])
    );
    expect(row.rows[0].password_enc.toString("utf8")).not.toContain(GMAIL.password);
    expect(decryptSecret(row.rows[0].password_enc)).toBe(GMAIL.password);

    const setup = await getMailSetup(admin);
    expect(JSON.stringify(setup)).not.toContain(GMAIL.password);
    expect(setup.active).toEqual({ source: "dashboard", server: "Cookhouse Gmail (smtp.gmail.com)" });

    // Editing without a password keeps it; an empty password removes it.
    await saveMailServer(admin, { ...GMAIL, id: s.id, password: undefined, fromName: "Cookhouse Kitchen" });
    expect((await getMailSetup(admin)).servers[0]).toMatchObject({ hasPassword: true, fromName: "Cookhouse Kitchen" });
    await expect(saveMailServer(admin, { ...GMAIL, id: s.id, username: "", password: undefined })).rejects.toThrow(/Add the username/);
    await saveMailServer(admin, { ...GMAIL, id: s.id, password: "" });
    expect((await getMailSetup(admin)).servers[0].hasPassword).toBe(false);
    await saveMailServer(admin, { ...GMAIL, id: s.id });
    await expect(saveMailServer(admin, { ...GMAIL, name: "cookhouse gmail" })).rejects.toThrow(/already exists/);
  });

  it("sends through the default server with attachments, and logs them", async () => {
    const xlsx = Buffer.from("PK\u0003\u0004 fake excel");
    const r = await sendMail({
      to: ["kitchen@client.test", "chef@client.test"],
      cc: "manager@client.test",
      subject: "Menu for week 52",
      html: "<p>Menu attached</p>",
      attachments: [{ filename: "menu-week-52.xlsx", content: xlsx, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }],
      purpose: "menu_delivery",
      tenantId: admin.tenantId,
      requestedBy: admin.userId,
    });
    expect(r).toMatchObject({ status: "SENT", server: "Cookhouse Gmail" });
    expect(sent[0].server).toMatchObject({ host: "smtp.gmail.com", username: GMAIL.username, password: GMAIL.password });
    expect(sent[0].msg).toMatchObject({
      from: { name: "Cookhouse IT Team", address: "it-team@cookhouse.test" },
      to: ["kitchen@client.test", "chef@client.test"],
      cc: ["manager@client.test"],
      subject: "Menu for week 52",
    });
    expect((sent[0].msg.attachments as any[])[0]).toMatchObject({ filename: "menu-week-52.xlsx" });

    const setup = await getMailSetup(admin, { purpose: "menu_delivery" });
    expect(setup.deliveries[0]).toMatchObject({
      purpose: "menu_delivery",
      status: "SENT",
      recipients: ["kitchen@client.test", "chef@client.test", "manager@client.test"],
      attachment_names: ["menu-week-52.xlsx"],
      server: "Cookhouse Gmail",
      requested_by_email: "admin@mail.test",
    });
    expect(Number(setup.deliveries[0].attachment_bytes)).toBe(xlsx.length);
  });

  it("rejects bad addresses, header injection and oversized attachments before sending", async () => {
    const base = { subject: "x", text: "x", purpose: "test" };
    await expect(sendMail({ ...base, to: "not an email" })).rejects.toThrow(/not a valid email/);
    await expect(sendMail({ ...base, to: "a@b.test", subject: "Hi\r\nBcc: evil@x.test" })).rejects.toThrow(/one line/);
    await expect(
      sendMail({ ...base, to: "a@b.test", attachments: [{ filename: "big.xlsx", content: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1) }] })
    ).rejects.toThrow(/limit is 18 MB/);
    expect(sent).toHaveLength(0);
  });

  it("a test email records the result on the server; failures keep the server's error", async () => {
    const id = (await getMailSetup(admin)).servers[0].id;
    expect(await testMailServer(admin, { id, to: "admin@mail.test" })).toMatchObject({ ok: true, message: "Sent to admin@mail.test" });
    expect(sent[0].msg.subject).toBe("Test email from Cookhouse Admin");
    expect((await getMailSetup(admin)).servers[0]).toMatchObject({ lastTestOk: true });

    failWith = "Invalid login: 535-5.7.8 Username and Password not accepted";
    const bad = await testMailServer(admin, { id, to: "admin@mail.test" });
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("Username and Password not accepted");
    const view = (await getMailSetup(admin)).servers[0];
    expect(view).toMatchObject({ lastTestOk: false });
    expect(JSON.stringify(view)).not.toContain(GMAIL.password);
    const log = await getMailSetup(admin, { purpose: "test" });
    expect(log.deliveries[0]).toMatchObject({ status: "FAILED" });
    expect(log.last7Days.FAILED).toBeGreaterThanOrEqual(1);
  });

  it("one default at a time; switching off or removing it falls back cleanly", async () => {
    const first = (await getMailSetup(admin)).servers[0];
    const second = await saveMailServer(admin, {
      ...GMAIL,
      name: "Microsoft 365",
      host: "smtp.office365.com",
      port: 587,
      security: "STARTTLS",
      makeDefault: true,
    });
    let servers = (await getMailSetup(admin)).servers;
    expect(servers.filter((s) => s.isDefault).map((s) => s.id)).toEqual([second.id]);

    await setDefaultMailServer(admin, first.id);
    servers = (await getMailSetup(admin)).servers;
    expect(servers.filter((s) => s.isDefault).map((s) => s.id)).toEqual([first.id]);

    // Sending through a chosen server.
    await sendMail({ to: "a@b.test", subject: "Via 365", text: "x", purpose: "notification", serverId: second.id });
    expect(sent.at(-1)!.server.host).toBe("smtp.office365.com");

    await saveMailServer(admin, { ...GMAIL, id: first.id, enabled: false });
    expect((await getMailSetup(admin)).active.source).toBe("none");
    await expect(setDefaultMailServer(admin, first.id)).rejects.toThrow(/Switch the server on/);

    await deleteMailServer(admin, first.id);
    await deleteMailServer(admin, second.id);
    expect((await getMailSetup(admin)).servers).toEqual([]);
    const audit = await withSystemTx((tx) =>
      tx.query<{ action: string }>("SELECT DISTINCT action FROM core_platform.audit_logs WHERE action LIKE 'platform.mail.%'")
    );
    expect(audit.rows.map((r) => r.action).sort()).toEqual([
      "platform.mail.default_changed",
      "platform.mail.server_added",
      "platform.mail.server_removed",
      "platform.mail.server_tested",
      "platform.mail.server_updated",
    ]);
  });
});
