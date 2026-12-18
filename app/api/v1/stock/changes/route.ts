import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import {
  approveStockChangeRequest,
  cancelStockChangeRequest,
  getStockReviewSummary,
  listStockChangeRequests,
  listStockChangesForIngredient,
  listStockChangesForReview,
  listStockEntryHistory,
  markStockChangesReviewed,
  rejectStockChangeRequest,
} from "@/src/modules/vendor-erp/stock-change-audit.service";
import { invalidateStockCache } from "@/src/modules/vendor-erp/stock-cache.service";

/**
 * Stock change log and change requests (ENG-0022).
 * GET ?view=summary | entry&kind=&id= | ingredient&ingredientId=&from=&to= | review&status= | requests&status=
 * POST { action: REVIEW, ids, note } | { action: APPROVE | REJECT | CANCEL, requestId, note }
 */
export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const p = req.nextUrl.searchParams;
  const view = p.get("view") || "summary";
  switch (view) {
    case "summary":
      return NextResponse.json(await getStockReviewSummary(caller));
    case "entry":
      return NextResponse.json({ changes: await listStockEntryHistory(caller, p.get("kind") || "", p.get("id") || "") });
    case "ingredient":
      return NextResponse.json({
        changes: await listStockChangesForIngredient(caller, p.get("ingredientId") || "", {
          from: p.get("from"),
          to: p.get("to"),
        }),
      });
    case "review":
      return NextResponse.json({
        changes: await listStockChangesForReview(caller, { status: p.get("status") || "PENDING" }),
      });
    case "requests":
      return NextResponse.json({ requests: await listStockChangeRequests(caller, { status: p.get("status") || "ALL" }) });
    default:
      throw new ValidationError(`Unknown view: ${view}`);
  }
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json().catch(() => ({}));
  const action = String(body?.action || "").toUpperCase();
  const note = typeof body?.note === "string" ? body.note : null;
  const requestId = String(body?.requestId || "");

  switch (action) {
    case "REVIEW":
      return NextResponse.json(await markStockChangesReviewed(caller, Array.isArray(body?.ids) ? body.ids : [], note));
    case "APPROVE": {
      if (!requestId) throw new ValidationError("requestId is required");
      const request = await approveStockChangeRequest(caller, requestId, note);
      await invalidateStockCache();
      return NextResponse.json({ request });
    }
    case "REJECT":
      if (!requestId) throw new ValidationError("requestId is required");
      return NextResponse.json({ request: await rejectStockChangeRequest(caller, requestId, note || "") });
    case "CANCEL":
      if (!requestId) throw new ValidationError("requestId is required");
      return NextResponse.json({ request: await cancelStockChangeRequest(caller, requestId) });
    default:
      throw new ValidationError(`Unknown action: ${action}`);
  }
});
