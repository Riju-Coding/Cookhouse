import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { ReceiveGrnSchema, recordGoodsReceipt } from "@/src/modules/vendor-erp/supply.service";

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = ReceiveGrnSchema.parse(await req.json());
  const grn = await recordGoodsReceipt(ctx!, input);
  return NextResponse.json({ grn }, { status: 201 });
});
