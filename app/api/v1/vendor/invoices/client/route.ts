import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  GenerateClientInvoiceSchema,
  draftClientInvoice,
  listClientInvoices,
} from "@/src/modules/vendor-erp/operations-billing.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const invoices = await listClientInvoices(ctx!);
  return NextResponse.json({ invoices });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = GenerateClientInvoiceSchema.parse(await req.json());
  const invoice = await draftClientInvoice(ctx!, input);
  return NextResponse.json({ invoice }, { status: 201 });
});
