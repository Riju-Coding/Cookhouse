import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import {
  addLegacyConsumptionsBatch,
  addLegacyIssuesBatch,
  addLegacyPurchasesBatch,
  createLegacyStockDepartment,
  deleteLegacyConsumption,
  deleteLegacyIssue,
  deleteLegacyOpeningSnapshot,
  deleteLegacyPurchase,
  deleteLegacyStockDepartment,
  getLegacyStockWorkspaceDataset,
  updateLegacyConsumption,
  updateLegacyIssue,
  updateLegacyOpeningSnapshot,
  updateLegacyPurchase,
  type StockWriteOptions,
  updateLegacyStockDepartment,
  upsertLegacyOpeningSnapshots,
} from "@/src/modules/vendor-erp/legacy-erp-stock.service";
import { invalidateStockCache } from "@/src/modules/vendor-erp/stock-cache.service";
import { assertStockViewer } from "@/src/modules/vendor-erp/stock-access";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  assertStockViewer(caller);
  const dataset = await getLegacyStockWorkspaceDataset();
  return NextResponse.json({ dataset });
});

/** Reason and source sent with a write: the reason is needed to change entries dated before today. */
function writeOptions(body: any): StockWriteOptions {
  return {
    reason: typeof body?.reason === "string" ? body.reason : null,
    source: body?.source === "import" ? "import" : "screen",
  };
}

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const kind = String(body?.kind || "");
  const options = writeOptions(body);

  switch (kind) {
    case "snapshots": {
      const entries = Array.isArray(body?.entries) ? body.entries : [];
      const res = await upsertLegacyOpeningSnapshots(caller, entries, options);
      await invalidateStockCache();
      return NextResponse.json({ ok: true, ...res }, { status: res.applied ? 200 : 202 });
    }
    case "purchases": {
      const entries = Array.isArray(body?.entries) ? body.entries : body?.entry ? [body.entry] : [];
      const res = await addLegacyPurchasesBatch(caller, entries, options);
      await invalidateStockCache();
      return NextResponse.json({ ok: true, ...res }, { status: res.applied ? 201 : 202 });
    }
    case "consumptions": {
      const entries = Array.isArray(body?.entries) ? body.entries : body?.entry ? [body.entry] : [];
      const res = await addLegacyConsumptionsBatch(caller, entries, options);
      await invalidateStockCache();
      return NextResponse.json({ ok: true, ...res }, { status: res.applied ? 201 : 202 });
    }
    case "issues": {
      const entries = Array.isArray(body?.entries) ? body.entries : body?.entry ? [body.entry] : [];
      const res = await addLegacyIssuesBatch(caller, entries, options);
      await invalidateStockCache();
      return NextResponse.json({ ok: true, ...res }, { status: res.applied ? 201 : 202 });
    }
    case "department": {
      const item = await createLegacyStockDepartment(caller, body?.entry || {});
      await invalidateStockCache();
      return NextResponse.json({ ok: true, id: item.id, item }, { status: 201 });
    }
    default:
      throw new ValidationError(`Unsupported stock POST kind: ${kind}`);
  }
});

export const PATCH = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const kind = String(body?.kind || "");
  const id = String(body?.id || "");
  const data = (body?.data && typeof body.data === "object" ? body.data : {}) as Record<string, any>;
  if (!id) throw new ValidationError("id is required");
  const options = writeOptions(body);

  let result: Record<string, unknown> = { applied: true };
  switch (kind) {
    case "opening":
      result = { ...(await updateLegacyOpeningSnapshot(caller, id, data, options)) };
      break;
    case "purchase":
      result = { ...(await updateLegacyPurchase(caller, id, data, options)) };
      break;
    case "consumption":
      result = { ...(await updateLegacyConsumption(caller, id, data, options)) };
      break;
    case "issue":
      result = { ...(await updateLegacyIssue(caller, id, data, options)) };
      break;
    case "department":
      await updateLegacyStockDepartment(caller, id, data);
      break;
    default:
      throw new ValidationError(`Unsupported stock PATCH kind: ${kind}`);
  }
  await invalidateStockCache();
  return NextResponse.json({ ok: true, ...result }, { status: result.applied === false ? 202 : 200 });
});

export const DELETE = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const kind = req.nextUrl.searchParams.get("kind") || "";
  const id = req.nextUrl.searchParams.get("id") || "";
  if (!id) throw new ValidationError("id is required");
  // The reason travels in a JSON body (kept out of URLs and access logs).
  const body = await req.json().catch(() => ({}));
  const options = writeOptions(body);

  let result: Record<string, unknown> = { applied: true };
  switch (kind) {
    case "snapshot":
    case "opening":
      result = { ...(await deleteLegacyOpeningSnapshot(caller, id, options)) };
      break;
    case "purchase":
      result = { ...(await deleteLegacyPurchase(caller, id, options)) };
      break;
    case "consumption":
      result = { ...(await deleteLegacyConsumption(caller, id, options)) };
      break;
    case "issue":
      result = { ...(await deleteLegacyIssue(caller, id, options)) };
      break;
    case "department":
      await deleteLegacyStockDepartment(caller, id);
      break;
    default:
      throw new ValidationError(`Unsupported stock DELETE kind: ${kind}`);
  }
  await invalidateStockCache();
  return NextResponse.json({ ok: true, ...result }, { status: result.applied === false ? 202 : 200 });
});
