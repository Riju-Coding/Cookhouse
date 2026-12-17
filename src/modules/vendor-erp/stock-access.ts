import { ForbiddenError } from "@/src/core/errors/problem";
import { callerCan, type LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";

/** Any of these lets a user open the stock workspace (read-only at minimum). */
export const STOCK_VIEW_PERMISSIONS = [
  "stock.ledger:view",
  "stock.purchase:view",
  "stock.issue:view",
  "stock.opening:view",
] as const;

/** Any of these means the user records or changes stock (used for cache refresh after writes). */
export const STOCK_WRITE_PERMISSIONS = [
  "stock.opening:edit",
  "stock.purchase:create",
  "stock.purchase:edit",
  "stock.purchase:delete",
  "stock.issue:create",
  "stock.issue:edit",
  "stock.issue:delete",
  "stock.department:manage",
] as const;

export function assertStockViewer(caller: LegacyCallerContext): void {
  if (!STOCK_VIEW_PERMISSIONS.some((k) => callerCan(caller, k))) {
    throw new ForbiddenError("You do not have access to stock management.", "MISSING_PERMISSION");
  }
}

export function assertStockWriter(caller: LegacyCallerContext): void {
  if (!STOCK_WRITE_PERMISSIONS.some((k) => callerCan(caller, k))) {
    throw new ForbiddenError("You do not have permission to change stock.", "MISSING_PERMISSION");
  }
}
