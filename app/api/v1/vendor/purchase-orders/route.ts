import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { CreatePurchaseOrderSchema, createPurchaseOrder } from "@/src/modules/vendor-erp/supply.service";

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreatePurchaseOrderSchema.parse(await req.json());
  const po = await createPurchaseOrder(ctx!, input);
  return NextResponse.json({ purchaseOrder: po }, { status: 201 });
});
