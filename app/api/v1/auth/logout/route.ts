import { NextResponse } from "next/server";
import { withApiHandler, clearAuthCookies, extractBearerOrCookieToken } from "@/src/core/http/handler";
import { revokeSessionByAccessToken } from "@/src/core/iam/auth.service";

export const POST = withApiHandler({ requireAuth: false }, async ({ req, ipAddress }) => {
  const { token } = extractBearerOrCookieToken(req);
  if (token) {
    await revokeSessionByAccessToken(token, ipAddress);
  }
  const res = NextResponse.json({ status: "LOGGED_OUT" });
  clearAuthCookies(res);
  return res;
});
