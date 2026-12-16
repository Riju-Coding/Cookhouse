import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { NotFoundError, UnauthorizedError } from "@/src/core/errors/problem";
import {
  deletePhase5Doc,
  getPhase5Doc,
  setPhase5Doc,
  updatePhase5Doc,
} from "@/src/modules/ops/legacy-phase5.service";

export const GET = withLegacyIamHandler<{ collection: string; id: string }>(
  { requireAuth: true },
  async ({ caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const item = await getPhase5Doc(caller, params.collection, params.id);
    if (!item) throw new NotFoundError(`${params.collection}/${params.id} not found`);
    return NextResponse.json({ item });
  }
);

export const PUT = withLegacyIamHandler<{ collection: string; id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    const data = (body?.data && typeof body.data === "object" ? body.data : body) as Record<string, unknown>;
    const merge = Boolean(body?.merge);
    const item = await setPhase5Doc(caller, params.collection, params.id, data, merge);
    return NextResponse.json({ id: item.id, item });
  }
);

export const PATCH = withLegacyIamHandler<{ collection: string; id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    const data = (body?.data && typeof body.data === "object" ? body.data : body) as Record<string, unknown>;
    const item = await updatePhase5Doc(caller, params.collection, params.id, data);
    return NextResponse.json({ id: item.id, item });
  }
);

export const DELETE = withLegacyIamHandler<{ collection: string; id: string }>(
  { requireAuth: true },
  async ({ caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    await deletePhase5Doc(caller, params.collection, params.id);
    return NextResponse.json({ ok: true });
  }
);
