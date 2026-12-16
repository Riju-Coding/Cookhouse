import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { listClientMenusForBuilding } from "@/src/modules/client-meal/menu-governance.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const buildingLocId = req.nextUrl.searchParams.get("buildingLocId") ?? undefined;
  const serviceDate = req.nextUrl.searchParams.get("serviceDate") ?? undefined;
  const publishedOnly = req.nextUrl.searchParams.get("publishedOnly") !== "false";
  const slots = await listClientMenusForBuilding(ctx!, {
    buildingLocId,
    serviceDate,
    publishedOnly,
  });
  return NextResponse.json({ slots });
});
