import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { getMobileBootstrapFeed, placeMobileMealOrder } from "@/src/modules/client-meal/mobile-bff.service";

const MobileOrderSchema = z.object({
  menuSlotId: z.string().uuid(),
  idempotencyKey: z.string().min(6).max(120),
});

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const feed = await getMobileBootstrapFeed(ctx!);
  if (feed.notModified) {
    return NextResponse.json({ mealHistory: [], activeCoupons: [] });
  }
  return NextResponse.json({
    walletBalanceInr: feed.walletBalanceInr,
    activeCoupons: feed.activeCoupons,
    mealHistory: feed.mealHistory,
  });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const payload = MobileOrderSchema.parse(await req.json());
  const order = await placeMobileMealOrder(ctx!, payload);
  return NextResponse.json({ order }, { status: 201 });
});
