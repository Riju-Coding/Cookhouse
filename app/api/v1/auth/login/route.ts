import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler, setAuthCookies } from "@/src/core/http/handler";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { loginWithPassword } from "@/src/core/iam/auth.service";

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  totpCode: z.string().optional(),
  preferredTenantId: z.string().uuid().optional(),
});

export const POST = withApiHandler({ requireAuth: false, rateLimitPerMin: 30 }, async ({ req, ipAddress }) => {
  await ensureCoreDbReady();
  const body = LoginSchema.parse(await req.json());
  const result = await loginWithPassword({ ...body, ipAddress });

  if (result.status === "MFA_REQUIRED" || result.status === "PASSWORD_CHANGE_REQUIRED") {
    return NextResponse.json(result, { status: 202 });
  }

  const res = NextResponse.json({
    status: "AUTHENTICATED",
    activeTenant: result.activeTenant,
    availableTenants: result.availableTenants,
    accessToken: result.accessToken,
  });
  setAuthCookies(res, { accessToken: result.accessToken, refreshToken: result.refreshToken });
  return res;
});
