import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import {
  CreateMenuCatalogItemSchema,
  SubmitCompanyMenuSchema,
  createMenuCatalogItem,
  submitCompanyMenuForApproval,
} from "@/src/modules/client-meal/menu-governance.service";

const VendorMenuPostSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("CREATE_CATALOG_ITEM"), payload: CreateMenuCatalogItemSchema }),
  z.object({ action: z.literal("SUBMIT_COMPANY_MENU"), payload: SubmitCompanyMenuSchema }),
]);

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const parsed = VendorMenuPostSchema.parse(await req.json());
  if (parsed.action === "CREATE_CATALOG_ITEM") {
    const item = await createMenuCatalogItem(ctx!, parsed.payload);
    return NextResponse.json({ item }, { status: 201 });
  }
  const menu = await submitCompanyMenuForApproval(ctx!, parsed.payload);
  return NextResponse.json({ menu }, { status: 201 });
});
