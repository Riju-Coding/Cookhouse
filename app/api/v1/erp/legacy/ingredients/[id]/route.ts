import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import {
  deleteLegacyIngredient,
  updateLegacyIngredient,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";

export const PATCH = withLegacyIamHandler<{ id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    await updateLegacyIngredient(caller, params.id, body);
    return NextResponse.json({ ok: true });
  }
);

export const DELETE = withLegacyIamHandler<{ id: string }>(
  { requireAuth: true },
  async ({ caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    await deleteLegacyIngredient(caller, params.id);
    return NextResponse.json({ ok: true });
  }
);
