import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { listLegacyAccessPaths, saveLegacyAccessPath } from "@/src/core/iam/legacy-iam.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req }) => {
  const userType = req.nextUrl.searchParams.get("userType") ?? undefined;
  const entityId = req.nextUrl.searchParams.get("entityId") ?? undefined;
  const status = req.nextUrl.searchParams.get("status") ?? undefined;
  const accessPaths = await listLegacyAccessPaths({ userType, entityId, status });
  return NextResponse.json({ accessPaths });
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const body = (await req.json()) as Record<string, unknown>;
  const accessPath = await saveLegacyAccessPath(caller!, body);
  return NextResponse.json({ accessPath, id: accessPath.id }, { status: 201 });
});
