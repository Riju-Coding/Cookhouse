import { ForbiddenError } from "@/src/core/errors/problem";
import type { TenantContext } from "@/src/core/db/types";

export type SensitivityTier = "STANDARD" | "CONFIDENTIAL" | "HR_RESTRICTED";

export interface PolicyTarget {
  tenantId?: string;
  counterpartyOrgId?: string | null;
  locationId?: string | null;
  sensitivity?: SensitivityTier;
  requesterUserId?: string;
}

/**
 * Server-side Scoped RBAC + ABAC Policy Decision Point (PDP).
 * Evaluated on every API route & service mutation BEFORE database access.
 */
export function authorize(ctx: TenantContext, permissionKey: string, target?: PolicyTarget): void {
  // 1. RBAC Permission Check
  if (!ctx.permissions.has(permissionKey)) {
    throw new ForbiddenError(`Missing required permission: ${permissionKey}`);
  }

  if (!target) return;

  // 2. Tenant / B2B Contract Boundary Check
  if (target.tenantId && target.tenantId !== ctx.tenantId) {
    const allowedCounterparty = target.counterpartyOrgId && target.counterpartyOrgId === ctx.tenantId;
    if (!allowedCounterparty) {
      throw new ForbiddenError("Cross-tenant resource access denied by policy guard.");
    }
  }

  // 3. ABAC Geographical / Facility Scope Binding (e.g. Building Admin / Kitchen Manager)
  if (target.locationId && ctx.scopedLocationIds.length > 0) {
    if (!ctx.scopedLocationIds.includes(target.locationId)) {
      throw new ForbiddenError("Action outside assigned building/kitchen location scope.");
    }
  }

  // 4. HRSD-Style Confidentiality Isolation (`HR_RESTRICTED` blocked unless explicit HR PII perm held)
  if (target.sensitivity === "HR_RESTRICTED") {
    if (!ctx.permissions.has("hrms.pii:read") && !ctx.permissions.has("hrms.payroll:export")) {
      throw new ForbiddenError("Restricted HR/Payroll records require explicit HR scope.");
    }
  }
}

/**
 * Enforces Separation of Duties (SoD): requester cannot approve or decide their own submission.
 */
export function assertSeparationOfDuties(ctx: TenantContext, requesterUserId: string): void {
  if (requesterUserId === ctx.userId) {
    throw new ForbiddenError(
      "Separation of Duties violation: requester cannot approve their own submission.",
      "SOD_VIOLATION"
    );
  }
}
