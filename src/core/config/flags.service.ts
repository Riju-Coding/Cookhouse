import { z } from "zod";
import { withSystemTx } from "@/src/core/db/tenant-tx";
import { invalidateLegacyCollections } from "@/src/core/cache/legacy-collection-cache";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { recordAuditInTx } from "@/src/core/audit/audit.service";

export const UpdateFeatureFlagsSchema = z.object({
  flags: z.record(z.boolean()),
});

export async function getTenantFeatureFlags(ctx: TenantContext): Promise<Record<string, boolean>> {
  return withSystemTx(async (tx) => {
    const res = await tx.query<{ feature_flags: Record<string, boolean> }>(
      "SELECT feature_flags FROM core_tenancy.organizations WHERE id = $1",
      [ctx.tenantId]
    );
    return res.rows[0]?.feature_flags ?? {};
  });
}

export async function setTenantFeatureFlags(
  ctx: TenantContext,
  flags: Record<string, boolean>
): Promise<Record<string, boolean>> {
  authorize(ctx, "platform.flags:manage", { tenantId: ctx.tenantId });
  const parsed = UpdateFeatureFlagsSchema.parse({ flags });

  const legacyCacheResult = await withSystemTx(async (tx) => {
    const current = await tx.query<{ feature_flags: Record<string, boolean> }>(
      "SELECT feature_flags FROM core_tenancy.organizations WHERE id = $1",
      [ctx.tenantId]
    );
    const merged = { ...(current.rows[0]?.feature_flags ?? {}), ...parsed.flags };

    await tx.query(
      "UPDATE core_tenancy.organizations SET feature_flags = $2::jsonb WHERE id = $1",
      [ctx.tenantId, JSON.stringify(merged)]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "config.feature_flags_updated",
      resourceType: "organization",
      resourceId: ctx.tenantId,
      diff: parsed.flags,
    });

    return merged;
  });
  // The legacy companies/vendors/buildings lists read these tables through a cache.
  await invalidateLegacyCollections("phase3", ["companies", "vendors", "buildings"]);
  return legacyCacheResult;
}
