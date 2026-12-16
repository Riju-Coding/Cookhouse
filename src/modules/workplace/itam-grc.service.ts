import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ConflictError, NotFoundError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";

export const RegisterAssetSchema = z.object({
  assetTag: z.string().min(2).max(40),
  serialNumber: z.string().max(80).optional(),
  assetKind: z.enum(["LAPTOP", "DESKTOP", "TABLET", "QR_SCANNER", "PRINTER", "SOFTWARE_LICENSE"]),
  modelName: z.string().min(2).max(120),
  locationId: z.string().uuid().optional(),
  warrantyExpiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export async function registerAsset(ctx: TenantContext, rawInput: z.input<typeof RegisterAssetSchema>) {
  authorize(ctx, "itam.asset:manage", { tenantId: ctx.tenantId });
  const input = RegisterAssetSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO itam_grc.assets (
         id, tenant_id, asset_tag, serial_number, asset_kind, model_name, location_id, warranty_expiry, lifecycle_status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, 'IN_STOCK')`,
      [
        id,
        ctx.tenantId,
        input.assetTag,
        input.serialNumber ?? null,
        input.assetKind,
        input.modelName,
        input.locationId ?? null,
        input.warrantyExpiry ?? null,
      ]
    );
    return { id, ...input, lifecycleStatus: "IN_STOCK" as const };
  });
}

export async function allocateAssetToUser(ctx: TenantContext, assetId: string, userId: string) {
  authorize(ctx, "itam.asset:manage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{ id: string; lifecycle_status: string }>(
      "SELECT id, lifecycle_status FROM itam_grc.assets WHERE id = $1 FOR UPDATE",
      [assetId]
    );
    const asset = res.rows[0];
    if (!asset) throw new NotFoundError("IT Asset not found.");
    if (asset.lifecycle_status !== "IN_STOCK") {
      throw new ConflictError(`Asset is currently ${asset.lifecycle_status} and cannot be allocated.`);
    }

    await tx.query(
      "UPDATE itam_grc.assets SET assigned_to_user_id = $2, lifecycle_status = 'ALLOCATED' WHERE id = $1",
      [assetId, userId]
    );
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "itam.asset_allocated",
      resourceType: "asset",
      resourceId: assetId,
      diff: { assignedToUserId: userId },
    });
    return { assetId, assignedToUserId: userId, lifecycleStatus: "ALLOCATED" as const };
  });
}

export async function returnAssetToStock(ctx: TenantContext, assetId: string) {
  authorize(ctx, "itam.asset:manage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      "UPDATE itam_grc.assets SET assigned_to_user_id = NULL, lifecycle_status = 'IN_STOCK' WHERE id = $1 RETURNING id",
      [assetId]
    );
    if (res.rowCount === 0) throw new NotFoundError("IT Asset not found.");
    return { assetId, lifecycleStatus: "IN_STOCK" as const };
  });
}

export async function registerComplianceRiskWithCapa(
  ctx: TenantContext,
  input: {
    framework: "ISO27001" | "SOC2" | "DPDP_2023" | "FSSAI" | "INTERNAL";
    controlCode: string;
    title: string;
    severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  }
) {
  authorize(ctx, "grc.risk:manage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const capaWorkId = uuidv7();
    const ticketNo = `CAP-${Date.now().toString().slice(-6)}-${capaWorkId.slice(0, 4).toUpperCase()}`;
    await tx.query(
      `INSERT INTO core_work.work_items (
         id, tenant_id, work_type, ticket_number, title, status, priority, requester_user_id
       ) VALUES ($1, $2, 'CAPA', $3, $4, 'NEW', $5, $6)`,
      [
        capaWorkId,
        ctx.tenantId,
        ticketNo,
        `[${input.framework} ${input.controlCode}] ${input.title}`,
        input.severity === "CRITICAL" ? 1 : input.severity === "HIGH" ? 2 : 3,
        ctx.userId,
      ]
    );

    const riskId = uuidv7();
    await tx.query(
      `INSERT INTO itam_grc.risks_controls (
         id, tenant_id, framework, control_code, title, severity, owner_user_id, status, linked_work_item_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'OPEN', $8)`,
      [riskId, ctx.tenantId, input.framework, input.controlCode, input.title, input.severity, ctx.userId, capaWorkId]
    );
    return { riskId, capaWorkId, ticketNo, status: "OPEN" as const };
  });
}
