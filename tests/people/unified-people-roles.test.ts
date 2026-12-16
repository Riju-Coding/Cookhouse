import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetEnvCacheForTest } from "@/src/core/config/env";
import { resetTestDatabase, closeDbPools } from "@/src/core/db/pool";
import { runMigrations } from "@/src/core/db/migrator";
import { withSystemTx, withUnscopedAppRoleTx } from "@/src/core/db/tenant-tx";
import { provisionOrganization, ensureSystemRolesSeeded } from "@/src/core/tenancy/organizations.service";
import {
  createUserAccount,
  grantOrgMembership,
  loginWithPassword,
  resolveTenantContextFromToken,
} from "@/src/core/iam/auth.service";
import {
  configureOrgHrmsSettings,
  upsertStandardEmployee,
  bulkImportStandardEmployeesCsv,
  offboardStandardEmployee,
  listUnifiedDirectoryAndRoles,
  STANDARD_HRMS_CSV_HEADERS,
} from "@/src/modules/people/unified-people.service";
import { ForbiddenError } from "@/src/core/errors/problem";
import { addTicketReviewComment, createItsmTicket, listTicketComments } from "@/src/modules/workplace/itsm.service";
import { listCalendarMeetings, scheduleMeetingWithActionItems } from "@/src/modules/workplace/projects-comms.service";
import {
  registerDevopsIntegration,
  registerRepository,
  triggerSandboxPipelineRun,
} from "@/src/modules/workplace/devops.service";
import {
  allocateEmployeeLeaveQuota,
  clockAttendanceForSelf,
  decideLeaveOrWfhRequest,
  getEmployee360Profile,
  listCompensationStructuresSummary,
  submitLeaveOrWfhRequest,
  updateEmployeePersonalProfile,
  upsertEmployeeSalaryStructure,
} from "@/src/modules/workplace/hrms.service";

describe("Unified Standard Employee & Ecosystem Role-Separation Firewall (Migration 0012)", () => {
  let opOrgId: string;
  let vendorOrgId: string;
  let clientOrgId: string;

  let opToken: string;
  let vendorToken: string;
  let clientToken: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.INHOUSE_DB_ENGINE = "pglite";
    resetEnvCacheForTest();
    await resetTestDatabase();

    const mig = await runMigrations();
    expect(mig.applied.length).toBeGreaterThanOrEqual(12);
    await ensureSystemRolesSeeded();

    const op = await provisionOrganization(null, {
      orgType: "PLATFORM_OPERATOR",
      legalName: "INhouseFM HQ",
      displayName: "INhouseFM",
      slug: "op-p12",
    });
    const vnd = await provisionOrganization(null, {
      orgType: "VENDOR",
      legalName: "Cookhouse Kitchens",
      displayName: "Cookhouse",
      slug: "vnd-p12",
    });
    const cli = await provisionOrganization(null, {
      orgType: "CLIENT",
      legalName: "Vertex Corp",
      displayName: "Vertex",
      slug: "cli-p12",
    });

    opOrgId = op.id;
    vendorOrgId = vnd.id;
    clientOrgId = cli.id;

    const uOp = await createUserAccount({ email: "op@p12.test", fullName: "Op Lead", password: "Password!2026" });
    const uVnd = await createUserAccount({ email: "vnd@p12.test", fullName: "Vnd Owner", password: "Password!2026" });
    const uCli = await createUserAccount({ email: "cli@p12.test", fullName: "Cli HR", password: "Password!2026" });

    await grantOrgMembership(null, { userId: uOp.id, tenantId: opOrgId, roleSlugs: ["internal_hr_exec"] });
    await grantOrgMembership(null, { userId: uVnd.id, tenantId: vendorOrgId, roleSlugs: ["vendor_owner"] });
    await grantOrgMembership(null, { userId: uCli.id, tenantId: clientOrgId, roleSlugs: ["client_hr_admin"] });

    const [lOp, lV, lC] = await Promise.all([
      loginWithPassword({ email: "op@p12.test", password: "Password!2026" }),
      loginWithPassword({ email: "vnd@p12.test", password: "Password!2026" }),
      loginWithPassword({ email: "cli@p12.test", password: "Password!2026" }),
    ]);

    if (lOp.status !== "AUTHENTICATED" || lV.status !== "AUTHENTICATED" || lC.status !== "AUTHENTICATED") {
      throw new Error("Expected authenticated test tokens");
    }

    opToken = lOp.accessToken;
    vendorToken = lV.accessToken;
    clientToken = lC.accessToken;
  });

  afterAll(async () => {
    await closeDbPools();
  });

  it("1. Enforces Strict Role Firewall across Service Guard AND PostgreSQL Trigger (Internal != Vendor != Client)", async () => {
    const rogueUser = await createUserAccount({
      email: "rogue@p12.test",
      fullName: "Boundary Test",
      password: "Password!2026",
    });

    // Cannot grant VENDOR role inside PLATFORM_OPERATOR org
    await expect(
      grantOrgMembership(null, { userId: rogueUser.id, tenantId: opOrgId, roleSlugs: ["vendor_owner"] })
    ).rejects.toThrow(ForbiddenError);

    // Cannot grant INTERNAL role inside VENDOR org
    await expect(
      grantOrgMembership(null, { userId: rogueUser.id, tenantId: vendorOrgId, roleSlugs: ["platform_super_admin"] })
    ).rejects.toThrow(ForbiddenError);

    // Raw SQL trigger check: bypass service layer and attempt cross-org role insert directly in PostgreSQL
    const validClientMem = await grantOrgMembership(null, {
      userId: rogueUser.id,
      tenantId: clientOrgId,
      roleSlugs: ["client_employee"],
    });
    await expect(
      withSystemTx(async (tx) => {
        const vndRole = await tx.query<{ id: string }>(
          "SELECT id FROM core_iam.roles WHERE slug = 'vendor_kitchen_manager' LIMIT 1"
        );
        await tx.query(
          "INSERT INTO core_iam.membership_roles (membership_id, role_id) VALUES ($1, $2)",
          [validClientMem.membershipId, vndRole.rows[0].id]
        );
      })
    ).rejects.toThrow(/ROLE_SCOPE_MISMATCH/);

    // Vendor onboarding service rejects assigning internal_hr_exec or client_hr_admin
    const vCtx = await resolveTenantContextFromToken(vendorToken, { traceId: "p12_t1_v" });
    await expect(
      upsertStandardEmployee(vCtx, {
        employeeCode: "CHK-BAD-1",
        fullName: "Bad Role Attempt",
        officialEmail: "bad@p12.test",
        roleSlug: "internal_hr_exec",
      })
    ).rejects.toThrow(ForbiddenError);
  });

  it("2. Supports One Unified Standard HRMS Model + CSV Import + Offboard Cascade Across Internal, Vendor & Client", async () => {
    const opCtx = await resolveTenantContextFromToken(opToken, { traceId: "p12_t2_op" });
    const vCtx = await resolveTenantContextFromToken(vendorToken, { traceId: "p12_t2_v" });
    const cCtx = await resolveTenantContextFromToken(clientToken, { traceId: "p12_t2_c" });

    // Enable Standard HRMS Model for both Vendor & Client orgs
    const vCfg = await configureOrgHrmsSettings(vCtx, {
      hrmsEnabled: true,
      attendanceMode: "SHIFT_ONLY",
      employeeCodePrefix: "CHK",
    });
    expect(vCfg.employeeCodePrefix).toBe("CHK");

    const cCfg = await configureOrgHrmsSettings(cCtx, {
      hrmsEnabled: true,
      attendanceMode: "GEOFENCED",
      employeeCodePrefix: "VTX",
    });
    expect(cCfg.employeeCodePrefix).toBe("VTX");

    // 1) Internal INhouseFM Staff -> syncs `unified_employees` + `hrms.employees`
    const intEmp = await upsertStandardEmployee(opCtx, {
      employeeCode: "INFM-010",
      fullName: "Aarav Ops",
      officialEmail: "aarav@inhousefm.test",
      department: "Platform Ops",
      designation: "Ops Manager",
      roleSlug: "internal_ops_manager",
    });
    expect(intEmp.hrmsEmployeeId).toBeTruthy();

    // 2) Vendor Staff -> syncs `unified_employees` + `erp_vendor.vendor_crew` with FSSAI KYC
    const vndEmp = await upsertStandardEmployee(vCtx, {
      employeeCode: "CHK-010",
      fullName: "Ramesh Chef",
      officialEmail: "ramesh@cookhouse.test",
      phoneE164: "+919800001010",
      department: "Hot Kitchen",
      designation: "Executive Chef",
      workMode: "ONSITE_KITCHEN",
      roleSlug: "vendor_executive_chef",
      medicalCertExpiry: "2027-06-30",
      policeVerified: true,
    });
    expect(vndEmp.vendorCrewId).toBeTruthy();

    // 3) Client Employee -> syncs `unified_employees` + `client_meal.client_employees` + CSV Bulk Import
    const csvSample = [
      STANDARD_HRMS_CSV_HEADERS.join(","),
      "VTX-101,Meera Client,meera@vertex.test,+919800002020,Engineering,Developer,GENERAL_IST,FULL_TIME,HYBRID,2026-12-01,client_employee,RFID-991,VEG,,",
    ].join("\n");
    const bulkRes = await bulkImportStandardEmployeesCsv(cCtx, csvSample);
    expect(bulkRes.importedCount).toBe(1);

    // Check Directory & Strict Tenant/Role Separation
    const vDir = await listUnifiedDirectoryAndRoles(vCtx);
    expect(vDir.employees.length).toBe(1);
    expect(vDir.employees[0].employee_code).toBe("CHK-010");
    expect(vDir.availableRoles.every((r) => r.orgType === "VENDOR")).toBe(true);

    const cDir = await listUnifiedDirectoryAndRoles(cCtx);
    expect(cDir.employees.length).toBe(1);
    expect(cDir.employees[0].employee_code).toBe("VTX-101");
    expect(cDir.availableRoles.every((r) => r.orgType === "CLIENT")).toBe(true);

    // Offboard Client Employee -> cascades across unified directory, membership, and client_employees
    const off = await offboardStandardEmployee(cCtx, cDir.employees[0].id);
    expect(off.lifecycleStatus).toBe("OFFBOARDED");

    // Unscoped raw SQL fails closed (0 rows)
    const unscoped = await withUnscopedAppRoleTx(async (tx) => {
      const ue = await tx.query("SELECT id FROM people.unified_employees");
      return ue.rowCount;
    });
    expect(unscoped).toBe(0);
  });

  it("onboards Main Developer (internal_lead_developer) with password login & ticket-linked Outlook/ICS meetings", async () => {
    const opCtx = await resolveTenantContextFromToken(opToken, { traceId: "p12_t3_op" });

    const leadDev = await upsertStandardEmployee(opCtx, {
      employeeCode: "INFM-DEV-001",
      fullName: "Arjun Main Dev",
      officialEmail: "leaddev@inhousefm.test",
      department: "Platform Engineering",
      designation: "Main Developer",
      roleSlug: "internal_lead_developer",
      initialPassword: "LeadDevStrongPass!2026",
    });
    expect(leadDev.hrmsEmployeeId).toBeTruthy();

    const devLogin = await loginWithPassword({
      email: "leaddev@inhousefm.test",
      password: "LeadDevStrongPass!2026",
    });
    expect(devLogin.status).toBe("AUTHENTICATED");
    if (devLogin.status !== "AUTHENTICATED") {
      throw new Error("Expected AUTHENTICATED login for leaddev@inhousefm.test");
    }
    const devCtx = await resolveTenantContextFromToken(devLogin.accessToken, { traceId: "p12_t3_dev" });
    expect(devCtx.roleSlugs).toContain("internal_lead_developer");
    expect(devCtx.permissions.has("itsm.ticket:triage")).toBe(true);
    expect(devCtx.permissions.has("devops.release:approve")).toBe(true);
    expect(devCtx.permissions.has("hrms.payroll:export")).toBe(false);

    const devTicket = await createItsmTicket(devCtx, {
      deskDomain: "IT",
      category: "Platform Development",
      title: "Roll out Vendor Multi-Env Login Switcher",
      impact: 1,
      urgency: 2,
    });
    expect(devTicket.ticketNumber).toMatch(/^INC|^REQ/);

    const mtg = await scheduleMeetingWithActionItems(devCtx, {
      title: "Architecture & Vendor Switcher Sync",
      provider: "MICROSOFT_365",
      startsAt: "2026-12-06T09:00:00Z",
      endsAt: "2026-12-06T09:45:00Z",
      linkedWorkItemId: devTicket.workItemId,
      attendeesEmails: ["leaddev@inhousefm.test", "ops@inhousefm.test"],
      meetingNotes: "Review INhouseFM ticket & Outlook invite sync.",
    });
    expect(mtg.icsContent).toContain("BEGIN:VCALENDAR");
    expect(mtg.icsContent).toContain("ATTENDEE;RSVP=TRUE:mailto:leaddev@inhousefm.test");
    expect(mtg.outlookComposeUrl).toContain("outlook.office.com/calendar/0/deeplink/compose");
    expect(mtg.googleCalendarUrl).toContain("calendar.google.com/calendar/render");

    const listed = await listCalendarMeetings(devCtx);
    expect(listed.some((m) => m.id === mtg.meetingId && m.linked_work_item_id === devTicket.workItemId)).toBe(true);

    // Manager / Lead Dev posts review comment, transitions ticket status & logs Sandbox CI test run
    await addTicketReviewComment(devCtx, devTicket.workItemId, {
      body: "Code review looks solid — running staging CI tests before CAB.",
      visibility: "PUBLIC",
      nextStatus: "APPROVED",
    });
    const comments = await listTicketComments(devCtx, devTicket.workItemId);
    expect(comments.some((c) => c.body.includes("running staging CI tests"))).toBe(true);

    const ciInteg = await registerDevopsIntegration(devCtx, {
      provider: "GITHUB",
      baseUrl: "https://api.github.com",
      apiToken: "ghp_sandbox_token_123456",
      webhookSecret: "whsec_sandbox_secret_123456",
    });
    const repo = await registerRepository(devCtx, {
      integrationId: ciInteg.integrationId,
      provider: "GITHUB",
      repoFullName: "inhousefm/staging-sandbox",
    });
    const ciRun = await triggerSandboxPipelineRun(devCtx, {
      repoId: repo.id,
      branchName: "feat/vendor-switcher",
      commitSha: "abcdef123456",
      testsPassed: 45,
      testsFailed: 0,
      sastFindings: 0,
    });
    expect(ciRun.buildStatus).toBe("PASSED");
  });

  it("4. Full HRMS 360°: Salary Breakup (HRSD Gate), Personal Profile, Attendance & Leave Balance Deduction", async () => {
    const hrCtx = await resolveTenantContextFromToken(opToken, { traceId: "p15_t4_hr" });
    const dir = await listUnifiedDirectoryAndRoles(hrCtx);
    const leadDevRow = dir.employees.find((e) => e.employee_code === "INFM-DEV-001");
    if (!leadDevRow) throw new Error("Expected leadDevRow to exist");

    // Update Personal & Job Profile
    await updateEmployeePersonalProfile(hrCtx, leadDevRow.id, {
      bloodGroup: "O+",
      gender: "MALE",
      dateOfBirth: "1996-05-14",
      currentAddress: "Indiranagar, Bengaluru",
      emergencyContactName: "Kavita",
      emergencyContactPhone: "+919800009999",
    });

    // Save Encrypted Salary Structure + Statutory KYC (Basic/HRA/PF/PT/Net/Bank/PAN/UAN)
    const comp = await upsertEmployeeSalaryStructure(hrCtx, {
      unifiedEmployeeId: leadDevRow.id,
      monthlyCtcInr: 120000,
      taxRegime: "NEW",
      bankAccountNo: "445566778899",
      ifscCode: "HDFC0001234",
      pan: "ABCDE1234F",
      uan: "100123456789",
    });
    expect(comp.breakup.basicInr).toBe(60000);
    expect(comp.breakup.hraInr).toBe(24000);
    expect(comp.breakup.employerPfInr).toBe(1800);
    expect(comp.breakup.professionalTaxInr).toBe(200);
    expect(comp.breakup.netTakeHomeInr).toBe(116200);

    // Adjust Leave Quota + Submit Leave Request as Lead Dev + Approve as HR
    const quotas = await allocateEmployeeLeaveQuota(hrCtx, {
      unifiedEmployeeId: leadDevRow.id,
      leaveYear: 2026,
      leaveType: "ANNUAL_LEAVE",
      allocatedDays: 18,
    });
    expect(quotas.find((q) => q.leaveType === "ANNUAL_LEAVE")?.allocatedDays).toBe(18);

    const devLogin = await loginWithPassword({
      email: "leaddev@inhousefm.test",
      password: "LeadDevStrongPass!2026",
    });
    if (devLogin.status !== "AUTHENTICATED") throw new Error("Expected Lead Dev login");
    const devCtx = await resolveTenantContextFromToken(devLogin.accessToken, { traceId: "p15_t4_dev" });

    await clockAttendanceForSelf(devCtx, { workDate: "2026-12-04", workMode: "OFFICE" });
    const leaveReq = await submitLeaveOrWfhRequest(devCtx, {
      requestKind: "ANNUAL_LEAVE",
      startDate: "2026-12-10",
      endDate: "2026-12-12",
      reason: "Year-end family trip",
    });
    expect(leaveReq.daysCount).toBe(3);

    await decideLeaveOrWfhRequest(hrCtx, leaveReq.leaveWfhId, "APPROVED", "Enjoy!");

    // Inspect Full 360° Profile as HR -> Sees decrypted salary & deducted leave balance (18 - 3 = 15)
    const hrView = await getEmployee360Profile(hrCtx, leadDevRow.id);
    expect(hrView.employee.blood_group).toBe("O+");
    expect(hrView.salaryVisible).toBe(true);
    expect(hrView.compensation?.breakup.netTakeHomeInr).toBe(116200);
    expect(hrView.compensation?.bankAccountMasked).toBe("******8899");
    const annBal = hrView.leaveBalances.find((b) => b.leaveType === "ANNUAL_LEAVE");
    expect(annBal?.usedDays).toBe(3);
    expect(annBal?.availableDays).toBe(15);

    const summary = await listCompensationStructuresSummary(hrCtx);
    expect(summary.length).toBeGreaterThanOrEqual(1);

    // Lead Dev viewing own 360° profile sees leaves & attendance, NEVER salary/HRSD table
    const selfView = await getEmployee360Profile(devCtx, leadDevRow.id);
    expect(selfView.salaryVisible).toBe(false);
    expect(selfView.compensation).toBeNull();
    expect(selfView.attendanceLogs.length).toBeGreaterThanOrEqual(1);
    await expect(listCompensationStructuresSummary(devCtx)).rejects.toThrow(ForbiddenError);
  });
});
