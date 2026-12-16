import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  ClockAttendanceSchema,
  clockAttendanceForSelf,
  listAttendanceLogs,
} from "@/src/modules/workplace/hrms.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const logs = await listAttendanceLogs(ctx!);
  return NextResponse.json({ logs });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = ClockAttendanceSchema.parse(await req.json());
  const log = await clockAttendanceForSelf(ctx!, input);
  return NextResponse.json({ attendance: log }, { status: 201 });
});
