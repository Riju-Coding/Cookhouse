import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import { legacyCacheHeaders } from "@/src/core/cache/legacy-collection-cache";
import {
  createPhase3Doc,
  listPhase3DocsWithCacheMeta,
} from "@/src/modules/client-meal/legacy-phase3.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const collection = req.nextUrl.searchParams.get("collection") || "";
  if (!collection) throw new ValidationError("collection query param is required");
  const result = await listPhase3DocsWithCacheMeta(collection);
  return NextResponse.json({ items: result.items }, { headers: legacyCacheHeaders(result) });
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const collection = String(body?.collection || "");
  if (!collection) throw new ValidationError("collection is required");
  const data = (body?.data && typeof body.data === "object" ? body.data : {}) as Record<string, unknown>;
  const item = await createPhase3Doc(caller, collection, data, body?.id ? String(body.id) : undefined);
  return NextResponse.json({ id: item.id, item }, { status: 201 });
});
