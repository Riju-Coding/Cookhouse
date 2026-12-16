import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  CreateFlowSchema,
  ExecuteFlowSchema,
  activateAutomationFlow,
  createAutomationFlow,
  executeAutomationFlow,
  listAutomationFlows,
} from "@/src/modules/automation/flow-studio.service";

const FlowPostSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("CREATE"), payload: CreateFlowSchema }),
  z.object({ action: z.literal("ACTIVATE"), payload: z.object({ flowId: z.string().uuid() }) }),
  z.object({ action: z.literal("EXECUTE"), payload: ExecuteFlowSchema }),
]);

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  return NextResponse.json(await listAutomationFlows(ctx!));
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const parsed = FlowPostSchema.parse(await req.json());
  if (parsed.action === "CREATE") {
    return NextResponse.json({ flow: await createAutomationFlow(ctx!, parsed.payload) }, { status: 201 });
  }
  if (parsed.action === "ACTIVATE") {
    return NextResponse.json({ flow: await activateAutomationFlow(ctx!, parsed.payload.flowId) });
  }
  return NextResponse.json({ execution: await executeAutomationFlow(ctx!, parsed.payload) }, { status: 201 });
});
