import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { CreateOrganizationSchema, provisionOrganization } from "@/src/core/tenancy/organizations.service";
import { listMyOrganizations } from "@/src/core/iam/auth.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const orgs = await listMyOrganizations(ctx!);
  return NextResponse.json({ organizations: orgs });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateOrganizationSchema.parse(await req.json());
  const created = await provisionOrganization(ctx!, input);
  return NextResponse.json({ organization: created }, { status: 201 });
});
