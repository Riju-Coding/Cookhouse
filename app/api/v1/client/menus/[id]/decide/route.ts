import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { decideCompanyMenu } from "@/src/modules/client-meal/menu-governance.service";

const DecideMenuSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  notes: z.string().max(1000).optional(),
});

export const POST = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ req, ctx, params }) => {
  const input = DecideMenuSchema.parse(await req.json());
  const result = await decideCompanyMenu(ctx!, params.id, input.decision, input.notes);
  return NextResponse.json(result);
});
