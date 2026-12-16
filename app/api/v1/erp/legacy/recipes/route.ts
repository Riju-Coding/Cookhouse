import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import {
  listLegacyRecipes,
  updateLegacyRecipesBatch,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const srcParam = req.nextUrl.searchParams.get("source") || "recipeMaster";
  const src = srcParam === "recipes" || srcParam === "all" ? srcParam : "recipeMaster";
  const items = await listLegacyRecipes(src);
  return NextResponse.json({ items });
});

export const PATCH = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const updates = Array.isArray(body?.updates) ? body.updates : [];
  if (!updates.length) throw new ValidationError("updates array is required");
  const count = await updateLegacyRecipesBatch(caller, updates);
  return NextResponse.json({ ok: true, count });
});
