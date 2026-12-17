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
  updateLegacyPurchase,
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

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json();
  const kind = String(body?.kind || "");

  switch (kind) {
    case "snapshots": {
      const entries = Array.isArray(body?.entries) ? body.entries : [];
      const res = await upsertLegacyOpeningSnapshots(caller, entries);
      await invalidateStockCache();
      return NextResponse.json({ ok: true, ...res });
    }
    case "purchases": {
      const entries = Array.isArray(body?.entries) ? body.entries : body?.entry ? [body.entry] : [];
      const res = await addLegacyPurchasesBatch(caller, entries);
      await invalidateStockCache();
      return NextResponse.json({ ok: true, ...res }, { status: 201 });
    }
    case "consumptions": {
      const entries = Array.isArray(body?.entries) ? body.entries : body?.entry ? [body.entry] : [];
      const res = await addLegacyConsumptionsBatch(caller, entries);
      await invalidateStockCache();
      return NextResponse.json({ ok: true, ...res }, { status: 201 });
    }
    case "issues": {
      const entries = Array.isArray(body?.entries) ? body.entries : body?.entry ? [body.entry] : [];
      const res = await addLegacyIssuesBatch(caller, entries);
      await invalidateStockCache();
      return NextResponse.json({ ok: true, ...res }, { status: 201 });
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

  switch (kind) {
    case "purchase":
      await updateLegacyPurchase(caller, id, data);
      break;
    case "consumption":
      await updateLegacyConsumption(caller, id, data);
      break;
    case "issue":
      await updateLegacyIssue(caller, id, data);
      break;
    case "department":
      await updateLegacyStockDepartment(caller, id, data);
      break;
    default:
      throw new ValidationError(`Unsupported stock PATCH kind: ${kind}`);
  }
  await invalidateStockCache();
  return NextResponse.json({ ok: true });
});

export const DELETE = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const kind = req.nextUrl.searchParams.get("kind") || "";
  const id = req.nextUrl.searchParams.get("id") || "";
  if (!id) throw new ValidationError("id is required");

  switch (kind) {
    case "snapshot":
      await deleteLegacyOpeningSnapshot(caller, id);
      break;
    case "purchase":
      await deleteLegacyPurchase(caller, id);
      break;
    case "consumption":
      await deleteLegacyConsumption(caller, id);
      break;
    case "issue":
      await deleteLegacyIssue(caller, id);
      break;
    case "department":
      await deleteLegacyStockDepartment(caller, id);
      break;
    default:
      throw new ValidationError(`Unsupported stock DELETE kind: ${kind}`);
  }
  await invalidateStockCache();
  return NextResponse.json({ ok: true });
});
