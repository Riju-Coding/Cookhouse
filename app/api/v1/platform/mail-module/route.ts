import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  PageMailSchema,
  PagePreviewSchema,
  PageScheduleSchema,
  buildPageReport,
  getPageMail,
  previewPageMail,
  schedulePageMail,
  sendPageMail,
} from "@/src/core/notify/mail-module.service";

export const runtime = "nodejs";
// Building a report (the stock card reads the whole stock ledger) and sending it.
export const maxDuration = 60;

const BuildSchema = z.object({ page: z.string().min(1).max(60), reportKey: z.string().min(1).max(60), params: z.unknown().optional() });

const ActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("PREVIEW"), mail: PagePreviewSchema }),
  z.object({ action: z.literal("BUILD"), report: BuildSchema }),
  z.object({ action: z.literal("SEND"), mail: PageMailSchema }),
  z.object({ action: z.literal("SCHEDULE"), mail: PageScheduleSchema }),
]);

/**
 * Page email button (ENG-0025).
 * GET ?page=stock-management            → is the button on for this page and this person?
 * GET ?page=...&full=1                  → reports, templates, default To / CC / BCC, people
 * GET ?page=...&report=...&params=JSON  → the report file, exactly as it would be attached
 */
export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const q = req.nextUrl.searchParams;
  const page = z.string().min(1).max(60).parse(q.get("page"));
  const report = q.get("report");
  if (report) {
    let params: unknown;
    try {
      params = JSON.parse(q.get("params") || "{}");
    } catch {
      params = {};
    }
    const built = await buildPageReport(ctx!, { page, reportKey: report, params });
    const file = built.attachments[0];
    return new NextResponse(new Uint8Array(file.content), {
      status: 200,
      headers: {
        "Content-Type": file.contentType ?? "application/octet-stream",
        "Content-Disposition": `attachment; filename="${file.filename.replace(/"/g, "")}"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return NextResponse.json(await getPageMail(ctx!, page, { full: q.get("full") === "1" }), { headers: { "Cache-Control": "no-store" } });
});

export const POST = withApiHandler({ requireAuth: true, rateLimitPerMin: 30 }, async ({ req, ctx }) => {
  const body = ActionSchema.parse(await req.json());
  switch (body.action) {
    case "PREVIEW":
      return NextResponse.json(await previewPageMail(ctx!, body.mail));
    case "BUILD": {
      const built = await buildPageReport(ctx!, body.report);
      return NextResponse.json({
        attachments: built.attachments.map((a) => ({ filename: a.filename, size: a.content.length })),
        summary: built.summary,
        fromDate: built.fromDate,
        toDate: built.toDate,
      });
    }
    case "SEND":
      return NextResponse.json(await sendPageMail(ctx!, body.mail));
    case "SCHEDULE":
      return NextResponse.json(await schedulePageMail(ctx!, body.mail));
  }
});
