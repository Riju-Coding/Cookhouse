import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { offboardClientEmployee } from "@/src/modules/client-meal/dining-qr.service";

export const POST = withApiHandler<{ id: string }>({ requireAuth: true }, async ({ ctx, params }) => {
  const res = await offboardClientEmployee(ctx!, params.id);
  return NextResponse.json(res);
});
