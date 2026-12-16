import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import {
  getLegacyRateMappings,
  saveLegacyRateMappings,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const mappings = await getLegacyRateMappings();
  return NextResponse.json({ mappings });
});

export const PUT = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const count = await saveLegacyRateMappings(caller, {
    singleKey: body?.singleKey,
    mapping: body?.mapping,
    mappings: body?.mappings,
  });
  return NextResponse.json({ ok: true, count });
});
