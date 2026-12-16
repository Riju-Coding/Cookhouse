import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { anonymizeUserPii, exportUserDataPackage, GdprEraseSchema } from "@/src/modules/privacy/gdpr.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const subject = req.nextUrl.searchParams.get("subject") || caller!.legacyUserId || caller!.email || "";
  const pkg = await exportUserDataPackage(caller!, subject);
  return NextResponse.json(pkg);
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const input = GdprEraseSchema.parse(await req.json());
  const result = await anonymizeUserPii(caller!, input);
  return NextResponse.json(result);
});
