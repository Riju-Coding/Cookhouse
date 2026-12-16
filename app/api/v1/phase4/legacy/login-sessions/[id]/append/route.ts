import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import { appendLoginSessionArrays } from "@/src/modules/workforce/legacy-phase4.service";

export const POST = withLegacyIamHandler<{ id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    const item = await appendLoginSessionArrays(caller, params.id, {
      ...(Array.isArray(body?.selfies) ? { selfies: body.selfies } : {}),
      ...(Array.isArray(body?.completedBreaks) ? { completedBreaks: body.completedBreaks } : {}),
      ...(body?.status !== undefined ? { status: String(body.status) } : {}),
      ...(body?.currentBreak !== undefined ? { currentBreak: body.currentBreak } : {}),
    });
    return NextResponse.json({ id: item.id, item });
  }
);
