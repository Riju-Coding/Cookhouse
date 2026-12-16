import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { decideLeaveOrWfhRequest } from "@/src/modules/workplace/hrms.service";

const DecideSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  notes: z.string().max(1000).optional(),
});

export const POST = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ req, ctx, params }) => {
  const body = DecideSchema.parse(await req.json());
  const res = await decideLeaveOrWfhRequest(ctx!, params.id, body.decision, body.notes);
  return NextResponse.json(res);
});
