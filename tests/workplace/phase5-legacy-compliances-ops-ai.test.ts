import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { closeDbPools, resetTestDatabase } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import type { LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";
import {
  appendSystemTaskTimeline,
  createPhase5Doc,
  deletePhase5Doc,
  getPhase5Doc,
  grantKamRewardAtomic,
  listPhase5Docs,
  publicFindPendingTechCandidateByEmail,
  setPhase5Doc,
  systemCreatePhase5Doc,
  systemGetPhase5Doc,
  systemListPhase5Docs,
  systemSetPhase5Doc,
  updatePhase5Doc,
} from "@/src/modules/ops/legacy-phase5.service";

const vendorCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_vendor_p5",
  email: "ops@cookhouse.in",
  userType: "vendor_staff",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: [],
};

const companyCaller: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_comp_p5",
  email: "admin@client.in",
  userType: "company_user",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "",
  companyIds: ["comp_1"],
};

const employeeA: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_emp_p5a",
  email: "emp.a@cookhouse.in",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: ["comp_1"],
};

const employeeB: LegacyCallerContext = {
  coreUserId: null,
  legacyUserId: "fs_emp_p5b",
  email: "emp.b@cookhouse.in",
  userType: "employee",
  isSuperAdmin: false,
  isAdminManager: false,
  vendorId: "vnd_1",
  companyIds: ["comp_1"],
};

describe("Phase 5 — Legacy Compliances, Fleet, Tickets, Tasks, Rewards, Recruitment & AI Training", () => {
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

  it("enforces fail-closed Phase 5 RBAC across compliance definitions, AI training, recruitment & reminders", async () => {
    await expect(
      createPhase5Doc(employeeA, "complianceTemplates", { name: "Fake SOP", type: "general_checklist" })
    ).rejects.toThrow("Vendor or Super Admin permissions are required");

    await expect(
      createPhase5Doc(companyCaller, "vehicles", { vehicleNumber: "MH01AA1111", vendorId: "vnd_1" })
    ).rejects.toThrow("Vendor or Super Admin permissions are required");

    await expect(
      listPhase5Docs(employeeA, "aiTrainingProfiles")
    ).rejects.toThrow("Admin or Vendor permissions are required");

    await expect(
      listPhase5Docs(companyCaller, "system_tasks")
    ).rejects.toThrow("Admin or Vendor permissions are required");

    await expect(
      grantKamRewardAtomic(companyCaller, {
        kamId: "kam_1",
        kamName: "Anita",
        managerId: companyCaller.legacyUserId,
        managerName: "Client Admin",
        points: 50,
        message: "Great job",
      })
    ).rejects.toThrow("Vendor or Super Admin permissions are required");

    // Employee can create & read own reminders, blocked from modifying another employee's reminder
    const remA = await createPhase5Doc(employeeA, "reminders", {
      userId: employeeA.legacyUserId,
      title: "Inspect freezer",
      dueDate: "2026-12-17T10:00:00.000Z",
      completed: false,
    });
    expect((await listPhase5Docs(employeeA, "reminders")).some((r) => r.id === remA.id)).toBe(true);
    expect((await listPhase5Docs(employeeB, "reminders")).some((r) => r.id === remA.id)).toBe(false);
    await expect(getPhase5Doc(employeeB, "reminders", remA.id)).rejects.toThrow("only view your own reminders");
    await expect(
      updatePhase5Doc(employeeB, "reminders", remA.id, { completed: true })
    ).rejects.toThrow("Cannot modify another user's reminder");

    await deletePhase5Doc(vendorCaller, "reminders", remA.id);
  });

  it("manages compliance templates, fields, forms, sub-forms, vendor SOPs, vehicles & records", async () => {
    const tpl = await createPhase5Doc(vendorCaller, "complianceTemplates", {
      name: "Hot Holding Temp Log",
      type: "service_point",
      vendorId: "vnd_1",
      status: "active",
    });
    const field = await createPhase5Doc(vendorCaller, "complianceTemplateFields", {
      templateId: tpl.id,
      question: "Core Food Temp",
      type: "temperature",
      unit: "°C",
      minValue: 65,
      order: 1,
      isRequired: true,
      isPhotoRequired: false,
    });
    const form = await createPhase5Doc(vendorCaller, "complianceForms", {
      name: "Daily Hygiene Audit",
      vendorId: "vnd_1",
      companyId: "comp_1",
      buildingId: "bldg_1",
      cafetariaId: "cafe_1",
      frequency: "daily",
      assignedRole: "role_sup",
      status: "active",
    });
    const subForm = await createPhase5Doc(vendorCaller, "complianceSubForms", {
      formId: form.id,
      question: "Are hairnets worn?",
      type: "yes_no",
      isRequired: true,
      isPhotoRequired: false,
      order: 1,
    });
    const vSop = await setPhase5Doc(vendorCaller, "vendorComplianceTemplates", "tpl_ch_hk_24", {
      name: "Kitchen Cleaning SOP",
      docNo: "CH/QC-HK/24",
      sopCode: "SOP 24",
      category: "housekeeping",
      frequency: "daily_morning",
      vendorId: "all",
      status: "active",
    });
    const veh = await createPhase5Doc(vendorCaller, "vehicles", {
      vehicleNumber: "MH02XY9988",
      vendorId: "vnd_1",
      type: "van",
      status: "active",
    });

    // Staff submits compliance execution record; vendor approves it
    const rec = await createPhase5Doc(employeeA, "complianceRecords", {
      templateId: tpl.id,
      templateName: tpl.name,
      templateType: "service_point",
      vendorId: "vnd_1",
      companyId: "comp_1",
      buildingId: "bldg_1",
      date: "2026-12-16",
      items: [{ menuItemId: "mi_1", menuItemName: "Dal Tadka", temperature: 72 }],
      answers: [],
      status: "submitted",
    });
    await updatePhase5Doc(vendorCaller, "complianceRecords", rec.id, {
      status: "approved",
      approvedBy: vendorCaller.legacyUserId,
    });

    const fetchedRec = await getPhase5Doc(vendorCaller, "complianceRecords", rec.id);
    expect(fetchedRec?.status).toBe("approved");
    expect((await listPhase5Docs(vendorCaller, "complianceTemplateFields")).some((f) => f.id === field.id)).toBe(true);
    expect((await listPhase5Docs(vendorCaller, "complianceSubForms")).some((s) => s.id === subForm.id)).toBe(true);
    expect((await listPhase5Docs(vendorCaller, "vendorComplianceTemplates")).some((v) => v.id === vSop.id)).toBe(true);
    expect((await listPhase5Docs(vendorCaller, "vehicles")).some((v) => v.id === veh.id)).toBe(true);

    await deletePhase5Doc(vendorCaller, "complianceRecords", rec.id);
    await deletePhase5Doc(vendorCaller, "vehicles", veh.id);
    await deletePhase5Doc(vendorCaller, "vendorComplianceTemplates", vSop.id);
    await deletePhase5Doc(vendorCaller, "complianceSubForms", subForm.id);
    await deletePhase5Doc(vendorCaller, "complianceForms", form.id);
    await deletePhase5Doc(vendorCaller, "complianceTemplateFields", field.id);
    await deletePhase5Doc(vendorCaller, "complianceTemplates", tpl.id);
  });

  it("handles tickets, comments, live notifications, tasks timeline & atomic KAM rewards", async () => {
    const ticket = await createPhase5Doc(companyCaller, "tickets", {
      title: "Tea counter refill",
      description: "Milk dispenser low",
      creatorId: companyCaller.legacyUserId,
      creatorName: "Client Admin",
      companyId: "comp_1",
      companyName: "Infosys",
      priority: "High",
      status: "Open",
      photos: [],
      slaBreachAt: "2026-12-17T10:00:00.000Z",
    });
    const comment = await createPhase5Doc(vendorCaller, "ticket_comments", {
      ticketId: ticket.id,
      userId: vendorCaller.legacyUserId,
      userName: "Ops Lead",
      text: "Refilled within 5 minutes",
      photos: [],
    });
    await updatePhase5Doc(vendorCaller, "tickets", ticket.id, { status: "Resolved" });

    const notif = await systemCreatePhase5Doc("live_notifications", {
      type: "feedback_ticket",
      ticketId: ticket.id,
      title: "New Feedback",
      body: "Milk dispenser low",
      companyId: "comp_1",
      companyName: "Infosys",
    });

    const task = await createPhase5Doc(vendorCaller, "system_tasks", {
      title: "Deploy SQL Phase 5",
      description: "Verify RLS tables",
      assigneeId: employeeA.legacyUserId,
      assigneeName: "Dev A",
      creatorId: vendorCaller.legacyUserId,
      creatorName: "Ops Lead",
      status: "To Do",
      priority: "High",
      timeline: [],
    });
    const updatedTask = await appendSystemTaskTimeline(employeeA, task.id, {
      status: "In Progress",
      event: { type: "status_change", userId: employeeA.legacyUserId, userName: "Dev A", oldStatus: "To Do", newStatus: "In Progress" },
    });
    expect(updatedTask.status).toBe("In Progress");
    expect(updatedTask.timeline).toHaveLength(1);

    const r1 = await grantKamRewardAtomic(vendorCaller, {
      kamId: "kam_100",
      kamName: "Neha",
      managerId: vendorCaller.legacyUserId,
      managerName: "Ops Lead",
      ticketId: ticket.id,
      points: 25,
      badgeType: "Fast Solver",
      message: "Quick turnaround",
    });
    const r2 = await grantKamRewardAtomic(vendorCaller, {
      kamId: "kam_100",
      kamName: "Neha",
      managerId: vendorCaller.legacyUserId,
      managerName: "Ops Lead",
      points: 15,
      badgeType: "Fast Solver",
      message: "Great follow-up",
    });
    expect(r2.stats.totalPoints).toBe(40);
    expect(r2.stats.badges["Fast Solver"]).toBe(2);

    expect((await listPhase5Docs(vendorCaller, "ticket_comments")).some((c) => c.id === comment.id)).toBe(true);
    expect((await listPhase5Docs(companyCaller, "live_notifications")).some((n) => n.id === notif.id)).toBe(true);

    await deletePhase5Doc(vendorCaller, "rewards", r1.rewardId);
    await deletePhase5Doc(vendorCaller, "rewards", r2.rewardId);
    await deletePhase5Doc(vendorCaller, "user_reward_stats", "kam_100");
    await deletePhase5Doc(vendorCaller, "system_tasks", task.id);
    await deletePhase5Doc(vendorCaller, "live_notifications", notif.id);
    await deletePhase5Doc(vendorCaller, "ticket_comments", comment.id);
    await deletePhase5Doc(vendorCaller, "tickets", ticket.id);
  });

  it("handles tech recruitment, public exam lookup & AI training profiles/logs in Cloud SQL", async () => {
    const round = await createPhase5Doc(vendorCaller, "techRounds", {
      title: "Backend NodeJS Test",
      roundType: "coding",
      questions: [{ id: "q1", type: "text", prompt: "Explain RLS", idealAnswer: "Row-level security" }],
    });
    const cand = await createPhase5Doc(vendorCaller, "techCandidates", {
      name: "Arjun Verma",
      email: "Arjun.Dev@Example.com",
      techRoundId: round.id,
      status: "pending",
    });

    const found = await publicFindPendingTechCandidateByEmail("arjun.dev@example.com");
    expect(found?.id).toBe(cand.id);
    expect(await systemGetPhase5Doc("techRounds", round.id)).toBeTruthy();

    await systemSetPhase5Doc("aiTrainingProfiles", "svc1_sub1", {
      serviceId: "svc1",
      subServiceId: "sub1",
      profileText: "Prefer North Indian gravies Mon-Thu",
    });
    const log = await createPhase5Doc(vendorCaller, "aiTrainingLogs", {
      serviceId: "svc1",
      subServiceId: "sub1",
      profileText: "Weekly cycle updated",
    });

    expect((await systemGetPhase5Doc("aiTrainingProfiles", "svc1_sub1"))?.profileText).toContain("North Indian");
    expect((await systemListPhase5Docs("aiTrainingLogs")).some((l) => l.id === log.id)).toBe(true);

    await deletePhase5Doc(vendorCaller, "aiTrainingLogs", log.id);
    await deletePhase5Doc(vendorCaller, "aiTrainingProfiles", "svc1_sub1");
    await deletePhase5Doc(vendorCaller, "techCandidates", cand.id);
    await deletePhase5Doc(vendorCaller, "techRounds", round.id);
  });
});
