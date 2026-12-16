import { NextRequest, NextResponse } from "next/server";
import {
  systemCreatePhase5Doc,
  systemGetPhase5Doc,
  systemListPhase5Docs,
  systemUpdatePhase5Doc,
} from "@/src/modules/ops/legacy-phase5.service";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const ticketId = req.nextUrl.searchParams.get("ticketId")?.trim();
    if (!ticketId) {
      return NextResponse.json({ error: "ticketId is required" }, { status: 400 });
    }
    const ticket = await systemGetPhase5Doc("tickets", ticketId);
    if (!ticket) {
      return NextResponse.json({ ticket: null, comments: [] });
    }
    const allComments = await systemListPhase5Docs("ticket_comments");
    const comments = allComments.filter((c) => c.ticketId === ticketId);
    return NextResponse.json({ ticket, comments });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to fetch ticket" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const action = String(body?.action || "create_ticket");

    if (action === "add_comment") {
      const ticketId = String(body?.ticketId || "").trim();
      const text = String(body?.text || "").trim();
      if (!ticketId || !text) {
        return NextResponse.json({ error: "ticketId and text are required" }, { status: 400 });
      }
      const existingTicket = await systemGetPhase5Doc("tickets", ticketId);
      if (!existingTicket) {
        return NextResponse.json({ error: "Ticket not found" }, { status: 404 });
      }
      const comment = await systemCreatePhase5Doc("ticket_comments", {
        ticketId,
        userId: String(body?.userId || "guest"),
        userName: String(body?.userName || "Guest"),
        userRole: body?.userRole ? String(body.userRole) : null,
        text,
        photos: Array.isArray(body?.photos) ? body.photos : [],
        timestamp: new Date().toISOString(),
      });
      await systemUpdatePhase5Doc("tickets", ticketId, { updatedAt: new Date().toISOString() });
      return NextResponse.json({ id: comment.id, item: comment }, { status: 201 });
    }

    const data = body?.data && typeof body.data === "object" ? body.data : body;
    if (!data?.companyId || !data?.title) {
      return NextResponse.json({ error: "companyId and title are required" }, { status: 400 });
    }
    const nowIso = new Date().toISOString();
    const item = await systemCreatePhase5Doc("tickets", {
      ...data,
      status: "Open",
      createdAt: data.createdAt || nowIso,
      updatedAt: nowIso,
    });
    return NextResponse.json({ id: item.id, item }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to save report" }, { status: 500 });
  }
}
