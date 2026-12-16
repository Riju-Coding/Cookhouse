import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import { appendSystemTaskTimeline } from "@/src/modules/ops/legacy-phase5.service";

export const POST = withLegacyIamHandler<{ id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    const item = await appendSystemTaskTimeline(caller, params.id, {
      event: (body?.event && typeof body.event === "object" ? body.event : {}) as Record<string, unknown>,
      ...(body?.status ? { status: String(body.status) } : {}),
    });
    return NextResponse.json({ id: item.id, item });
  }
);
