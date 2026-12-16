import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { CreateDocumentUploadSchema, createPresignedUpload } from "@/src/core/docs/vault.service";

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateDocumentUploadSchema.parse(await req.json());
  const upload = await createPresignedUpload(ctx!, input);
  return NextResponse.json(upload, { status: 201 });
});
