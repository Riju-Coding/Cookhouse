import { withSystemTx } from "@/src/core/db/tenant-tx";
import type { SqlClient, TenantContext } from "@/src/core/db/types";
import { uuidv7 } from "@/src/core/security/crypto";

export interface AuditEntryInput {
  tenantId: string | null;
  actorUserId: string | null;
  impersonatorId?: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  ipAddress?: string;
  userAgent?: string;
  diff?: Record<string, unknown>;
}

/**
 * Writes an immutable audit row inside the caller's ACID PostgreSQL transaction
 * so audit logging succeeds or rolls back atomically with the business mutation.
 */
export async function recordAuditInTx(tx: SqlClient, input: AuditEntryInput): Promise<string> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO core_platform.audit_logs (
       id, tenant_id, actor_user_id, impersonator_id,
       action, resource_type, resource_id, ip_address, user_agent, diff_json
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::inet, $9, $10::jsonb)`,
    [
      id,
      input.tenantId,
      input.actorUserId,
      input.impersonatorId ?? null,
      input.action,
      input.resourceType,
      input.resourceId,
      input.ipAddress ?? null,
      input.userAgent ?? null,
      input.diff ? JSON.stringify(input.diff) : null,
    ]
  );
  return id;
}

export async function recordSecurityAudit(input: AuditEntryInput): Promise<string> {
  return withSystemTx(async (tx) => recordAuditInTx(tx, input));
}

export async function listAuditLogsForTenant(
  tx: SqlClient,
  ctx: TenantContext,
  limit = 50
): Promise<Array<Record<string, unknown>>> {
  const safeLimit = Math.min(Math.max(1, limit), 200);
  const res = await tx.query(
    `SELECT id, created_at, tenant_id, actor_user_id, action, resource_type, resource_id, diff_json
     FROM core_platform.audit_logs
     WHERE tenant_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [ctx.tenantId, safeLimit]
  );
  return res.rows;
}
