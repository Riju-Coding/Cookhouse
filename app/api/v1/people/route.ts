import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  OrgHrmsSettingsSchema,
  UpsertStandardEmployeeSchema,
  bulkImportStandardEmployeesCsv,
  configureOrgHrmsSettings,
  listUnifiedDirectoryAndRoles,
  offboardStandardEmployee,
  upsertStandardEmployee,
} from "@/src/modules/people/unified-people.service";

const PeoplePostSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("UPSERT_EMPLOYEE"), payload: UpsertStandardEmployeeSchema }),
  z.object({ action: z.literal("BULK_CSV"), payload: z.object({ csvText: z.string().min(10) }) }),
  z.object({ action: z.literal("CONFIGURE_HRMS"), payload: OrgHrmsSettingsSchema }),
  z.object({ action: z.literal("OFFBOARD"), payload: z.object({ unifiedEmployeeId: z.string().uuid() }) }),
]);

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  return NextResponse.json(await listUnifiedDirectoryAndRoles(ctx!));
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const parsed = PeoplePostSchema.parse(await req.json());
  if (parsed.action === "UPSERT_EMPLOYEE") {
    return NextResponse.json({ employee: await upsertStandardEmployee(ctx!, parsed.payload) }, { status: 201 });
  }
  if (parsed.action === "BULK_CSV") {
    return NextResponse.json({ result: await bulkImportStandardEmployeesCsv(ctx!, parsed.payload.csvText) }, { status: 201 });
  }
  if (parsed.action === "CONFIGURE_HRMS") {
    return NextResponse.json({ settings: await configureOrgHrmsSettings(ctx!, parsed.payload) });
  }
  return NextResponse.json({ offboarded: await offboardStandardEmployee(ctx!, parsed.payload.unifiedEmployeeId) });
});
