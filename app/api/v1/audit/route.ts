import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { authorize } from "@/src/core/iam/policy";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import { listAuditLogsForTenant } from "@/src/core/audit/audit.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  authorize(ctx!, "audit.log:read", { tenantId: ctx!.tenantId });
  const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? "50");
  const logs = await withTenantTx(ctx!, (tx) => listAuditLogsForTenant(tx, ctx!, limitParam));
  return NextResponse.json({ auditLogs: logs });
});
