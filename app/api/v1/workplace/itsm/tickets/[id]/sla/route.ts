import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { transitionTicketSla } from "@/src/modules/workplace/itsm.service";

const SlaActionSchema = z.object({
  action: z.enum(["PAUSE", "RESUME", "COMPLETE"]),
  resolutionNotes: z.string().max(1000).optional(),
});

export const POST = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ req, ctx, params }) => {
  const body = SlaActionSchema.parse(await req.json());
  const res = await transitionTicketSla(ctx!, params.id, body.action, body.resolutionNotes);
  return NextResponse.json(res);
});
