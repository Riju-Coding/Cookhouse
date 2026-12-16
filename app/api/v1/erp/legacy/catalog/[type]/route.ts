import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import {
  createLegacyCatalogItem,
  listLegacyCatalog,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";

export const GET = withLegacyIamHandler<{ type: string }>(
  { requireAuth: true },
  async ({ caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const items = await listLegacyCatalog(params.type);
    return NextResponse.json({ items });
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
