import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  listCalendarMeetings,
  scheduleMeetingWithActionItems,
} from "@/src/modules/workplace/projects-comms.service";

const ScheduleMeetingSchema = z.object({
  title: z.string().min(2).max(200),
  provider: z.enum(["INHOUSE", "GOOGLE_WORKSPACE", "MICROSOFT_365"]).default("MICROSOFT_365"),
  startsAt: z.string().min(10),
  endsAt: z.string().min(10),
  meetingNotes: z.string().max(4000).optional(),
  projectId: z.string().uuid().optional(),
  linkedWorkItemId: z.string().uuid().optional(),
  attendeesEmails: z.array(z.string().email()).max(50).optional(),
  actionItems: z
    .array(z.object({ title: z.string().min(2), assigneeUserId: z.string().uuid().optional() }))
    .max(25)
    .optional(),
});

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const meetings = await listCalendarMeetings(ctx!);
  return NextResponse.json({ meetings });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = ScheduleMeetingSchema.parse(await req.json());
  const created = await scheduleMeetingWithActionItems(ctx!, input);
  return NextResponse.json(created, { status: 201 });
});
