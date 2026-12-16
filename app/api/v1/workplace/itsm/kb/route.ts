import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/src/core/http/handler";
import { publishKbArticle, searchKbArticles } from "@/src/modules/workplace/itsm.service";

const CreateKbSchema = z.object({
  title: z.string().min(3),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  deskDomain: z.enum(["IT", "HR", "OPS", "FACILITIES", "FINANCE"]),
  audience: z.enum(["INTERNAL", "EXTERNAL_AND_INTERNAL"]).default("INTERNAL"),
  bodyMarkdown: z.string().min(10),
});

export const GET = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const q = req.nextUrl.searchParams.get("q") ?? "";
  const articles = await searchKbArticles(ctx!, q);
  return NextResponse.json({ articles });
});

export const POST = withApiHandler({ requireAuth: true }, async ({ req, ctx }) => {
  const input = CreateKbSchema.parse(await req.json());
  const article = await publishKbArticle(ctx!, input);
  return NextResponse.json({ article }, { status: 201 });
});
