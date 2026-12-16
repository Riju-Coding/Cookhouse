import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  createUserAccount,
  grantOrgMembership,
  GrantMembershipSchema,
  listTenantMemberships,
} from "@/src/core/iam/auth.service";

const InviteMembershipBodySchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(2),
  password: z.string().min(10).optional(),
  roleSlugs: z.array(z.string()).min(1),
  scopedLocationIds: z.array(z.string().uuid()).default([]),
  department: z.string().optional(),
  designation: z.string().optional(),
});

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const memberships = await listTenantMemberships(ctx!);
  return NextResponse.json({ memberships });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const body = InviteMembershipBodySchema.parse(await req.json());
  const user = await createUserAccount({
    email: body.email,
    fullName: body.fullName,
    password: body.password,
  }).catch(() => null);

  // If user already exists or was newly created, grant inside active tenant only (never trusting body.tenantId)
  let targetUserId = user?.id;
  if (!targetUserId) {
    const { withSystemTx } = await import("@/src/core/db/tenant-tx");
    const existing = await withSystemTx((tx) =>
      tx.query<{ id: string }>("SELECT id FROM core_iam.users WHERE email = $1", [body.email])
    );
    targetUserId = existing.rows[0]?.id;
  }

  const membershipInput = GrantMembershipSchema.parse({
    userId: targetUserId,
    tenantId: ctx!.tenantId,
    roleSlugs: body.roleSlugs,
    scopedLocationIds: body.scopedLocationIds,
    department: body.department,
    designation: body.designation,
  });

  const membership = await grantOrgMembership(ctx!, membershipInput);
  return NextResponse.json({ membership }, { status: 201 });
});
