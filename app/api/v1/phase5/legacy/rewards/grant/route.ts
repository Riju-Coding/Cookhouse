import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import { grantKamRewardAtomic } from "@/src/modules/ops/legacy-phase5.service";

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const result = await grantKamRewardAtomic(caller, body);
  return NextResponse.json(result, { status: 201 });
});
