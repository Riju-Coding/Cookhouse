import { NextRequest, NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError } from "@/src/core/errors/problem";
import { subscribeLiveEvents, type LiveEventPayload } from "@/src/core/realtime/event-bus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isEventVisibleToCaller(
  ev: LiveEventPayload,
  caller: NonNullable<Parameters<Parameters<typeof withLegacyIamHandler>[1]>[0]["caller"]>
): boolean {
  if (
    caller.isSuperAdmin ||
    caller.isAdminManager ||
    caller.userType === "super_admin" ||
    caller.userType === "vendor_staff"
  ) {
    return true;
  }
  if (caller.userType === "company_user") {
    if (ev.topic === "stock" || ev.topic === "session") return ev.userId === caller.legacyUserId;
    if (ev.companyId && caller.companyIds.length > 0) {
      return caller.companyIds.includes(ev.companyId);
    }
    return true;
  }
  return ev.userId === caller.legacyUserId || ev.topic === "notification";
}

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");

  const topicsParam = req.nextUrl.searchParams.get("topics");
  const topicSet = topicsParam
    ? new Set(topicsParam.split(",").map((s) => s.trim()).filter(Boolean))
    : null;

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (eventName: string, data: unknown) => {
        try {
          controller.enqueue(
            encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          // stream closed
        }
      };

      send("connected", { userId: caller.legacyUserId, ts: new Date().toISOString() });

      const unsub = await subscribeLiveEvents((ev) => {
        if (topicSet && !topicSet.has(ev.topic)) return;
        if (!isEventVisibleToCaller(ev, caller)) return;
        send(ev.topic, ev);
      });
      cleanup = unsub;

      heartbeat = setInterval(() => {
        send("ping", { ts: new Date().toISOString() });
      }, 25_000);

      (req as NextRequest).signal?.addEventListener?.("abort", () => {
        if (heartbeat) clearInterval(heartbeat);
        if (cleanup) cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
    cancel() {
      if (heartbeat) clearInterval(heartbeat);
      if (cleanup) cleanup();
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});
