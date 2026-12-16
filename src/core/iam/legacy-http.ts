import { NextRequest, NextResponse } from "next/server";
import { toProblemDetails } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { resolveLegacyCaller, type LegacyCallerContext } from "@/src/core/iam/legacy-iam.service";

/**
 * Shared route wrapper for Phase 1 Legacy IAM endpoints.
 * Authenticates callers via either INhouseFM HTTP-only session cookies or
 * server-verified Firebase ID tokens, and normalizes errors to RFC 9457.
 */
export function withLegacyIamHandler<TParams = Record<string, string>>(
  options: { requireAuth?: boolean } = {},
  handler: (args: {
    req: NextRequest;
    caller: LegacyCallerContext | null;
    params: TParams;
  }) => Promise<NextResponse>
) {
  return async (req: NextRequest, routeCtx?: { params?: Promise<TParams> | TParams }) => {
    const traceId = req.headers.get("x-request-id") || uuidv7();
    try {
      const caller =
        options.requireAuth === false
          ? null
          : await resolveLegacyCaller(req, {
              requireCsrfOnCookieWrite: true,
              traceId,
              ipAddress:
                req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
                req.headers.get("x-real-ip") ||
                "127.0.0.1",
            });

      const rawParams = routeCtx?.params;
      const params =
        rawParams && typeof (rawParams as Promise<TParams>).then === "function"
          ? await (rawParams as Promise<TParams>)
          : ((rawParams ?? {}) as TParams);

      const res = await handler({ req, caller, params });
      res.headers.set("x-trace-id", traceId);
      res.headers.set("x-content-type-options", "nosniff");
      res.headers.set("x-frame-options", "DENY");
      res.headers.set("cache-control", "no-store");
      return res;
    } catch (err) {
      const problem = toProblemDetails(err, traceId);
      return NextResponse.json(problem, {
        status: problem.status,
        headers: {
          "content-type": "application/problem+json",
          "x-trace-id": traceId,
          "cache-control": "no-store",
        },
      });
    }
  };
}
