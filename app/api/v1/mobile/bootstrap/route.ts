import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  RegisterDeviceSchema,
  UpdateMobilePreferencesSchema,
  getMobileBootstrapFeed,
  registerMobileDevice,
  updateMobileFoodPreferences,
} from "@/src/modules/client-meal/mobile-bff.service";

const BootstrapPostSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("REGISTER_DEVICE"), payload: RegisterDeviceSchema }),
  z.object({ action: z.literal("UPDATE_PREFERENCES"), payload: UpdateMobilePreferencesSchema }),
]);

export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const ifNoneMatch = req.headers.get("if-none-match");
  const result = await getMobileBootstrapFeed(ctx!, ifNoneMatch);
  if (result.notModified) {
    return new NextResponse(null, { status: 304, headers: { ETag: result.etag, "Cache-Control": "private, max-age=0" } });
  }
  return NextResponse.json(result, { headers: { ETag: result.etag, "Cache-Control": "private, max-age=0" } });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const parsed = BootstrapPostSchema.parse(await req.json());
  if (parsed.action === "REGISTER_DEVICE") {
    return NextResponse.json({ device: await registerMobileDevice(ctx!, parsed.payload) }, { status: 201 });
  }
  return NextResponse.json({ preferences: await updateMobileFoodPreferences(ctx!, parsed.payload) });
});
