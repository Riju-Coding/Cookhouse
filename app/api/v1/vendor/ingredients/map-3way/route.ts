import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  UpsertExternalMappingSchema,
  upsertThreeWayMapping,
} from "@/src/modules/vendor-erp/catalog.service";

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = UpsertExternalMappingSchema.parse(await req.json());
  const mapping = await upsertThreeWayMapping(ctx!, input);
  return NextResponse.json({ mapping }, { status: 201 });
});
