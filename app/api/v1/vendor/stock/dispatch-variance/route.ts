import { NextResponse } from "next/server";
import { withLegacyIamHandler } from "@/src/core/iam/legacy-http";
import { UnauthorizedError, ValidationError } from "@/src/core/errors/problem";
import { computeDispatchStockVariance } from "@/src/modules/vendor-erp/dispatch-variance.service";

export const GET = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const sp = req.nextUrl.searchParams;
  const fromDate = sp.get("fromDate") || sp.get("date") || new Date().toISOString().slice(0, 10);
  const toDate = sp.get("toDate") || fromDate;
  const companyId = sp.get("companyId") || undefined;

  const report = await computeDispatchStockVariance(caller, {
    fromDate,
    toDate,
    companyId,
    commitConsumption: false,
  });
  return NextResponse.json(report);
});

export const POST = withLegacyIamHandler({ requireAuth: true }, async ({ req, caller }) => {
  if (!caller) throw new UnauthorizedError("Authentication required");
  const body = await req.json().catch(() => ({}));
  const fromDate = String(body?.fromDate || body?.date || "");
  if (!fromDate) throw new ValidationError("fromDate (YYYY-MM-DD) is required");

  const report = await computeDispatchStockVariance(caller, {
    fromDate,
    toDate: body?.toDate ? String(body.toDate) : fromDate,
    companyId: body?.companyId ? String(body.companyId) : undefined,
    inlineCompaniesDispatch: Array.isArray(body?.companiesDispatch)
      ? body.companiesDispatch
      : undefined,
    commitConsumption: Boolean(body?.commitConsumption),
  });
  return NextResponse.json(report);
});
