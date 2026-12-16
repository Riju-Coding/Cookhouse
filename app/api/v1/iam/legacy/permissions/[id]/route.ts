import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { deleteLegacyPermission, updateLegacyPermission } from "@/src/core/iam/legacy-iam.service";

export const PATCH = withLegacyIamHandler<{ id: string }>({ requireAuth: true }, async ({ req, caller, params }) => {
  const body = (await req.json()) as Record<string, unknown>;
  const permission = await updateLegacyPermission(caller!, params.id, body);
  return NextResponse.json({ permission });
});

export const DELETE = withLegacyIamHandler<{ id: string }>({ requireAuth: true }, async ({ caller, params }) => {
  await deleteLegacyPermission(caller!, params.id);
  return NextResponse.json({ deleted: true, id: params.id });
});
