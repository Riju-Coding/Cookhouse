import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { getPerson360, listPeople } from "@/src/core/iam/people-360.service";

export const dynamic = "force-dynamic";

/** GET ?q=&orgId= → the directory for this environment; GET ?id= → one person's 360. */
export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const q = req.nextUrl.searchParams;
  const id = q.get("id");
  if (id) return NextResponse.json(await getPerson360(ctx!, id));
  return NextResponse.json(await listPeople(ctx!, { q: q.get("q") ?? "", orgId: q.get("orgId") || undefined }));
});
