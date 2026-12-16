import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import {
  RegisterAssetSchema,
  allocateAssetToUser,
  registerAsset,
  registerComplianceRiskWithCapa,
} from "@/src/modules/workplace/itam-grc.service";

const ItamGrcPostSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("REGISTER_ASSET"), payload: RegisterAssetSchema }),
  z.object({
    action: z.literal("ALLOCATE_ASSET"),
    payload: z.object({ assetId: z.string().uuid(), userId: z.string().uuid() }),
  }),
  z.object({
    action: z.literal("LOG_RISK_CAPA"),
    payload: z.object({
      framework: z.enum(["ISO27001", "SOC2", "DPDP_2023", "FSSAI", "INTERNAL"]),
      controlCode: z.string().min(2),
      title: z.string().min(3),
      severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]),
    }),
  }),
]);

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const data = await withTenantTx(ctx!, async (tx) => {
    const assets = await tx.query(
      "SELECT id, asset_tag, asset_kind, model_name, assigned_to_user_id, lifecycle_status FROM itam_grc.assets ORDER BY asset_tag"
    );
    const risks = await tx.query(
      "SELECT id, framework, control_code, title, severity, status, linked_work_item_id FROM itam_grc.risks_controls ORDER BY created_at DESC"
    );
    return { assets: assets.rows, risks: risks.rows };
  });
  return NextResponse.json(data);
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const parsed = ItamGrcPostSchema.parse(await req.json());
  if (parsed.action === "REGISTER_ASSET") {
    return NextResponse.json({ asset: await registerAsset(ctx!, parsed.payload) }, { status: 201 });
  }
  if (parsed.action === "ALLOCATE_ASSET") {
    return NextResponse.json(await allocateAssetToUser(ctx!, parsed.payload.assetId, parsed.payload.userId));
  }
  return NextResponse.json(await registerComplianceRiskWithCapa(ctx!, parsed.payload), { status: 201 });
});
