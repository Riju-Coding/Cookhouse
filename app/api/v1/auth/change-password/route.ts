import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler, setAuthCookies } from "@/src/core/http/handler";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { changePasswordWithCurrent } from "@/src/core/iam/auth.service";
import { PASSWORD_MAX_LENGTH } from "@/src/core/security/password-policy";

const ChangePasswordSchema = z.object({
  email: z.string().email(),
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  totpCode: z.string().optional(),
  preferredTenantId: z.string().uuid().optional(),
});

/**
 * Replaces a password after re-verifying the current one (+ MFA). Used for the forced
 * first-login change and for normal self-service changes. Opens a fresh session.
 */
export const POST = withApiHandler({ requireAuth: false, rateLimitPerMin: 10 }, async ({ req, ipAddress }) => {
  await ensureCoreDbReady();
  const body = ChangePasswordSchema.parse(await req.json());
  const result = await changePasswordWithCurrent({ ...body, ipAddress });

  if (result.status === "MFA_REQUIRED") {
    return NextResponse.json(result, { status: 202 });
  }

  const res = NextResponse.json({
    status: "PASSWORD_CHANGED",
    activeTenant: result.activeTenant,
    availableTenants: result.availableTenants,
  });
  setAuthCookies(res, { accessToken: result.accessToken, refreshToken: result.refreshToken });
  return res;
});
