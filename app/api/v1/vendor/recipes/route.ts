import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { CreateRecipeVersionSchema, createRecipeWithBom } from "@/src/modules/vendor-erp/catalog.service";

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateRecipeVersionSchema.parse(await req.json());
  const created = await createRecipeWithBom(ctx!, input);
  return NextResponse.json(created, { status: 201 });
});
