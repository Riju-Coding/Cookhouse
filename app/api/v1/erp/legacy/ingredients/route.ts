import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { legacyCacheHeaders } from "@/src/core/cache/legacy-collection-cache";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import {
  createLegacyIngredient,
  listLegacyIngredientsWithCacheMeta,
  updateLegacyIngredient,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const result = await listLegacyIngredientsWithCacheMeta();
  return NextResponse.json({ items: result.items }, { headers: legacyCacheHeaders(result) });
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const item = await createLegacyIngredient(caller, body);
  return NextResponse.json({ id: item.id, item }, { status: 201 });
});

export const PATCH = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const updates = Array.isArray(body?.updates) ? body.updates : [];
  if (!updates.length) throw new ValidationError("updates array is required");
  let count = 0;
  for (const u of updates) {
    if (u?.id && u?.data && typeof u.data === "object") {
      await updateLegacyIngredient(caller, String(u.id), u.data);
      count++;
    }
  }
  return NextResponse.json({ ok: true, count });
});
