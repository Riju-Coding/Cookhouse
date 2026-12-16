import { runInTransaction } from "@/src/core/db/pool";
import type { SqlClient, TenantContext } from "@/src/core/db/types";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Mandatory tenant-scoped transaction wrapper.
 * Executes inside an explicit ACID transaction using:
 *   1. `SET LOCAL ROLE inhousefm_app` (NOSUPERUSER NOBYPASSRLS)
 *   2. Transaction-scoped `set_config(..., true)` (PgBouncer transaction-pool safe)
 */
export async function withTenantTx<T>(
  ctx: Pick<TenantContext, "tenantId" | "userId" | "orgType"> & { permissions?: Set<string> },
  fn: (tx: SqlClient) => Promise<T>
): Promise<T> {
  if (!UUID_REGEX.test(ctx.tenantId) || !UUID_REGEX.test(ctx.userId)) {
    throw new Error("Invalid tenantId or userId UUID in tenant transaction context.");
  }

  const hrScope =
    ctx.permissions && (ctx.permissions.has("hrms.pii:read") || ctx.permissions.has("hrms.payroll:export"))
      ? "GRANTED"
      : "DENIED";

  return runInTransaction(async (tx) => {
    await tx.query("SET LOCAL ROLE inhousefm_app");
    await tx.query("SELECT set_config('app.current_tenant_id', $1, true)", [ctx.tenantId]);
    await tx.query("SELECT set_config('app.current_user_id', $1, true)", [ctx.userId]);
    await tx.query("SELECT set_config('app.current_org_type', $1, true)", [ctx.orgType]);
    await tx.query("SELECT set_config('app.current_hr_scope', $1, true)", [hrScope]);
    return fn(tx);
  });
}

/**
 * Read-Replica / Analytics query wrapper:
 * Executes inside a `READ ONLY` tenant-scoped transaction with `inhousefm_app`
 * and an explicit `statement_timeout` guard to protect OLTP workloads.
 */
export async function withAnalyticsReadTx<T>(
  ctx: Pick<TenantContext, "tenantId" | "userId" | "orgType"> & { permissions?: Set<string> },
  fn: (tx: SqlClient) => Promise<T>,
  statementTimeoutMs = 5000
): Promise<T> {
  const safeTimeout = Math.max(500, Math.min(30000, Math.floor(statementTimeoutMs)));
  return withTenantTx(ctx, async (tx) => {
    await tx.query("SET LOCAL TRANSACTION READ ONLY");
    await tx.query(`SET LOCAL statement_timeout = '${safeTimeout}ms'`);
    return fn(tx);
  });
}

/**
 * Explicitly executes as `inhousefm_app` WITHOUT setting any tenant context.
 * Used exclusively by automated security tests to verify fail-closed default-deny behavior.
 */
export async function withUnscopedAppRoleTx<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> {
  return runInTransaction(async (tx) => {
    await tx.query("SET LOCAL ROLE inhousefm_app");
    return fn(tx);
  });
}

/**
 * System-level transaction strictly for IAM bootstrap, login/token lookup, and tenant provisioning.
 * Application domain services MUST NOT use `withSystemTx`.
 */
export async function withSystemTx<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> {
  return runInTransaction(fn);
}
