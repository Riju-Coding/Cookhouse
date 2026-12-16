import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import type { TenantContext } from "@/src/core/db/types";
import { toProblemDetails, RateLimitError, UnauthorizedError, ForbiddenError } from "@/src/core/errors/problem";
import { resolveTenantContextFromToken } from "@/src/core/iam/auth.service";
import { randomToken, uuidv7 } from "@/src/core/security/crypto";

export const ACCESS_COOKIE_NAME = "inhousefm_access";
export const REFRESH_COOKIE_NAME = "inhousefm_refresh";
export const CSRF_COOKIE_NAME = "inhousefm_csrf";

export interface RateLimitMeta {
  limit: number;
  remaining: number;
  resetEpochSec: number;
}

// Sliding-window bounded in-process API rate limiter (Redis-compatible counters)
const apiHits = new Map<string, { count: number; resetAt: number }>();

function checkApiRateLimit(key: string, maxPerMin = 120): RateLimitMeta {
  const now = Date.now();
  if (apiHits.size > 10_000) {
    for (const [k, v] of apiHits.entries()) {
      if (v.resetAt <= now) apiHits.delete(k);
    }
  }

  let bucket = apiHits.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 1, resetAt: now + 60_000 };
    apiHits.set(key, bucket);
    return { limit: maxPerMin, remaining: Math.max(0, maxPerMin - 1), resetEpochSec: Math.ceil(bucket.resetAt / 1000) };
  }

  bucket.count++;
  const remaining = Math.max(0, maxPerMin - bucket.count);
  const resetEpochSec = Math.ceil(bucket.resetAt / 1000);
  if (bucket.count > maxPerMin) {
    throw new RateLimitError(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)));
  }
  return { limit: maxPerMin, remaining, resetEpochSec };
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function extractBearerOrCookieToken(req: NextRequest): { token: string | null; viaCookie: boolean } {
  const authHeader = req.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    return { token: authHeader.slice(7).trim(), viaCookie: false };
  }
  const cookieToken = req.cookies.get(ACCESS_COOKIE_NAME)?.value ?? null;
  return { token: cookieToken, viaCookie: Boolean(cookieToken) };
}

export function setAuthCookies(
  res: NextResponse,
  tokens: { accessToken: string; refreshToken?: string }
): void {
  const isProd = process.env.NODE_ENV === "production";
  res.cookies.set(ACCESS_COOKIE_NAME, tokens.accessToken, {
    httpOnly: true,
    secure: isProd,
    sameSite: "lax",
    path: "/",
    maxAge: 15 * 60,
  });
  if (tokens.refreshToken) {
    res.cookies.set(REFRESH_COOKIE_NAME, tokens.refreshToken, {
      httpOnly: true,
      secure: isProd,
      sameSite: "lax",
      path: "/api/v1/auth",
      maxAge: 14 * 86400,
    });
  }
  res.cookies.set(CSRF_COOKIE_NAME, randomToken(16), {
    httpOnly: false, // readable by JS for double-submit CSRF header `x-csrf-token`
    secure: isProd,
    sameSite: "lax",
    path: "/",
    maxAge: 14 * 86400,
  });
}

export function clearAuthCookies(res: NextResponse): void {
  res.cookies.delete(ACCESS_COOKIE_NAME);
  res.cookies.delete(REFRESH_COOKIE_NAME);
  res.cookies.delete(CSRF_COOKIE_NAME);
}

export function resetRateLimitBucketsForTest(): void {
  apiHits.clear();
}

function applyApiSecurityHeaders(headers: Headers, traceId: string, rateMeta?: RateLimitMeta): void {
  headers.set("x-trace-id", traceId);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "no-referrer");
  if (!headers.has("cache-control")) {
    headers.set("cache-control", "no-store");
  }
  if (rateMeta) {
    headers.set("x-ratelimit-limit", String(rateMeta.limit));
    headers.set("x-ratelimit-remaining", String(rateMeta.remaining));
    headers.set("x-ratelimit-reset", String(rateMeta.resetEpochSec));
  }
}

export function withApiHandler<TParams = unknown>(
  options: { requireAuth?: boolean; rateLimitPerMin?: number },
  handler: (args: {
    req: NextRequest;
    ctx: TenantContext | null;
    traceId: string;
    ipAddress: string;
    params: TParams;
  }) => Promise<NextResponse>
) {
  return async (req: NextRequest, routeCtx?: { params?: Promise<TParams> | TParams }) => {
    const traceId = req.headers.get("x-request-id") || uuidv7();
    const ipAddress =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "127.0.0.1";

    let rateMeta: RateLimitMeta | undefined;
    try {
      rateMeta = checkApiRateLimit(`${ipAddress}:${req.nextUrl.pathname}`, options.rateLimitPerMin ?? 120);

      let ctx: TenantContext | null = null;
      if (options.requireAuth !== false) {
        const { token, viaCookie } = extractBearerOrCookieToken(req);
        if (!token) throw new UnauthorizedError("Missing authentication token.");

        // Enforce timing-safe CSRF double-submit check on state-changing cookie-authenticated web calls
        if (viaCookie && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
          const csrfCookie = req.cookies.get(CSRF_COOKIE_NAME)?.value;
          const csrfHeader = req.headers.get("x-csrf-token");
          if (!csrfCookie || !csrfHeader || !timingSafeEqualStrings(csrfCookie, csrfHeader)) {
            throw new ForbiddenError("Invalid or missing CSRF verification token.", "CSRF_FAILED");
          }
        }

        ctx = await resolveTenantContextFromToken(token, {
          traceId,
          ipAddress,
          userAgent: req.headers.get("user-agent") ?? undefined,
        });
      }

      const rawParams = routeCtx?.params;
      const resolvedParams =
        rawParams && typeof (rawParams as Promise<TParams>).then === "function"
          ? await (rawParams as Promise<TParams>)
          : ((rawParams ?? {}) as TParams);

      const response = await handler({ req, ctx, traceId, ipAddress, params: resolvedParams });
      applyApiSecurityHeaders(response.headers, traceId, rateMeta);
      return response;
    } catch (err) {
      const problem = toProblemDetails(err, traceId);
      const errRes = NextResponse.json(problem, {
        status: problem.status,
        headers: {
          "content-type": "application/problem+json",
        },
      });
      if (err instanceof RateLimitError) {
        errRes.headers.set("retry-after", String(err.retryAfterSec));
        errRes.headers.set("x-ratelimit-remaining", "0");
      }
      applyApiSecurityHeaders(errRes.headers, traceId, rateMeta);
      return errRes;
    }
  };
}
