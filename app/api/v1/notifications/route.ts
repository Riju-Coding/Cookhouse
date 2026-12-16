import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { listMyNotifications } from "@/src/core/notify/notification.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const limit = Number(req.nextUrl.searchParams.get("limit") ?? "30");
  const notifications = await listMyNotifications(ctx!, limit);
  return NextResponse.json({ notifications });
});
