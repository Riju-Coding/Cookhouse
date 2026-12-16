import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { createLegacyRole, listLegacyRoles } from "@/src/core/iam/legacy-iam.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req }) => {
  const userType = req.nextUrl.searchParams.get("userType") ?? undefined;
  const hasEntityFilter = req.nextUrl.searchParams.has("entityId");
  const rawEntityId = req.nextUrl.searchParams.get("entityId");
  const entityId = rawEntityId === "__null__" ? null : rawEntityId;
  const roles = await listLegacyRoles({ userType, entityId, hasEntityFilter });
  return NextResponse.json({ roles });
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const body = (await req.json()) as Record<string, unknown>;
  const role = await createLegacyRole(caller!, body);
  return NextResponse.json({ role, id: role.id }, { status: 201 });
});
