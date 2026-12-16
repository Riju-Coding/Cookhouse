import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import { authorize } from "@/src/core/iam/policy";
import { uuidv7 } from "@/src/core/security/crypto";

const CreateCrewSchema = z.object({
  fullName: z.string().min(2).max(120),
  roleTitle: z.string().min(2).max(80),
  phoneE164: z.string().max(24).optional(),
  policeVerified: z.boolean().default(false),
});

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  authorize(ctx!, "vendor.menu:publish", { tenantId: ctx!.tenantId });
  const data = await withTenantTx(ctx!, async (tx) => {
    const crew = await tx.query(
      `SELECT id, full_name, role_title, phone_e164, medical_cert_expiry::text, police_verified, status
       FROM erp_vendor.vendor_crew
       ORDER BY full_name ASC LIMIT 200`
    );
    const memberships = await tx.query(
      `SELECT u.id AS user_id, u.full_name, u.email, m.designation, m.department, m.status
       FROM core_iam.org_memberships m
       JOIN core_iam.users u ON u.id = m.user_id
       WHERE m.tenant_id = $1
       ORDER BY u.full_name ASC LIMIT 200`,
      [ctx!.tenantId]
    );
    return { crew: crew.rows, memberships: memberships.rows };
  });
  return NextResponse.json(data);
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  authorize(ctx!, "erp.vendor:manage", { tenantId: ctx!.tenantId });
  const input = CreateCrewSchema.parse(await req.json());
  const row = await withTenantTx(ctx!, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO erp_vendor.vendor_crew (id, tenant_id, full_name, role_title, phone_e164, police_verified, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE')`,
      [id, ctx!.tenantId, input.fullName, input.roleTitle, input.phoneE164 || null, input.policeVerified]
    );
    return { id, ...input, status: "ACTIVE" as const };
  });
  return NextResponse.json({ crewMember: row }, { status: 201 });
});
