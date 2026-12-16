import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { CreateLocationSchema, createLocation, listLocations } from "@/src/core/tenancy/organizations.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const locations = await listLocations(ctx!);
  return NextResponse.json({ locations });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateLocationSchema.parse(await req.json());
  const location = await createLocation(ctx!, input);
  return NextResponse.json({ location }, { status: 201 });
});
