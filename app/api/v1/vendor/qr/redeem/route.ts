import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { redeemQrCouponAtCounter } from "@/src/modules/client-meal/dining-qr.service";

const RedeemSchema = z.object({
  signedQrToken: z.string().min(10),
  counterLocId: z.string().uuid().optional(),
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = RedeemSchema.parse(await req.json());
  const redeemed = await redeemQrCouponAtCounter(ctx!, input.signedQrToken, input.counterLocId);
  return NextResponse.json(redeemed);
});
