import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { createLegacyPermission, listLegacyPermissions } from "@/src/core/iam/legacy-iam.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async () => {
  const permissions = await listLegacyPermissions();
  return NextResponse.json({ permissions });
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const body = (await req.json()) as Record<string, unknown>;
  const permission = await createLegacyPermission(caller!, body);
  return NextResponse.json({ permission, id: permission.id }, { status: 201 });
});
