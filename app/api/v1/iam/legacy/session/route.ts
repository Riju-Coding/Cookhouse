import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { getLegacySessionProfile } from "@/src/core/iam/legacy-iam.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ caller }) => {
  const session = await getLegacySessionProfile(caller!);
  return NextResponse.json(session);
});
