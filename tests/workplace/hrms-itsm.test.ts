import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { resetTestDatabase, closeDbPools } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { provisionOrganization, ensureSystemRolesSeeded } from "@/src/core/tenancy/organizations.service";
import {
  createUserAccount,
  grantOrgMembership,
  loginWithPassword,
  resolveTenantContextFromToken,
} from "@/src/core/iam/auth.service";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import {
  upsertInternalEmployee,
  clockAttendanceForSelf,
  submitLeaveOrWfhRequest,
  decideLeaveOrWfhRequest,
  upsertConfidentialCompensation,
  exportConfidentialPayrollSummary,
} from "@/src/modules/workplace/hrms.service";
import {
  createAssignmentGroup,
  createItsmTicket,
  transitionTicketSla,
  linkIncidentToProblemRca,
  publishKbArticle,
  searchKbArticles,
} from "@/src/modules/workplace/itsm.service";
import { listMyNotifications } from "@/src/core/notify/notification.service";
import { ForbiddenError } from "@/src/core/errors/problem";

describe("Stage 5A — Internal HRMS (HRSD Restricted Payroll, WFH Routing) & Enterprise ITSM (SLAs, Problem RCA, KB)", () => {
  let opTenantId: string;
  let superAdminToken: string;
  let hrExecToken: string;
  let itSupportToken: string;
  let managerToken: string;
  let devEmpToken: string;

  let mgrUserId: string;
  let devUserId: string;
  let mgrEmpId: string;
  let devEmpId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();

    const mig = await runMigrations();
    expect(mig.applied.length).toBeGreaterThanOrEqual(8);
    await ensureSystemRolesSeeded();

    const op = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM Internal HQ",
      displayName: "INhouseFM HQ",
      slug: "inhousefm-hq-s5",
    });
    opTenantId = op.id;

    const uSa = await createUserAccount({ email: "superadmin@s5.test", fullName: "Platform Super Admin", password: "Password!2026" });
    const uHr = await createUserAccount({ email: "hr@s5.test", fullName: "HR Director", password: "Password!2026" });
    const uIt = await createUserAccount({ email: "it@s5.test", fullName: "IT Support L2", password: "Password!2026" });
    const uMgr = await createUserAccount({ email: "mgr@s5.test", fullName: "Engineering Manager", password: "Password!2026" });
    const uDev = await createUserAccount({ email: "dev@s5.test", fullName: "Senior Engineer", password: "Password!2026" });

    mgrUserId = uMgr.id;
    devUserId = uDev.id;

    await grantOrgMembership(null, { userId: uSa.id, tenantId: opTenantId, roleSlugs: ["platform_super_admin"] });
    await grantOrgMembership(null, { userId: uHr.id, tenantId: opTenantId, roleSlugs: ["internal_hr_exec"] });
    await grantOrgMembership(null, { userId: uIt.id, tenantId: opTenantId, roleSlugs: ["internal_it_support"] });
    await grantOrgMembership(null, { userId: uMgr.id, tenantId: opTenantId, roleSlugs: ["internal_employee"] });
    await grantOrgMembership(null, { userId: uDev.id, tenantId: opTenantId, roleSlugs: ["internal_employee"] });

    const [sSa, sHr, sIt, sMgr, sDev] = await Promise.all([
      loginWithPassword({ email: "superadmin@s5.test", password: "Password!2026" }),
      loginWithPassword({ email: "hr@s5.test", password: "Password!2026" }),
      loginWithPassword({ email: "it@s5.test", password: "Password!2026" }),
      loginWithPassword({ email: "mgr@s5.test", password: "Password!2026" }),
      loginWithPassword({ email: "dev@s5.test", password: "Password!2026" }),
    ]);

    if (
      sSa.status !== "AUTHENTICATED" ||
      sHr.status !== "AUTHENTICATED" ||
      sIt.status !== "AUTHENTICATED" ||
      sMgr.status !== "AUTHENTICATED" ||
      sDev.status !== "AUTHENTICATED"
    ) {
      throw new Error("Expected direct auth");
    }

    superAdminToken = sSa.accessToken;
    hrExecToken = sHr.accessToken;
    itSupportToken = sIt.accessToken;
    managerToken = sMgr.accessToken;
    devEmpToken = sDev.accessToken;
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. Automates Reporting Manager WFH Workflow, SoD & Attendance Clocking", async () => {
    const hrCtx = await resolveTenantContextFromToken(hrExecToken, { traceId: "s5_t1_hr" });
    const mgrCtx = await resolveTenantContextFromToken(managerToken, { traceId: "s5_t1_mgr" });
    const devCtx = await resolveTenantContextFromToken(devEmpToken, { traceId: "s5_t1_dev" });

    const mgrEmp = await upsertInternalEmployee(hrCtx, {
      userId: mgrUserId,
      employeeCode: "INFM-010",
      fullName: "Engineering Manager",
      corporateEmail: "mgr@s5.test",
      department: "Engineering",
      designation: "EM",
    });
    mgrEmpId = mgrEmp.id;

    const devEmp = await upsertInternalEmployee(hrCtx, {
      userId: devUserId,
      employeeCode: "INFM-011",
      fullName: "Senior Engineer",
      corporateEmail: "dev@s5.test",
      department: "Engineering",
      designation: "SDE-2",
      reportingManagerId: mgrEmpId,
    });
    devEmpId = devEmp.id;

    const att = await clockAttendanceForSelf(devCtx, {
      workDate: "2026-12-03",
      workMode: "REMOTE",
    });
    expect(att.status).toBe("WFH");

    // Employee submits WFH -> system automatically resolves mgrUserId & notifies manager
    const wfh = await submitLeaveOrWfhRequest(devCtx, {
      requestKind: "WFH",
      startDate: "2026-12-04",
      endDate: "2026-12-04",
      reason: "Fiber upgrade maintenance at home",
    });
    expect(wfh.routedToManagerUserId).toBe(mgrUserId);

    const mgrNotifs = await listMyNotifications(mgrCtx);
    expect(mgrNotifs.some((n: any) => n.title.includes("WFH Approval Needed"))).toBe(true);

    // Self-approval blocked by Separation of Duties
    await expect(decideLeaveOrWfhRequest(devCtx, wfh.leaveWfhId, "APPROVED")).rejects.toThrow(ForbiddenError);

    // Reporting Manager approves cleanly
    const approved = await decideLeaveOrWfhRequest(mgrCtx, wfh.leaveWfhId, "APPROVED", "Enjoy focus day");
    expect(approved.approvalStatus).toBe("APPROVED");
  });

  it("2. Enforces Dual-Gate HRSD Confidentiality: IT Support & Non-HR Staff Blocked from Payroll Even in Raw SQL (Super Admin & HR Allowed)", async () => {
    const hrCtx = await resolveTenantContextFromToken(hrExecToken, { traceId: "s5_t2_hr" });
    const saCtx = await resolveTenantContextFromToken(superAdminToken, { traceId: "s5_t2_sa" });
    const itCtx = await resolveTenantContextFromToken(itSupportToken, { traceId: "s5_t2_it" });

    // HR Executive writes KMS-encrypted compensation & PAN
    await upsertConfidentialCompensation(hrCtx, {
      employeeId: devEmpId,
      monthlyCtcInr: 185000,
      bankAccountNo: "98765432104321",
      pan: "ABCDE9999F",
      taxRegime: "NEW",
    });

    // IT Support blocked by Policy Engine (403 ForbiddenError)
    await expect(exportConfidentialPayrollSummary(itCtx)).rejects.toThrow(ForbiddenError);

    // Even a raw unfiltered SQL SELECT inside IT Support transaction hits `p_hrms_restricted_gate` -> 0 rows!
    const directProbe = await withTenantTx(itCtx, async (tx) => {
      const r = await tx.query("SELECT * FROM hrms_restricted.compensation_records");
      return r.rows;
    });
    expect(directProbe.length).toBe(0);

    // Super Admin & Authorized HR Executive decrypt cleanly with masked bank account
    const saExported = await exportConfidentialPayrollSummary(saCtx);
    expect(saExported.length).toBe(1);
    const exported = await exportConfidentialPayrollSummary(hrCtx);
    expect(exported.length).toBe(1);
    expect(exported[0].monthlyCtcInr).toBe(185000);
    expect(exported[0].bankAccountMasked).toBe("******4321");
  });

  it("3. Executes Enterprise ITSM Priority Matrix, Auto-Routing, SLA Pause/Resume, Problem RCA & KB Search", async () => {
    const itCtx = await resolveTenantContextFromToken(itSupportToken, { traceId: "s5_t3_it" });
    const devCtx = await resolveTenantContextFromToken(devEmpToken, { traceId: "s5_t3_dev" });

    const group = await createAssignmentGroup(itCtx, { name: "L1/L2 Infra & IT", deskDomain: "IT" });

    // Impact 1 x Urgency 1 -> Priority 1 (4h SLA) auto-routed to IT Assignment Group
    const inc = await createItsmTicket(devCtx, {
      workType: "INCIDENT",
      deskDomain: "IT",
      category: "Network / VPN",
      title: "Production Bastion VPN Unreachable",
      impact: 1,
      urgency: 1,
    });
    expect(inc.priority).toBe(1);
    expect(inc.assignmentGroupId).toBe(group.id);

    // SLA Pause (On Hold) -> Resume -> Complete
    const paused = await transitionTicketSla(itCtx, inc.workItemId, "PAUSE");
    expect(paused.slaStage).toBe("PAUSED");

    const resumed = await transitionTicketSla(itCtx, inc.workItemId, "RESUME");
    expect(resumed.slaStage).toBe("IN_PROGRESS");

    const resolved = await transitionTicketSla(itCtx, inc.workItemId, "COMPLETE", "Rotated WireGuard peer keys");
    expect(resolved.slaStage).toBe("COMPLETED");

    // Problem & Root Cause Analysis Linkage
    const prb = await createItsmTicket(itCtx, {
      workType: "PROBLEM",
      deskDomain: "IT",
      category: "Infrastructure",
      title: "Recurring Bastion Cert Rotation Drop",
      impact: 2,
      urgency: 2,
    });
    const rca = await linkIncidentToProblemRca(itCtx, inc.workItemId, prb.workItemId, "Stale CRL timer on edge router");
    expect(rca.problemWorkId).toBe(prb.workItemId);

    // Publish Knowledge Base Article & Search
    await publishKbArticle(itCtx, {
      title: "How to refresh corporate WireGuard VPN config",
      slug: "refresh-wireguard-vpn",
      deskDomain: "IT",
      bodyMarkdown: "Download updated profile from Employee Center and re-import.",
    });

    const hits = await searchKbArticles(devCtx, "WireGuard");
    expect(hits.length).toBe(1);
    expect(hits[0].slug).toBe("refresh-wireguard-vpn");
  });
});
