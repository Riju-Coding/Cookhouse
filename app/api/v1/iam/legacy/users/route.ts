import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { createLegacyUser, listLegacyUsers } from "@/src/core/iam/legacy-iam.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const vendorId = req.nextUrl.searchParams.get("vendorId") ?? undefined;
  const companyId = req.nextUrl.searchParams.get("companyId") ?? undefined;
  const users = await listLegacyUsers(caller!, { vendorId, companyId });
  return NextResponse.json({ users });
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const body = (await req.json()) as Record<string, unknown>;
  const user = await createLegacyUser(caller!, body);
  return NextResponse.json({ user, id: user.id }, { status: 201 });
});
