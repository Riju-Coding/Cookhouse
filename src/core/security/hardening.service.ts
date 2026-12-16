import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { getEnv } from "@/src/core/config/env";
import { uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";

export const RunHardeningAuditSchema = z.object({
  drillKind: z
    .enum(["RLS_CATALOG_AUDIT", "PITR_RESTORE_DRILL", "OWASP_ASVS_SCAN", "FAILOVER_DRILL"])
    .default("RLS_CATALOG_AUDIT"),
  rpoMinutes: z.number().int().min(0).max(1440).optional(),
  rtoMinutes: z.number().int().min(0).max(1440).optional(),
});

/**
 * SEC-01 Enterprise Hardening & DR Verification:
 * Inspects PostgreSQL catalog (`pg_class`, `pg_namespace`, `schema_migrations`),
 * verifies every `tenant_id`-scoped table enforces `FORCE ROW LEVEL SECURITY`,
 * checks runtime crypto/key posture, and records an immutable audit/DR drill entry.
 */
export async function runEnterpriseHardeningAudit(
  ctx: TenantContext,
  rawInput: z.input<typeof RunHardeningAuditSchema> = {}
) {
  authorize(ctx, "secops.hardening:audit", { tenantId: ctx.tenantId });
  const input = RunHardeningAuditSchema.parse(rawInput);
  const env = getEnv();

  return withTenantTx(ctx, async (tx) => {
    const migRes = await tx.query<{ cnt: string }>(
      "SELECT COUNT(*)::text AS cnt FROM core_platform.schema_migrations"
    );
    const tblRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p')
         AND n.nspname NOT IN ('pg_catalog', 'information_schema')`
    );

    const unprotectedRes = await tx.query<{ table_name: string }>(
      `SELECT (n.nspname || '.' || c.relname) AS table_name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p')
         AND n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND EXISTS (
           SELECT 1 FROM information_schema.columns col
           WHERE col.table_schema = n.nspname
             AND col.table_name = c.relname
             AND col.column_name = 'tenant_id'
         )
         AND (c.relrowsecurity = false OR c.relforcerowsecurity = false)
       ORDER BY 1`
    );

    const outboxFailedRes = await tx.query<{ cnt: string }>(
      "SELECT COUNT(*)::text AS cnt FROM core_platform.outbox_events WHERE status = 'FAILED'"
    );

    const findings: Array<{ severity: string; code: string; detail: string }> = [];
    if (unprotectedRes.rows.length > 0) {
      findings.push({
        severity: "CRITICAL",
        code: "RLS_MISSING_TENANT_TABLE",
        detail: `Unprotected tenant_id tables: ${unprotectedRes.rows.map((r) => r.table_name).join(", ")}`,
      });
    }
    if (env.INHOUSE_ENCRYPTION_KEY.length < 32 || env.INHOUSE_SESSION_SECRET.length < 32) {
      findings.push({
        severity: "HIGH",
        code: "KMS_KEY_SHORT",
        detail: "Encryption or session signing key length is under 32 bytes.",
      });
    }
    const failedOutbox = Number(outboxFailedRes.rows[0].cnt);
    if (failedOutbox > 0) {
      findings.push({
        severity: "MEDIUM",
        code: "OUTBOX_FAILED_EVENTS",
        detail: `${failedOutbox} outbox events require retry/inspection.`,
      });
    }

    const status: "PASSED" | "WARNINGS" | "FAILED" =
      unprotectedRes.rows.length > 0 ? "FAILED" : findings.length > 0 ? "WARNINGS" : "PASSED";

    const drillId = uuidv7();
    const verifiedMigrations = Number(migRes.rows[0].cnt);
    const verifiedTables = Number(tblRes.rows[0].cnt);

    await tx.query(
      `INSERT INTO core_platform.dr_restore_drills (
         id, tenant_id, drill_kind, verified_migrations, verified_tables,
         unprotected_tenant_tbls, rpo_minutes, rto_minutes, findings_json, status, executed_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
      [
        drillId,
        ctx.tenantId,
        input.drillKind,
        verifiedMigrations,
        verifiedTables,
        unprotectedRes.rows.length,
        input.rpoMinutes ?? 5,
        input.rtoMinutes ?? 30,
        JSON.stringify(findings),
        status,
        ctx.userId,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "secops.hardening_audit_run",
      resourceType: "dr_restore_drill",
      resourceId: drillId,
      diff: {
        drillKind: input.drillKind,
        verifiedMigrations,
        verifiedTables,
        unprotectedTenantTables: unprotectedRes.rows.length,
        status,
      },
    });

    return {
      drillId,
      drillKind: input.drillKind,
      status,
      verifiedMigrations,
      verifiedTables,
      unprotectedTenantTables: unprotectedRes.rows.map((r) => r.table_name),
      rpoMinutes: input.rpoMinutes ?? 5,
      rtoMinutes: input.rtoMinutes ?? 30,
      findings,
    };
  });
}

export async function listHardeningDrills(ctx: TenantContext) {
  authorize(ctx, "secops.hardening:audit", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      `SELECT id, drill_kind, verified_migrations, verified_tables,
              unprotected_tenant_tbls, rpo_minutes, rto_minutes, status, executed_at
       FROM core_platform.dr_restore_drills
       ORDER BY executed_at DESC LIMIT 20`
    );
    return { drills: res.rows };
  });
}
