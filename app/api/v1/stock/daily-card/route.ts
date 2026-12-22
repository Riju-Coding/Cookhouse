import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import {
  generateStockCardForCaller,
  getStockCardSchedule,
  listStockCardRecipients,
  parseStockCardRequest,
  saveStockCardSchedule,
  sendStockCard,
} from "@/src/modules/vendor-erp/stock-daily-card.service";

export const runtime = "nodejs";

/**
 * Daily stock card (ENG-0023).
 * GET ?view=file&fromDate=&toDate=&mode=qty|amount|both&columns=category,rate,… → Excel download
 * GET ?view=recipients | schedule
 * POST { action: SEND, fromDate, toDate, mode, columns, recipients, note } | { action: SCHEDULE, enabled, recipients, mode, columns }
 */
export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const p = req.nextUrl.searchParams;
  const view = p.get("view") || "file";
  switch (view) {
    case "file": {
      const request = parseStockCardRequest({
        fromDate: p.get("fromDate"),
        toDate: p.get("toDate"),
        mode: p.get("mode"),
        columns: p.get("columns") ?? undefined,
      });
      const card = await generateStockCardForCaller(caller, request);
      return new NextResponse(new Uint8Array(card.buffer), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="${card.fileName}"`,
          "Cache-Control": "no-store",
        },
      });
    }
    case "recipients":
      return NextResponse.json({ recipients: await listStockCardRecipients(caller) });
    case "schedule":
      return NextResponse.json({ schedule: await getStockCardSchedule(caller) });
    default:
      throw new ValidationError(`Unknown view: ${view}`);
  }
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json().catch(() => ({}));
  const action = String(body?.action || "").toUpperCase();
  switch (action) {
    case "SEND": {
      const request = parseStockCardRequest(body || {});
      return NextResponse.json(await sendStockCard(caller, request, body?.recipients, body?.note));
    }
    case "SCHEDULE":
      return NextResponse.json({ schedule: await saveStockCardSchedule(caller, body || {}) });
    default:
      throw new ValidationError(`Unknown action: ${action || "(none)"}`);
  }
});
