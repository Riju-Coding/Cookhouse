import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  PreviewSchema,
  SaveAutomationSchema,
  SaveListSchema,
  SaveTemplateSchema,
  SendSchema,
  archiveTemplate,
  decideAutomation,
  deleteAutomation,
  deleteList,
  getBatchDeliveries,
  getMailCenter,
  pauseAutomation,
  previewMail,
  runAutomationNow,
  saveAutomation,
  saveList,
  saveTemplate,
  sendFromCompose,
} from "@/src/core/notify/mail-center.service";
import {
  PageSettingsSchema,
  ReportSettingsSchema,
  getPageSettings,
  savePageSettings,
  saveReportSettings,
} from "@/src/core/notify/mail-module.service";

export const runtime = "nodejs";
// A send personalises each email (up to 100), a few at a time.
export const maxDuration = 60;

const ActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SEND"), mail: SendSchema }),
  z.object({ action: z.literal("PREVIEW"), mail: PreviewSchema }),
  z.object({ action: z.literal("SAVE_TEMPLATE"), template: SaveTemplateSchema }),
  z.object({ action: z.literal("ARCHIVE_TEMPLATE"), id: z.string().uuid() }),
  z.object({ action: z.literal("SAVE_LIST"), list: SaveListSchema }),
  z.object({ action: z.literal("DELETE_LIST"), id: z.string().uuid() }),
  z.object({ action: z.literal("SAVE_AUTOMATION"), automation: SaveAutomationSchema }),
  z.object({
    action: z.literal("DECIDE_AUTOMATION"),
    id: z.string().uuid(),
    decision: z.enum(["APPROVE", "REJECT"]),
    note: z.string().trim().max(500).optional(),
  }),
  z.object({ action: z.literal("PAUSE_AUTOMATION"), id: z.string().uuid() }),
  z.object({ action: z.literal("DELETE_AUTOMATION"), id: z.string().uuid() }),
  z.object({ action: z.literal("RUN_AUTOMATION_NOW"), id: z.string().uuid() }),
  z.object({ action: z.literal("SAVE_PAGE_SETTINGS"), settings: PageSettingsSchema }),
  z.object({ action: z.literal("SAVE_REPORT_SETTINGS"), settings: ReportSettingsSchema }),
]);

/** Mail Center data (people you may email, templates, lists, automations, recent sends), one send's emails, or ?view=pages. */
export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  if (req.nextUrl.searchParams.get("view") === "pages") {
    return NextResponse.json({ pages: await getPageSettings(ctx!) }, { headers: { "Cache-Control": "no-store" } });
  }
  const batch = req.nextUrl.searchParams.get("batch");
  if (batch) {
    const id = z.string().uuid().parse(batch);
    return NextResponse.json({ deliveries: await getBatchDeliveries(ctx!, id) }, { headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json(await getMailCenter(ctx!), { headers: { "Cache-Control": "no-store" } });
});

export const POST = withApiHandler({ requireAuth: true, rateLimitPerMin: 60 }, async ({ req, ctx }) => {
  const body = ActionSchema.parse(await req.json());
  switch (body.action) {
    case "SEND":
      return NextResponse.json(await sendFromCompose(ctx!, body.mail));
    case "PREVIEW":
      return NextResponse.json(await previewMail(ctx!, body.mail));
    case "SAVE_TEMPLATE":
      return NextResponse.json({ template: await saveTemplate(ctx!, body.template) });
    case "ARCHIVE_TEMPLATE":
      await archiveTemplate(ctx!, body.id);
      return NextResponse.json({ ok: true });
    case "SAVE_LIST":
      return NextResponse.json(await saveList(ctx!, body.list));
    case "DELETE_LIST":
      await deleteList(ctx!, body.id);
      return NextResponse.json({ ok: true });
    case "SAVE_AUTOMATION":
      return NextResponse.json(await saveAutomation(ctx!, body.automation));
    case "DECIDE_AUTOMATION":
      return NextResponse.json(await decideAutomation(ctx!, { id: body.id, decision: body.decision, note: body.note }));
    case "PAUSE_AUTOMATION":
      await pauseAutomation(ctx!, body.id);
      return NextResponse.json({ ok: true });
    case "DELETE_AUTOMATION":
      await deleteAutomation(ctx!, body.id);
      return NextResponse.json({ ok: true });
    case "RUN_AUTOMATION_NOW":
      return NextResponse.json(await runAutomationNow(ctx!, body.id));
    case "SAVE_PAGE_SETTINGS":
      await savePageSettings(ctx!, body.settings);
      return NextResponse.json({ ok: true });
    case "SAVE_REPORT_SETTINGS":
      await saveReportSettings(ctx!, body.settings);
      return NextResponse.json({ ok: true });
  }
});
