import { runMigrations } from "@/src/core/db/migrator";
import { ensureSystemRolesSeeded } from "@/src/core/tenancy/organizations.service";

let bootPromise: Promise<void> | null = null;

/**
 * Ensures PostgreSQL migrations & system role permissions have been applied idempotently.
 */
export async function ensureCoreDbReady(): Promise<void> {
  if (!bootPromise) {
    bootPromise = runMigrations()
      .then(() => ensureSystemRolesSeeded())
      .then(() => undefined)
      .catch((err) => {
        bootPromise = null;
        throw err;
      });
  }
  return bootPromise;
}

export function resetCoreDbBootForTest(): void {
  bootPromise = null;
}
