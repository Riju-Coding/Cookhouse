import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  getTenantFeatureFlags,
  setTenantFeatureFlags,
  UpdateFeatureFlagsSchema,
} from "@/src/core/config/flags.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const flags = await getTenantFeatureFlags(ctx!);
  return NextResponse.json({ featureFlags: flags });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const { flags } = UpdateFeatureFlagsSchema.parse(await req.json());
  const merged = await setTenantFeatureFlags(ctx!, flags);
  return NextResponse.json({ featureFlags: merged });
});
