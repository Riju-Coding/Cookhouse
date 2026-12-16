import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { verifyAndRecordSupplierInvoice } from "@/src/modules/vendor-erp/supply.service";

const MatchSchema = z.object({
  poId: z.string().uuid(),
  grnId: z.string().uuid(),
  supplierBillNo: z.string().min(1),
  billedAmount: z.number().nonnegative(),
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = MatchSchema.parse(await req.json());
  const res = await verifyAndRecordSupplierInvoice(ctx!, input);
  return NextResponse.json(res, { status: 201 });
});
