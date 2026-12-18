import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { resetPasswordWithToken } from "@/src/core/iam/password-reset.service";
import { PASSWORD_MAX_LENGTH } from "@/src/core/security/password-policy";

const ResetPasswordSchema = z.object({
  token: z.string().min(1).max(256),
  newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

/** Sets a new password from an emailed reset link. Does not sign in: the person signs in next. */
export const POST = withApiHandler({ requireAuth: false, rateLimitPerMin: 10 }, async ({ req, ipAddress }) => {
  await ensureCoreDbReady();
  const body = ResetPasswordSchema.parse(await req.json());
  const result = await resetPasswordWithToken({ ...body, ipAddress });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
});
