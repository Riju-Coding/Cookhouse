import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { NotFoundError, UnauthorizedError } from "@/src/core/errors/problem";
import {
  deletePhase3Doc,
  getPhase3Doc,
  setPhase3Doc,
  updatePhase3Doc,
} from "@/src/modules/client-meal/legacy-phase3.service";

export const GET = withLegacyIamHandler<{ collection: string; id: string }>(
  { requireAuth: true },
  async ({ caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const item = await getPhase3Doc(params.collection, params.id);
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
    const item = await setPhase3Doc(caller, params.collection, params.id, data, merge);
    return NextResponse.json({ id: item.id, item });
  }
);

export const PATCH = withLegacyIamHandler<{ collection: string; id: string }>(
  { requireAuth: true },
  async ({ req, caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    const body = await req.json();
    const data = (body?.data && typeof body.data === "object" ? body.data : body) as Record<string, unknown>;
    const item = await updatePhase3Doc(caller, params.collection, params.id, data);
    return NextResponse.json({ id: item.id, item });
  }
);

export const DELETE = withLegacyIamHandler<{ collection: string; id: string }>(
  { requireAuth: true },
  async ({ caller, params }) => {
    if (!caller) throw new UnauthorizedError("Authentication required");
    await deletePhase3Doc(caller, params.collection, params.id);
    return NextResponse.json({ ok: true });
  }
);
