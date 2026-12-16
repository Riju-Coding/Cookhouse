import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import {
  PlaceMealOrderSchema,
  placeMealOrderWithQr,
  topupEmployeeWallet,
} from "@/src/modules/client-meal/dining-qr.service";

const OrderPostSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("PLACE_ORDER"), payload: PlaceMealOrderSchema }),
  z.object({
    action: z.literal("WALLET_TOPUP"),
    payload: z.object({
      employeeId: z.string().uuid(),
      amountInr: z.number().positive(),
      idempotencyKey: z.string().min(6),
    }),
  }),
]);

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const orders = await withTenantTx(ctx!, async (tx) => {
    const res = await tx.query(
      `SELECT o.id, o.service_date::text, o.order_kind, o.gross_amount::text,
              o.subsidy_amount::text, o.copay_amount::text, o.order_status,
              q.coupon_code, q.redeemed_at
       FROM client_meal.meal_orders o
       LEFT JOIN client_meal.qr_coupons q ON q.order_id = o.id
       ORDER BY o.created_at DESC LIMIT 50`
    );
    return res.rows;
  });
  return NextResponse.json({ orders });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const parsed = OrderPostSchema.parse(await req.json());
  if (parsed.action === "WALLET_TOPUP") {
    const wallet = await topupEmployeeWallet(ctx!, parsed.payload);
    return NextResponse.json({ wallet }, { status: 201 });
  }
  const order = await placeMealOrderWithQr(ctx!, parsed.payload);
  return NextResponse.json({ order }, { status: 201 });
});
