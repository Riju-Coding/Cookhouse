import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { computeRecipeCostingAndAllergens } from "@/src/modules/vendor-erp/catalog.service";

export const GET = withApiHandler<{ versionId: string }>({ requireAuth: true }, async ({ ctx, params }) => {
  const costing = await computeRecipeCostingAndAllergens(ctx!, params.versionId);
  return NextResponse.json(costing);
});
