import { NextResponse } from "next/server";
import { withApiHandler } from "@/src/core/http/handler";
import { CreateContractSchema, createB2BContract, listB2BContracts } from "@/src/core/tenancy/organizations.service";

export const GET = withApiHandler({ requireAuth: true }, async ({ ctx }) => {
  const contracts = await listB2BContracts(ctx!);
  return NextResponse.json({ contracts });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateContractSchema.parse(await req.json());
  const contract = await createB2BContract(ctx!, input);
  return NextResponse.json({ contract }, { status: 201 });
});
