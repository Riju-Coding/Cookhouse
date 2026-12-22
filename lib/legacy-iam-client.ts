import { auth } from "@/lib/firebase";
import { recordLegacyCacheMeta } from "@/lib/legacy-cache-meta";

function readCsrfCookie(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)inhousefm_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

/** API error that keeps the HTTP status, so callers can tell "access denied" from "server down". */
export class LegacyApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
    this.name = "LegacyApiError"
  }
}

/** True when the server refused the caller (signed out or missing permission): never fall back to Firestore. */
export function isAccessDeniedError(err: unknown): boolean {
  return err instanceof LegacyApiError && (err.status === 401 || err.status === 403)
}

/**
 * Browser fetch helper for Phase 1 Cloud SQL IAM APIs.
 * Sends INhouseFM HTTP-only session cookies (+ double-submit CSRF token)
 * and falls back to the active Firebase ID token when signed in via Firebase Auth.
 */
export async function legacyIamFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const csrf = readCsrfCookie();
  if (csrf && init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    headers.set("x-csrf-token", csrf);
  }

  if (!headers.has("authorization") && auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) headers.set("authorization", `Bearer ${idToken}`);
    } catch {
      // Cookie-based INhouseFM auth remains usable without Firebase client token
    }
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new LegacyApiError(errBody.detail || errBody.title || `IAM API failed (${res.status})`, res.status, errBody.code);
  }
  recordLegacyCacheMeta(path, res.headers);
  return (await res.json()) as T;
}

/** Like legacyIamFetch, for a file response (e.g. an Excel download). Returns the file and its name. */
export async function legacyIamFetchFile(path: string): Promise<{ blob: Blob; fileName: string }> {
  const headers = new Headers();
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) headers.set("authorization", `Bearer ${idToken}`);
    } catch {
      // Cookie session still works without the Firebase token
    }
  }
  const res = await fetch(path, { headers, credentials: "include" });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new LegacyApiError(errBody.detail || errBody.title || `Download failed (${res.status})`, res.status, errBody.code);
  }
  const disposition = res.headers.get("content-disposition") || "";
  const fileName = /filename="?([^";]+)"?/i.exec(disposition)?.[1] || "download";
  return { blob: await res.blob(), fileName };
}

/**
 * Exchanges a Firebase ID token for INhouseFM HTTP-only session cookies so both
 * legacy pages and new `/api/v1/*` Cloud SQL endpoints share one authenticated session.
 */
export async function syncFirebaseSessionToSql(idToken: string): Promise<boolean> {
  try {
    const res = await fetch("/api/v1/auth/firebase-exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ idToken }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface LegacyAccountCheckResult {
  exists: boolean;
  userId?: string;
  name?: string;
  userType?: "super_admin" | "vendor_staff" | "company_user" | "employee";
  status?: "active" | "inactive";
  hasFirebaseUid?: boolean;
  entityName?: string | null;
}

export async function checkLegacyAccount(
  email: string,
  userType?: "super_admin" | "vendor_staff" | "company_user" | "employee"
): Promise<LegacyAccountCheckResult> {
  const res = await fetch("/api/v1/iam/legacy/check-account", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ email: email.trim(), ...(userType ? { userType } : {}) }),
  });
  if (!res.ok) {
    throw new Error(`Account lookup failed (${res.status})`);
  }
  return (await res.json()) as LegacyAccountCheckResult;
}

export async function completeLegacyFirebaseRegistration(input: {
  idToken: string;
  userId: string;
  name?: string;
}): Promise<void> {
  const res = await fetch("/api/v1/iam/legacy/check-account", {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${input.idToken}`,
    },
    credentials: "include",
    body: JSON.stringify({ userId: input.userId, name: input.name }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Failed to link registered account in Cloud SQL.");
  }
}

export async function bestEffortMirror(fn: () => Promise<unknown>): Promise<void> {
  if (process.env.NEXT_PUBLIC_DISABLE_FIRESTORE_MIRROR === "true") return;
  if (!auth.currentUser) return;
  try {
    await fn();
  } catch {
    // Non-fatal: Cloud SQL is the primary store
  }
}
