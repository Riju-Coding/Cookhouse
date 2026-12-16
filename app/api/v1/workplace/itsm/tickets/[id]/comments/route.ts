import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { addTicketReviewComment, listTicketComments } from "@/src/modules/workplace/itsm.service";

const CommentPostSchema = z.object({
  body: z.string().trim().min(2).max(4000),
  visibility: z.enum(["PUBLIC", "INTERNAL_ONLY"]).default("PUBLIC"),
  nextStatus: z.enum(["IN_PROGRESS", "AWAITING_APPROVAL", "APPROVED", "RESOLVED"]).optional(),
});

export const GET = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ ctx, params }) => {
  const comments = await listTicketComments(ctx!, params.id);
  return NextResponse.json({ comments });
});

export const POST = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ req, ctx, params }) => {
  const input = CommentPostSchema.parse(await req.json());
  const saved = await addTicketReviewComment(ctx!, params.id, input);
  return NextResponse.json(saved, { status: 201 });
});
