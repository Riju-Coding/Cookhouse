import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { assertSeparationOfDuties, authorize } from "@/src/core/iam/policy";
import { ConflictError, ForbiddenError, NotFoundError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";

export const CreateSupplierSchema = z.object({
  legalName: z.string().min(2).max(160),
  gstin: z.string().length(15).optional(),
  fssaiLicenseNo: z.string().min(6).max(20).optional(),
  paymentTermsDays: z.number().int().nonnegative().default(30),
  leadTimeDays: z.number().int().nonnegative().default(1),
  contactEmail: z.string().email().optional(),
  contactPhone: z.string().optional(),
});

export async function createSupplier(ctx: TenantContext, rawInput: z.input<typeof CreateSupplierSchema>) {
  authorize(ctx, "erp.procurement:manage", { tenantId: ctx.tenantId });
  const input = CreateSupplierSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO erp_supply.suppliers (
         id, tenant_id, legal_name, gstin, fssai_license_no, payment_terms_days, lead_time_days, contact_email, contact_phone
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        ctx.tenantId,
        input.legalName,
        input.gstin ?? null,
        input.fssaiLicenseNo ?? null,
        input.paymentTermsDays,
        input.leadTimeDays,
        input.contactEmail ?? null,
        input.contactPhone ?? null,
      ]
    );
    return { id, ...input };
  });
}

export const CreatePurchaseOrderSchema = z.object({
  supplierId: z.string().uuid(),
  deliveryLocId: z.string().uuid(),
  expectedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  lines: z
    .array(
      z.object({
        ingredientId: z.string().uuid(),
        orderedQtyBase: z.number().positive(),
        unitPriceBase: z.number().nonnegative(),
        gstRatePct: z.number().min(0).max(28).default(0),
      })
    )
    .min(1),
});

export async function createPurchaseOrder(ctx: TenantContext, rawInput: z.input<typeof CreatePurchaseOrderSchema>) {
  authorize(ctx, "erp.procurement:manage", { tenantId: ctx.tenantId, locationId: rawInput.deliveryLocId });
  const input = CreatePurchaseOrderSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const poId = uuidv7();
    const poNumber = `PO-${Date.now().toString().slice(-6)}-${poId.slice(0, 4).toUpperCase()}`;

    let subtotal = 0;
    let gst = 0;
    for (const l of input.lines) {
      const lineSub = l.orderedQtyBase * l.unitPriceBase;
      subtotal += lineSub;
      gst += lineSub * (l.gstRatePct / 100);
    }

    await tx.query(
      `INSERT INTO erp_supply.purchase_orders (
         id, tenant_id, supplier_id, delivery_loc_id, po_number, status,
         subtotal_amount, gst_amount, total_amount, created_by, expected_date
       ) VALUES ($1, $2, $3, $4, $5, 'PENDING_APPROVAL', $6, $7, $8, $9, $10::date)`,
      [
        poId,
        ctx.tenantId,
        input.supplierId,
        input.deliveryLocId,
        poNumber,
        subtotal.toFixed(2),
        gst.toFixed(2),
        (subtotal + gst).toFixed(2),
        ctx.userId,
        input.expectedDate ?? null,
      ]
    );

    const lineIds: string[] = [];
    for (const l of input.lines) {
      const lineId = uuidv7();
      await tx.query(
        `INSERT INTO erp_supply.purchase_order_lines (
           id, tenant_id, po_id, ingredient_id, ordered_qty_base, unit_price_base, gst_rate_pct
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [lineId, ctx.tenantId, poId, l.ingredientId, l.orderedQtyBase, l.unitPriceBase, l.gstRatePct]
      );
      lineIds.push(lineId);
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "erp.po_created",
      resourceType: "purchase_order",
      resourceId: poId,
      diff: { poNumber, totalAmount: Number((subtotal + gst).toFixed(2)) },
    });

    return { poId, poNumber, lineIds, totalAmount: Number((subtotal + gst).toFixed(2)) };
  });
}

export async function approvePurchaseOrder(ctx: TenantContext, poId: string) {
  authorize(ctx, "erp.procurement:approve", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{ id: string; created_by: string; status: string }>(
      "SELECT id, created_by, status FROM erp_supply.purchase_orders WHERE id = $1 FOR UPDATE",
      [poId]
    );
    const po = res.rows[0];
    if (!po) throw new NotFoundError("Purchase order not found.");
    assertSeparationOfDuties(ctx, po.created_by);
    if (po.status !== "PENDING_APPROVAL") throw new ConflictError("PO is not awaiting approval.");

    await tx.query(
      "UPDATE erp_supply.purchase_orders SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1",
      [poId, ctx.userId]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "erp.po_approved",
      resourceType: "purchase_order",
      resourceId: poId,
    });

    return { poId, status: "APPROVED" as const };
  });
}

export const ReceiveGrnSchema = z.object({
  poId: z.string().uuid(),
  arrivalTempC: z.number().optional(),
  vehicleNumber: z.string().optional(),
  lines: z
    .array(
      z.object({
        poLineId: z.string().uuid(),
        acceptedQtyBase: z.number().nonnegative(),
        rejectedQtyBase: z.number().nonnegative().default(0),
        batchNumber: z.string().min(1),
        expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        mfgDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
    )
    .min(1),
});

/**
 * Atomic Goods Receipt Note (`GRN`): validates PO approval, creates FEFO inventory batches,
 * and appends immutable `GRN_IN` double-entry ledger moves inside one ACID transaction.
 */
export async function recordGoodsReceipt(ctx: TenantContext, rawInput: z.input<typeof ReceiveGrnSchema>) {
  authorize(ctx, "erp.stock:ledger_write", { tenantId: ctx.tenantId });
  const input = ReceiveGrnSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const poRes = await tx.query<{ id: string; delivery_loc_id: string; status: string }>(
      "SELECT id, delivery_loc_id, status FROM erp_supply.purchase_orders WHERE id = $1 FOR UPDATE",
      [input.poId]
    );
    const po = poRes.rows[0];
    if (!po) throw new NotFoundError("Purchase Order not found.");
    if (po.status !== "APPROVED" && po.status !== "PARTIAL_RECEIVED") {
      throw new ConflictError(`Cannot receive goods for PO in status ${po.status}.`);
    }

    const grnId = uuidv7();
    const grnNumber = `GRN-${Date.now().toString().slice(-6)}-${grnId.slice(0, 4).toUpperCase()}`;

    await tx.query(
      `INSERT INTO erp_supply.grn_receipts (
         id, tenant_id, po_id, location_id, grn_number, arrival_temp_c, vehicle_number, received_by, qa_status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ACCEPTED')`,
      [
        grnId,
        ctx.tenantId,
        po.id,
        po.delivery_loc_id,
        grnNumber,
        input.arrivalTempC ?? null,
        input.vehicleNumber ?? null,
        ctx.userId,
      ]
    );

    const createdBatchIds: string[] = [];
    for (const line of input.lines) {
      const poLineRes = await tx.query<{
        id: string;
        ingredient_id: string;
        unit_price_base: string;
        ordered_qty_base: string;
        received_qty_base: string;
      }>(
        "SELECT id, ingredient_id, unit_price_base::text, ordered_qty_base::text, received_qty_base::text FROM erp_supply.purchase_order_lines WHERE id = $1 AND po_id = $2",
        [line.poLineId, po.id]
      );
      const poLine = poLineRes.rows[0];
      if (!poLine) throw new NotFoundError("PO line mismatch.");

      let batchId: string | null = null;
      if (line.acceptedQtyBase > 0) {
        batchId = uuidv7();
        await tx.query(
          `INSERT INTO erp_supply.inventory_batches (
             id, tenant_id, location_id, ingredient_id, grn_ref_id, batch_number,
             mfg_date, expiry_date, unit_cost_base, qty_initial_base, qty_remaining_base, status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, $9, $10, $10, 'ACTIVE')`,
          [
            batchId,
            ctx.tenantId,
            po.delivery_loc_id,
            poLine.ingredient_id,
            grnId,
            line.batchNumber,
            line.mfgDate ?? null,
            line.expiryDate,
            poLine.unit_price_base,
            line.acceptedQtyBase,
          ]
        );
        createdBatchIds.push(batchId);

        await tx.query(
          `INSERT INTO erp_supply.stock_ledger_moves (
             id, tenant_id, batch_id, from_location_id, to_location_id, move_type, qty_base, idempotency_key, reference_type, reference_id, actor_user_id
           ) VALUES ($1, $2, $3, NULL, $4, 'GRN_IN', $5, $6, 'grn', $7, $8)`,
          [
            uuidv7(),
            ctx.tenantId,
            batchId,
            po.delivery_loc_id,
            line.acceptedQtyBase,
            `grn:${grnId}:${batchId}`,
            grnId,
            ctx.userId,
          ]
        );

        await tx.query(
          "UPDATE erp_supply.purchase_order_lines SET received_qty_base = received_qty_base + $2 WHERE id = $1",
          [poLine.id, line.acceptedQtyBase]
        );
      }

      await tx.query(
        `INSERT INTO erp_supply.grn_lines (
           id, tenant_id, grn_id, po_line_id, ingredient_id, accepted_qty_base, rejected_qty_base, batch_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [uuidv7(), ctx.tenantId, grnId, line.poLineId, poLine.ingredient_id, line.acceptedQtyBase, line.rejectedQtyBase, batchId]
      );
    }

    await tx.query("UPDATE erp_supply.purchase_orders SET status = 'RECEIVED' WHERE id = $1", [po.id]);
    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "erp.grn_recorded",
      resourceType: "grn",
      resourceId: grnId,
      diff: { grnNumber, poId: po.id, batchesCreated: createdBatchIds.length },
    });

    return { grnId, grnNumber, createdBatchIds };
  });
}

/**
 * FEFO Production Picking (`VND-10`):
 * Allocates strictly unexpired ACTIVE batches ordered by earliest `expiry_date ASC`
 * inside `SELECT ... FOR UPDATE`, never picking expired or quarantined stock.
 */
export async function issueStockFefo(
  ctx: TenantContext,
  input: {
    locationId: string;
    ingredientId: string;
    requiredQtyBase: number;
    referenceId: string;
    referenceDate?: string; // YYYY-MM-DD
  }
) {
  authorize(ctx, "erp.stock:ledger_write", { tenantId: ctx.tenantId, locationId: input.locationId });
  const refDate = input.referenceDate ?? new Date().toISOString().slice(0, 10);

  return withTenantTx(ctx, async (tx) => {
    const batches = await tx.query<{
      id: string;
      batch_number: string;
      expiry_date: string;
      qty_remaining_base: string;
      unit_cost_base: string;
    }>(
      `SELECT id, batch_number, expiry_date::text, qty_remaining_base::text, unit_cost_base::text
       FROM erp_supply.inventory_batches
       WHERE location_id = $1
         AND ingredient_id = $2
         AND status = 'ACTIVE'
         AND qty_remaining_base > 0
         AND expiry_date >= $3::date
       ORDER BY expiry_date ASC, created_at ASC
       FOR UPDATE`,
      [input.locationId, input.ingredientId, refDate]
    );

    let remainingNeeded = input.requiredQtyBase;
    const picks: Array<{ batchId: string; batchNumber: string; pickedQty: number; expiryDate: string }> = [];

    for (const b of batches.rows) {
      if (remainingNeeded <= 0) break;
      const avail = Number(b.qty_remaining_base);
      const take = Math.min(avail, remainingNeeded);
      const nextRemaining = Number((avail - take).toFixed(4));

      await tx.query(
        `UPDATE erp_supply.inventory_batches
         SET qty_remaining_base = $2::numeric,
             status = CASE WHEN $2::numeric = 0 THEN 'CONSUMED' ELSE 'ACTIVE' END
         WHERE id = $1`,
        [b.id, nextRemaining]
      );

      await tx.query(
        `INSERT INTO erp_supply.stock_ledger_moves (
           id, tenant_id, batch_id, from_location_id, to_location_id, move_type, qty_base, idempotency_key, reference_type, reference_id, actor_user_id
         ) VALUES ($1, $2, $3, $4, NULL, 'PRODUCTION_ISSUE', $5, $6, 'production', $7, $8)`,
        [
          uuidv7(),
          ctx.tenantId,
          b.id,
          input.locationId,
          take,
          `issue:${input.referenceId}:${b.id}`,
          input.referenceId,
          ctx.userId,
        ]
      );

      picks.push({ batchId: b.id, batchNumber: b.batch_number, pickedQty: take, expiryDate: b.expiry_date });
      remainingNeeded = Number((remainingNeeded - take).toFixed(4));
    }

    if (remainingNeeded > 0) {
      throw new ConflictError(
        `Insufficient unexpired FEFO stock: short by ${remainingNeeded} base units (expired batches automatically excluded).`
      );
    }

    return { picks, totalIssued: input.requiredQtyBase };
  });
}

/**
 * 3-Way Match Verification (`PO <-> GRN Accepted <-> Supplier Invoice`):
 * Automatically blocks AP bills exceeding accepted GRN value by more than tolerance (1%).
 */
export async function verifyAndRecordSupplierInvoice(
  ctx: TenantContext,
  input: { poId: string; grnId: string; supplierBillNo: string; billedAmount: number }
) {
  authorize(ctx, "erp.procurement:manage", { tenantId: ctx.tenantId });

  const result = await withTenantTx(ctx, async (tx) => {
    const grnValRes = await tx.query<{ accepted_value: string }>(
      `SELECT COALESCE(SUM(gl.accepted_qty_base * pol.unit_price_base * (1 + pol.gst_rate_pct / 100.0)), 0)::text AS accepted_value
       FROM erp_supply.grn_lines gl
       JOIN erp_supply.purchase_order_lines pol ON pol.id = gl.po_line_id
       WHERE gl.grn_id = $1 AND pol.po_id = $2`,
      [input.grnId, input.poId]
    );
    const maxAllowed = Number(grnValRes.rows[0]?.accepted_value ?? "0");
    const toleranceMax = Number((maxAllowed * 1.01).toFixed(2));
    const matched = input.billedAmount <= toleranceMax && maxAllowed > 0;
    const status = matched ? "MATCHED" : "MISMATCH_BLOCKED";

    const id = uuidv7();
    await tx.query(
      `INSERT INTO erp_supply.supplier_invoices (
         id, tenant_id, po_id, grn_id, supplier_bill_no, billed_amount, match_status, mismatch_reason, recorded_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        ctx.tenantId,
        input.poId,
        input.grnId,
        input.supplierBillNo,
        input.billedAmount,
        status,
        matched ? null : `Billed ₹${input.billedAmount} exceeds GRN accepted value ₹${maxAllowed.toFixed(2)}`,
        ctx.userId,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: matched ? "erp.three_way_match_passed" : "erp.three_way_match_blocked",
      resourceType: "supplier_invoice",
      resourceId: id,
      diff: { billedAmount: input.billedAmount, maxAllowed },
    });

    return { matched, id, maxAllowed: Number(maxAllowed.toFixed(2)) };
  });

  if (!result.matched) {
    throw new ForbiddenError(
      `3-Way Match Blocked: Supplier bill ₹${input.billedAmount} exceeds accepted GRN value ₹${result.maxAllowed.toFixed(2)}`,
      "THREE_WAY_MATCH_BLOCKED"
    );
  }

  return { invoiceId: result.id, matchStatus: "MATCHED" as const, acceptedValue: result.maxAllowed };
}
