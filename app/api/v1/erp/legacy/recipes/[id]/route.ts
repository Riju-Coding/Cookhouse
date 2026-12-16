import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import { updateLegacyRecipe } from "@/src/modules/vendor-erp/legacy-erp-stock.service";

export const PATCH = withLegacyIamHandler<{ id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    const src = body?.sourceCollection === "recipes" ? "recipes" : "recipeMaster";
    await updateLegacyRecipe(caller, params.id, body, src);
    return NextResponse.json({ ok: true });
  }
);
