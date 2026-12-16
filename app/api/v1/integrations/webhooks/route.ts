import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import {
  deleteOutboundWebhook,
  dispatchOutboundWebhookEvent,
  DispatchWebhookSchema,
  listOutboundWebhooks,
  registerOutboundWebhook,
  RegisterWebhookSchema,
} from "@/src/modules/integrations/outbound-webhooks.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const orgKey = req.nextUrl.searchParams.get("orgKey") ?? undefined;
  const result = await listOutboundWebhooks(caller!, orgKey);
  return NextResponse.json(result);
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const body = (await req.json()) as Record<string, unknown>;
  if (body?.action === "dispatch") {
    const input = DispatchWebhookSchema.parse(body);
    const result = await dispatchOutboundWebhookEvent(caller!, input);
    return NextResponse.json(result);
  }
  const input = RegisterWebhookSchema.parse(body);
  const created = await registerOutboundWebhook(caller!, input);
  return NextResponse.json(created, { status: 201 });
});

export const DELETE = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  const id = req.nextUrl.searchParams.get("id") || "";
  const orgKey = req.nextUrl.searchParams.get("orgKey") ?? undefined;
  const result = await deleteOutboundWebhook(caller!, id, orgKey);
  return NextResponse.json(result);
});
