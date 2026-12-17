import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { legacyCacheHeaders } from "@/src/core/cache/legacy-collection-cache";
import { UnauthorizedError } from "@/src/core/errors/problem";
import {
  createLegacyCatalogItem,
  listLegacyCatalogWithCacheMeta,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";

export const GET = withLegacyIamHandler<{ type: string }>(
  { requireAuth: true },
  async ({ caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const result = await listLegacyCatalogWithCacheMeta(params.type);
    return NextResponse.json({ items: result.items }, { headers: legacyCacheHeaders(result) });
  }
);

export const POST = withLegacyIamHandler<{ type: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    const item = await createLegacyCatalogItem(caller, params.type, body);
    return NextResponse.json({ id: item.id, item }, { status: 201 });
  }
);
