/**
 * One way for browser code to call the INhouseFM v1 API: cookie session,
 * CSRF header on writes, and the server's problem message as the error text.
 *
 *   const data = await platformFetch<PeopleList>("/api/v1/platform/people-360?q=ravi")
 *   await platformFetch("/api/v1/platform/mail-center", { method: "POST", body: { action: "SAVE" } })
 */
export class PlatformFetchError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
  }
}

function readCsrfCookie(): string {
  if (typeof document === "undefined") return ""
  const match = document.cookie.match(/(?:^|;\s*)inhousefm_csrf=([^;]+)/)
  return match ? decodeURIComponent(match[1]) : ""
}

export async function platformFetch<T = unknown>(
  url: string,
  options: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; signal?: AbortSignal } = {}
): Promise<T> {
  const method = options.method ?? "GET"
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers["content-type"] = "application/json"
  if (method !== "GET") {
    const csrf = readCsrfCookie()
    if (csrf) headers["x-csrf-token"] = csrf
  }
  const res = await fetch(url, {
    method,
    headers,
    credentials: "include",
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  })
  const text = await res.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!res.ok) {
    const problem = (data ?? {}) as { detail?: string; title?: string; message?: string; code?: string }
    const message =
      problem.detail ||
      problem.message ||
      problem.title ||
      (res.status === 401 ? "Your session has ended. Sign in again." : `Request failed (${res.status}).`)
    throw new PlatformFetchError(message, res.status, problem.code)
  }
  return data as T
}
