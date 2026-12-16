import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { listMyOrganizations } from "@/src/core/iam/auth.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const organizations = await listMyOrganizations(ctx!);
  return NextResponse.json({
    userId: ctx!.userId,
    activeTenantId: ctx!.tenantId,
    orgType: ctx!.orgType,
    roles: ctx!.roleSlugs,
    permissions: [...ctx!.permissions],
    scopedLocationIds: ctx!.scopedLocationIds,
    organizations,
  });
});
