import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import {
  createLoginSessionLog,
  listLoginSessionLogs,
} from "@/src/modules/workforce/legacy-phase4.service";

export const GET = withLegacyIamHandler<{ id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const sp = req.nextUrl.searchParams;
    const logType = sp.get("type") || "";
    if (!logType) throw new ValidationError("type query param is required");
    const limitParam = sp.get("limit");
    const limit = limitParam ? Number(limitParam) : 200;
    const items = await listLoginSessionLogs(caller, params.id, logType, limit);
    return NextResponse.json({ items });
  }
);

export const POST = withLegacyIamHandler<{ id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    const logType = String(body?.type || "");
    if (!logType) throw new ValidationError("type is required");
    const data = (body?.data && typeof body.data === "object" ? body.data : {}) as Record<string, unknown>;
    const item = await createLoginSessionLog(
      caller,
      params.id,
      logType,
      data,
      body?.logId ? String(body.logId) : undefined
    );
    return NextResponse.json({ id: item.id, item }, { status: 201 });
  }
);
