import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler, setAuthCookies } from "@/src/core/http/handler";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { exchangeFirebaseIdToken } from "@/src/core/iam/auth.service";

const ExchangeSchema = z.object({
  idToken: z.string().min(10),
  preferredTenantId: z.string().uuid().optional(),
});

export const POST = withApiHandler({ requireAuth: false, rateLimitPerMin: 30 }, async ({ req, ipAddress }) => {
  await ensureCoreDbReady();
  const body = ExchangeSchema.parse(await req.json());
  const result = await exchangeFirebaseIdToken({ ...body, ipAddress });

  const res = NextResponse.json({
    status: "AUTHENTICATED",
    bridge: "firebase-admin",
    activeTenant: result.activeTenant,
    availableTenants: result.availableTenants,
  });
  setAuthCookies(res, { accessToken: result.accessToken, refreshToken: result.refreshToken });
  return res;
});
