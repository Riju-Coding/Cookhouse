import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { approvePurchaseOrder } from "@/src/modules/vendor-erp/supply.service";

export const POST = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ ctx, params }) => {
  const res = await approvePurchaseOrder(ctx!, params.id);
  return NextResponse.json(res);
});
