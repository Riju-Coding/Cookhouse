import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { SubmitFeedbackSchema, submitMobileMealFeedback } from "@/src/modules/client-meal/mobile-bff.service";

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const payload = SubmitFeedbackSchema.parse(await req.json());
  const feedback = await submitMobileMealFeedback(ctx!, payload);
  return NextResponse.json({ feedback }, { status: 201 });
});
