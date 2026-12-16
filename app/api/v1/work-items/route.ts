import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { CreateWorkItemSchema, createWorkItem, listWorkItems } from "@/src/core/work/work.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const limit = Number(req.nextUrl.searchParams.get("limit") ?? "50");
  const workItems = await listWorkItems(ctx!, limit);
  return NextResponse.json({ workItems });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateWorkItemSchema.parse(await req.json());
  const created = await createWorkItem(ctx!, input);
  return NextResponse.json({ workItem: created }, { status: 201 });
});
