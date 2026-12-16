import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { CreateSupplierSchema, createSupplier } from "@/src/modules/vendor-erp/supply.service";

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateSupplierSchema.parse(await req.json());
  const supplier = await createSupplier(ctx!, input);
  return NextResponse.json({ supplier }, { status: 201 });
});
