import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import {
  appendLoginSessionArrays,
  createLoginSessionLog,
  createPhase4Doc,
  deletePhase4Doc,
  getPhase4Doc,
  listLoginSessionLogs,
  listPhase4Docs,
  setPhase4Doc,
  systemCreatePhase4Doc,
  systemGetPhase4Setting,
  systemListPhase4Docs,
  systemSetPhase4Setting,
  updatePhase4Doc,
} from "@/src/modules/workforce/legacy-phase4.service";

const vendorCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_vendor_p4",
  email: "hr@cookhouse.in",
  userType: "vendor_staff",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: [],
};

const companyCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_comp_p4",
  email: "manager@client.in",
  userType: "company_user",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "",
  companyIds: ["comp_1"],
};

const employeeA: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_emp_a",
  email: "emp.a@cookhouse.in",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: ["comp_1"],
};

const employeeB: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_emp_b",
  email: "emp.b@cookhouse.in",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: ["comp_1"],
};

describe("Phase 4 — Legacy Workforce, Attendance, Global Shifts & Login Sessions Bridge", () => {
  beforeAll(async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();
    await runMigrations();
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("enforces fail-closed RBAC on admin workforce tables, settings & other users' sessions", async () => {
    await expect(
      createPhase4Doc(employeeA, "global_shifts", { name: "Hacker Shift", startTime: "00:00", endTime: "23:59" })
    ).rejects.toThrow("Vendor or Admin permissions are required");

    await expect(
      createPhase4Doc(companyCaller, "attendance_policies", { companyId: "comp_1" })
    ).rejects.toThrow("Vendor or Admin permissions are required");

    await expect(
      listPhase4Docs(employeeA, "attendanceEmailLogs")
    ).rejects.toThrow("Admin or Vendor permissions are required");

    await expect(
      listPhase4Docs(companyCaller, "settings")
    ).rejects.toThrow("Admin or Vendor permissions are required");

    const sessA = await createPhase4Doc(employeeA, "login_sessions", {
      userId: employeeA.legacyUserId,
      userName: "Staff A",
      roleKey: "kitchen_staff",
      status: "active",
    });
    expect(sessA.userId).toBe(employeeA.legacyUserId);

    // Employee B cannot view, update, append or log into Employee A's session
    await expect(getPhase4Doc(employeeB, "login_sessions", sessA.id)).rejects.toThrow(
      "only view your own workforce records"
    );
    await expect(
      updatePhase4Doc(employeeB, "login_sessions", sessA.id, { status: "ended" })
    ).rejects.toThrow("Cannot modify records belonging to another user");
    await expect(
      appendLoginSessionArrays(employeeB, sessA.id, { selfies: [{ url: "https://x/y.jpg", verified: true }] })
    ).rejects.toThrow("Cannot update another user's login session");
    await expect(
      createLoginSessionLog(employeeB, sessA.id, "screenshots", { image: "data:image/png;base64,AA==" })
    ).rejects.toThrow("Cannot log activity for another user's session");

    await expect(deletePhase4Doc(employeeA, "login_sessions", sessA.id)).rejects.toThrow(
      "Vendor or Admin permissions are required"
    );
    await deletePhase4Doc(vendorCaller, "login_sessions", sessA.id);
  });

  it("manages employees, attendance punches, sessions, policies, global shifts & visit logs in Cloud SQL", async () => {
    const emp = await createPhase4Doc(vendorCaller, "employees", {
      name: "Ravi Kumar",
      email: "ravi@cookhouse.in",
      companyId: "comp_1",
      buildingId: "bldg_1",
      status: "active",
    });
    const shift = await createPhase4Doc(vendorCaller, "global_shifts", {
      name: "Morning Kitchen",
      startTime: "07:00",
      endTime: "16:00",
    });
    const policy = await createPhase4Doc(vendorCaller, "attendance_policies", {
      companyId: "comp_1",
      graceMinutes: 15,
      geofenceRadiusMeters: 150,
    });
    const visit = await createPhase4Doc(vendorCaller, "visit_logs", {
      kamId: "kam_1",
      kamName: "Anita",
      companyId: "comp_1",
      companyName: "Infosys",
      notes: "Kitchen audit complete",
      photos: [],
      timestamp: "2026-12-16T08:30:00.000Z",
    });

    const punch = await createPhase4Doc(employeeA, "attendance", {
      userId: employeeA.legacyUserId,
      employeeName: "Staff A",
      companyId: "comp_1",
      siteId: "cafe_1",
      status: "IN",
      timestamp: "2026-12-16T09:05:00.000Z",
    });
    const attSession = await setPhase4Doc(
      employeeA,
      "attendance_sessions",
      `${employeeA.legacyUserId}_2026-12-16`,
      {
        userId: employeeA.legacyUserId,
        companyId: "comp_1",
        date: "2026-12-16",
        currentState: "WORKING",
        status: "active",
      }
    );

    // Employee can read shared global_shifts & attendance_policies and own scoped records
    expect((await listPhase4Docs(employeeA, "global_shifts")).some((s) => s.id === shift.id)).toBe(true);
    expect((await listPhase4Docs(employeeA, "attendance_policies")).some((p) => p.id === policy.id)).toBe(true);
    expect((await listPhase4Docs(employeeA, "attendance")).some((r) => r.id === punch.id)).toBe(true);
    expect((await listPhase4Docs(employeeB, "attendance")).some((r) => r.id === punch.id)).toBe(false);

    // Vendor sees visit logs, employees & date-windowed attendance
    expect((await listPhase4Docs(vendorCaller, "employees")).some((e) => e.id === emp.id)).toBe(true);
    expect((await listPhase4Docs(vendorCaller, "visit_logs")).some((v) => v.id === visit.id)).toBe(true);
    const attToday = await listPhase4Docs(vendorCaller, "attendance", {
      sinceIso: "2026-12-16T00:00:00.000Z",
      untilIso: "2026-12-16T23:59:59.999Z",
    });
    expect(attToday.some((a) => a.id === punch.id)).toBe(true);
    expect(attSession.currentState).toBe("WORKING");

    await deletePhase4Doc(vendorCaller, "attendance_sessions", attSession.id);
    await deletePhase4Doc(vendorCaller, "attendance", punch.id);
    await deletePhase4Doc(vendorCaller, "visit_logs", visit.id);
    await deletePhase4Doc(vendorCaller, "attendance_policies", policy.id);
    await deletePhase4Doc(vendorCaller, "global_shifts", shift.id);
    await deletePhase4Doc(vendorCaller, "employees", emp.id);
  });

  it("handles login_sessions lifecycle, atomic selfies/completedBreaks append, and subcollection logs", async () => {
    const sess = await createPhase4Doc(employeeA, "login_sessions", {
      userId: employeeA.legacyUserId,
      userName: "Staff A",
      roleKey: "kitchen_staff",
      status: "active",
      selfies: [],
      completedBreaks: [],
    });

    await updatePhase4Doc(employeeA, "login_sessions", sess.id, {
      mouseMovements: 120,
      keystrokes: 45,
      activityScore: 98,
    });

    await appendLoginSessionArrays(employeeA, sess.id, {
      selfies: [{ url: "https://storage.example/selfie1.jpg", timestamp: "2026-12-16T09:15:00.000Z", verified: true }],
    });
    const afterBreak = await appendLoginSessionArrays(employeeA, sess.id, {
      currentBreak: null,
      completedBreaks: [{ name: "Tea Break", durationMinutes: 15, actualMinutes: 12 }],
    });

    expect(afterBreak.mouseMovements).toBe(120);
    expect(afterBreak.selfies).toHaveLength(1);
    expect(afterBreak.completedBreaks).toHaveLength(1);
    expect(afterBreak.completedBreaks[0].name).toBe("Tea Break");

    const actLog = await createLoginSessionLog(employeeA, sess.id, "activity_logs", {
      keystrokes: 30,
      mouseClicks: 14,
      timestamp: "2026-12-16T09:20:00.000Z",
      appInfo: { title: "Menu Dashboard", ownerName: "Chrome" },
    });
    const shotLog = await createLoginSessionLog(employeeA, sess.id, "screenshots", {
      image: "data:image/jpeg;base64,/9j/4AAQ",
      timestamp: "2026-12-16T09:21:00.000Z",
    });

    const acts = await listLoginSessionLogs(employeeA, sess.id, "activity_logs", 50);
    const shots = await listLoginSessionLogs(vendorCaller, sess.id, "screenshots", 10);
    expect(acts.some((a) => a.id === actLog.id && a.appInfo?.ownerName === "Chrome")).toBe(true);
    expect(shots.some((s) => s.id === shotLog.id && s.image.startsWith("data:image"))).toBe(true);

    // Deleting session removes subcollection logs cleanly
    await deletePhase4Doc(vendorCaller, "login_sessions", sess.id);
    expect(await getPhase4Doc(vendorCaller, "login_sessions", sess.id)).toBeNull();
    expect(await listLoginSessionLogs(vendorCaller, sess.id, "screenshots", 10)).toHaveLength(0);
  });

  it("persists attendance SMTP settings & email dispatch logs via system helpers", async () => {
    await systemSetPhase4Setting(
      "attendance_email_settings",
      {
        smtpHost: "smtp.gmail.com",
        smtpPort: 465,
        autoShootEnabled: true,
        autoShootTime: "15:00",
        toEmails: "ops@cookhouse.in",
      },
      true
    );
    await systemSetPhase4Setting(
      "attendance_email_settings",
      { lastShotDate: "2026-12-16", lastShotStatus: "success" },
      true
    );

    const settings = await systemGetPhase4Setting("attendance_email_settings");
    expect(settings?.smtpHost).toBe("smtp.gmail.com");
    expect(settings?.lastShotDate).toBe("2026-12-16");

    const attLog = await systemCreatePhase4Doc("attendanceEmailLogs", {
      date: "2026-12-16",
      status: "success",
      recordsCount: 25,
      triggeredBy: "manual",
    });
    const fbLog = await systemCreatePhase4Doc("feedbackEmailLogs", {
      ticketId: "tkt_123",
      category: "Hygiene",
      companyId: "comp_1",
      status: "success",
    });

    const attLogs = await systemListPhase4Docs("attendanceEmailLogs", { limit: 15 });
    const fbLogs = await systemListPhase4Docs("feedbackEmailLogs", { limit: 15 });
    expect(attLogs.some((l) => l.id === attLog.id)).toBe(true);
    expect(fbLogs.some((l) => l.id === fbLog.id)).toBe(true);
  });
});
