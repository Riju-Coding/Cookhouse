import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import { legacyCacheHeaders } from "@/src/core/cache/legacy-collection-cache";
import { createPhase4Doc, listPhase4DocsWithCacheMeta } from "@/src/modules/workforce/legacy-phase4.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const sp = req.nextUrl.searchParams;
  const collection = sp.get("collection") || "";
  if (!collection) throw new ValidationError("collection query param is required");

  const limitParam = sp.get("limit");
  const limit = limitParam ? Number(limitParam) : undefined;
  const sinceIso = sp.get("sinceIso") || undefined;
  const untilIso = sp.get("untilIso") || undefined;

  const result = await listPhase4DocsWithCacheMeta(caller, collection, {
    ...(limit && Number.isFinite(limit) ? { limit } : {}),
    ...(sinceIso ? { sinceIso } : {}),
    ...(untilIso ? { untilIso } : {}),
  });
  return NextResponse.json({ items: result.items }, { headers: legacyCacheHeaders(result) });
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const collection = String(body?.collection || "");
  if (!collection) throw new ValidationError("collection is required");
  const data = (body?.data && typeof body.data === "object" ? body.data : {}) as Record<string, unknown>;
  const item = await createPhase4Doc(caller, collection, data, body?.id ? String(body.id) : undefined);
  return NextResponse.json({ id: item.id, item }, { status: 201 });
});
