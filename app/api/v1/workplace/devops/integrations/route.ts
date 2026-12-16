import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import {
  RegisterDevopsIntegrationSchema,
  listMaskedDevopsIntegrations,
  registerDevopsIntegration,
} from "@/src/modules/workplace/devops.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const integrations = await listMaskedDevopsIntegrations(ctx!);
  return NextResponse.json({ integrations });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = RegisterDevopsIntegrationSchema.parse(await req.json());
  const saved = await registerDevopsIntegration(ctx!, input);
  return NextResponse.json({ integration: saved }, { status: 201 });
});
