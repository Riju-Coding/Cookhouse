import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler, extractBearerOrCookieToken, setAuthCookies } from "@/src/core/http/handler";
import { switchActiveOrganization } from "@/src/core/iam/auth.service";

const SwitchSchema = z.object({
  tenantId: z.string().uuid(),
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ipAddress }) => {
  const { tenantId } = SwitchSchema.parse(await req.json());
  const { token } = extractBearerOrCookieToken(req);
  const switched = await switchActiveOrganization(token!, tenantId, ipAddress);

  const res = NextResponse.json(switched);
  setAuthCookies(res, { accessToken: switched.accessToken });
  return res;
});
