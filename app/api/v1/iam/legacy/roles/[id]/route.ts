import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { deleteLegacyRole, updateLegacyRole } from "@/src/core/iam/legacy-iam.service";

export const PATCH = withLegacyIamHandler<{ id: string }>({ requireAuth: true }, async ({ req, caller, params }) => {
  const body = (await req.json()) as Record<string, unknown>;
  const role = await updateLegacyRole(caller!, params.id, body);
  return NextResponse.json({ role });
});

export const DELETE = withLegacyIamHandler<{ id: string }>({ requireAuth: true }, async ({ caller, params }) => {
  await deleteLegacyRole(caller!, params.id);
  return NextResponse.json({ deleted: true, id: params.id });
});
