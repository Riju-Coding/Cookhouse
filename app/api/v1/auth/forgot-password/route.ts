import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { ensureCoreDbReady } from "@/src/core/db/bootstrap";
import { requestPasswordReset } from "@/src/core/iam/password-reset.service";

const ForgotPasswordSchema = z.object({ email: z.string().trim().email().max(254) });

/**
 * Emails a password reset link. The answer is the same whether or not the address has an
 * account, so it cannot be used to find out who has one.
 */
export const POST = withApiHandler({ requireAuth: false, rateLimitPerMin: 5 }, async ({ req, ipAddress }) => {
  await ensureCoreDbReady();
  const { email } = ForgotPasswordSchema.parse(await req.json());
  await requestPasswordReset({ email, ipAddress, requestOrigin: req.nextUrl.origin });
  return NextResponse.json(
    { status: "RESET_EMAIL_SENT_IF_ACCOUNT_EXISTS" },
    { status: 202, headers: { "Cache-Control": "no-store" } }
  );
});
