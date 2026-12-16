import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  CreateIngredientSchema,
  createCanonicalIngredient,
  getThreeWayReconciliationView,
} from "@/src/modules/vendor-erp/catalog.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const modeParam = req.nextUrl.searchParams.get("mode");
  const mode =
    modeParam === "LEGACY_SQL" || modeParam === "STORE_RATE_LIST" ? modeParam : "MASTER";
  const ingredients = await getThreeWayReconciliationView(ctx!, mode);
  return NextResponse.json({ displayMode: mode, ingredients });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateIngredientSchema.parse(await req.json());
  const ingredient = await createCanonicalIngredient(ctx!, input);
  return NextResponse.json({ ingredient }, { status: 201 });
});
