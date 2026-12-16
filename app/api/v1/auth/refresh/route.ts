import { NextResponse } from "next/server";
import { withApiHandler, setAuthCookies, REFRESH_COOKIE_NAME } from "@/src/core/http/handler";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { rotateRefreshToken } from "@/src/core/iam/auth.service";
import { UnauthorizedError } from "@/src/core/errors/problem";

export const POST = withApiHandler({ requireAuth: false, rateLimitPerMin: 40 }, async ({ req, ipAddress }) => {
  await ensureCoreDbReady();
  const body = await req.json().catch(() => ({}));
  const rawToken =
    (typeof body?.refreshToken === "string" ? body.refreshToken : null) ??
    req.cookies.get(REFRESH_COOKIE_NAME)?.value ??
    null;

  if (!rawToken) {
    throw new UnauthorizedError("Missing refresh token.");
  }

  const rotated = await rotateRefreshToken(rawToken, ipAddress);
  const res = NextResponse.json({ status: "REFRESHED" });
  setAuthCookies(res, rotated);
  return res;
});
