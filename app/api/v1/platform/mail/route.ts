import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  SaveMailServerSchema,
  deleteMailServer,
  getMailSetup,
  saveMailServer,
  setDefaultMailServer,
  testMailServer,
} from "@/src/core/notify/mail-admin.service";

const ActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SAVE"), server: SaveMailServerSchema }),
  z.object({ action: z.literal("SET_DEFAULT"), id: z.string().uuid() }),
  z.object({ action: z.literal("DELETE"), id: z.string().uuid() }),
  z.object({ action: z.literal("TEST"), id: z.string().uuid(), to: z.string().trim().min(3).max(254) }),
]);

/** Mail servers (passwords never included), where mail goes now, and the delivery log. */
export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const sp = req.nextUrl.searchParams;
  const data = await getMailSetup(ctx!, {
    logLimit: Number(sp.get("limit") ?? 50) || 50,
    purpose: sp.get("purpose") || undefined,
  });
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
});

export const POST = withApiHandler({ requireAuth: true, rateLimitPerMin: 30 }, async ({ req, ctx }) => {
  const body = ActionSchema.parse(await req.json());
  switch (body.action) {
    case "SAVE":
      return NextResponse.json({ server: await saveMailServer(ctx!, body.server) });
    case "SET_DEFAULT":
      await setDefaultMailServer(ctx!, body.id);
      return NextResponse.json({ ok: true });
    case "DELETE":
      await deleteMailServer(ctx!, body.id);
      return NextResponse.json({ ok: true });
    case "TEST":
      return NextResponse.json(await testMailServer(ctx!, { id: body.id, to: body.to }));
  }
});
