import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import { commitPhase3Batch, type Phase3BatchOp } from "@/src/modules/client-meal/legacy-phase3.service";

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const ops = Array.isArray(body?.ops) ? (body.ops as Phase3BatchOp[]) : [];
  if (!ops.length) throw new ValidationError("ops array is required");
  const result = await commitPhase3Batch(caller, ops);
  return NextResponse.json({ ok: true, ...result });
});
