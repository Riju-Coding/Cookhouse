import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { deleteLegacyAccessPath, saveLegacyAccessPath } from "@/src/core/iam/legacy-iam.service";

export const PATCH = withLegacyIamHandler<{ id: string }>({ requireAuth: true }, async ({ req, caller, params }) => {
  const body = (await req.json()) as Record<string, unknown>;
  const accessPath = await saveLegacyAccessPath(caller!, { ...body, id: params.id });
  return NextResponse.json({ accessPath });
});

export const DELETE = withLegacyIamHandler<{ id: string }>({ requireAuth: true }, async ({ caller, params }) => {
  await deleteLegacyAccessPath(caller!, params.id);
  return NextResponse.json({ deleted: true, id: params.id });
});
