import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import {
  deleteLegacyCatalogItem,
  updateLegacyCatalogItem,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";

export const PATCH = withLegacyIamHandler<{ type: string; id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    await updateLegacyCatalogItem(caller, params.type, params.id, body);
    return NextResponse.json({ ok: true });
  }
);

export const DELETE = withLegacyIamHandler<{ type: string; id: string }>(
  { requireAuth: true },
  async ({ caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    await deleteLegacyCatalogItem(caller, params.type, params.id);
    return NextResponse.json({ ok: true });
  }
);
