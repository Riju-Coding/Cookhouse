import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from "@/src/core/errors/problem";
import { randomToken, signTokenPayload, uuidv7, verifySignedToken } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";

export const UpsertClientEmployeeSchema = z.object({
  userId: z.string().uuid().optional(),
  membershipId: z.string().uuid().optional(),
  employeeCode: z.string().min(2).max(40),
  corporateEmail: z.string().email(),
  fullName: z.string().min(2).max(120),
  badgeRfid: z.string().max(64).optional(),
  department: z.string().max(80).optional(),
  costCenter: z.string().max(40).optional(),
  homeBuildingId: z.string().uuid().optional(),
  dietaryPreference: z.enum(["VEG", "NON_VEG", "EGG", "VEGAN", "JAIN"]).optional(),
});

export async function upsertClientEmployee(
  ctx: TenantContext,
  rawInput: z.input<typeof UpsertClientEmployeeSchema>
) {
  authorize(ctx, "client.employee:manage", { tenantId: ctx.tenantId });
  const input = UpsertClientEmployeeSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    const res = await tx.query<{ id: string }>(
      `INSERT INTO client_meal.client_employees (
         id, tenant_id, user_id, membership_id, employee_code, corporate_email, full_name,
         badge_rfid, department, cost_center, home_building_id, dietary_preference, lifecycle_status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'ACTIVE')
       ON CONFLICT (tenant_id, employee_code) DO UPDATE SET
         corporate_email = EXCLUDED.corporate_email,
         full_name = EXCLUDED.full_name,
         badge_rfid = EXCLUDED.badge_rfid,
         department = EXCLUDED.department,
         cost_center = EXCLUDED.cost_center,
         home_building_id = EXCLUDED.home_building_id,
         dietary_preference = EXCLUDED.dietary_preference,
         lifecycle_status = 'ACTIVE'
       RETURNING id`,
      [
        id,
        ctx.tenantId,
        input.userId ?? null,
        input.membershipId ?? null,
        input.employeeCode,
        input.corporateEmail.toLowerCase(),
        input.fullName,
        input.badgeRfid ?? null,
        input.department ?? null,
        input.costCenter ?? null,
        input.homeBuildingId ?? null,
        input.dietaryPreference ?? null,
      ]
    );
    return { id: res.rows[0].id, ...input, lifecycleStatus: "ACTIVE" as const };
  });
}

/**
 * CLI-02 Offboarding: Marks employee OFFBOARDED and revokes org_membership simultaneously
 * so meal subsidies & portal/mobile sessions stop working immediately.
 */
export async function offboardClientEmployee(ctx: TenantContext, employeeId: string) {
  authorize(ctx, "client.employee:manage", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{ id: string; membership_id: string | null }>(
      `UPDATE client_meal.client_employees
       SET lifecycle_status = 'OFFBOARDED', offboarded_at = now()
       WHERE id = $1 AND tenant_id = $2
       RETURNING id, membership_id`,
      [employeeId, ctx.tenantId]
    );
    const emp = res.rows[0];
    if (!emp) throw new NotFoundError("Client employee not found.");

    if (emp.membership_id) {
      await tx.query(
        "UPDATE core_iam.org_memberships SET status = 'OFFBOARDED' WHERE id = $1",
        [emp.membership_id]
      );
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "client_employee.offboarded",
      resourceType: "client_employee",
      resourceId: employeeId,
    });

    return { employeeId, lifecycleStatus: "OFFBOARDED" as const };
  });
}

export async function createSubsidyPolicy(
  ctx: TenantContext,
  input: {
    policyName: string;
    departmentFilter?: string;
    subsidyMode: "PERCENT_100" | "FIXED_CAP_INR" | "FULL_CHARGE";
    maxSubsidyInr: number;
    dailyMealLimit?: number;
  }
) {
  authorize(ctx, "client.employee:manage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO client_meal.subsidy_policies (
         id, tenant_id, policy_name, department_filter, subsidy_mode, max_subsidy_inr, daily_meal_limit
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        ctx.tenantId,
        input.policyName,
        input.departmentFilter ?? null,
        input.subsidyMode,
        input.maxSubsidyInr,
        input.dailyMealLimit ?? 3,
      ]
    );
    return { id, ...input };
  });
}

export async function topupEmployeeWallet(
  ctx: TenantContext,
  input: { employeeId: string; amountInr: number; idempotencyKey: string }
) {
  authorize(ctx, "client.meal:order", { tenantId: ctx.tenantId });
  if (input.amountInr <= 0) throw new ConflictError("Topup amount must be positive.");

  return withTenantTx(ctx, async (tx) => {
    const empCheck = await tx.query(
      "SELECT id FROM client_meal.client_employees WHERE id = $1 AND lifecycle_status = 'ACTIVE'",
      [input.employeeId]
    );
    if (empCheck.rowCount === 0) throw new ForbiddenError("Employee must be ACTIVE for wallet topup.");

    await tx.query(
      `INSERT INTO client_meal.wallet_ledger (
         id, tenant_id, employee_id, entry_kind, signed_amount_inr, idempotency_key
       ) VALUES ($1, $2, $3, 'TOPUP', $4, $5)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [uuidv7(), ctx.tenantId, input.employeeId, input.amountInr, input.idempotencyKey]
    );

    const balRes = await tx.query<{ balance: string }>(
      "SELECT COALESCE(SUM(signed_amount_inr), 0)::text AS balance FROM client_meal.wallet_ledger WHERE employee_id = $1",
      [input.employeeId]
    );
    return { employeeId: input.employeeId, balanceInr: Number(balRes.rows[0].balance) };
  });
}

export interface SignedQrPayload {
  cid: string; // coupon id
  oid: string; // order id
  vid: string; // vendor org id
  nce: string; // cryptographic nonce
  typ: "meal_qr";
}

export const PlaceMealOrderSchema = z.object({
  employeeId: z.string().uuid(),
  menuSlotId: z.string().uuid(),
  orderKind: z.enum(["EMPLOYEE", "GUEST", "TUCKSHOP"]).default("EMPLOYEE"),
  guestName: z.string().optional(),
  idempotencyKey: z.string().min(6).max(120),
});

/**
 * CLI-04 / CLI-05: Places an Employee or Guest Meal Order against a PUBLISHED slot,
 * computes subsidy split, atomically debits co-pay from double-entry Wallet Ledger,
 * and issues a cryptographically signed HMAC-SHA256 QR coupon token.
 */
export async function placeMealOrderWithQr(
  ctx: TenantContext,
  rawInput: z.input<typeof PlaceMealOrderSchema>
) {
  const input = PlaceMealOrderSchema.parse(rawInput);
  if (input.orderKind === "GUEST") {
    authorize(ctx, "client.guest:approve", { tenantId: ctx.tenantId });
  } else {
    authorize(ctx, "client.meal:order", { tenantId: ctx.tenantId });
  }

  return withTenantTx(ctx, async (tx) => {
    const existingOrder = await tx.query<{ id: string }>(
      "SELECT id FROM client_meal.meal_orders WHERE idempotency_key = $1",
      [input.idempotencyKey]
    );
    if (existingOrder.rowCount > 0) {
      const qr = await tx.query<{ id: string; coupon_code: string; nonce: string; vendor_org_id: string }>(
        "SELECT id, coupon_code, nonce, vendor_org_id FROM client_meal.qr_coupons WHERE order_id = $1",
        [existingOrder.rows[0].id]
      );
      const qRow = qr.rows[0];
      return {
        orderId: existingOrder.rows[0].id,
        couponId: qRow.id,
        couponCode: qRow.coupon_code,
        signedQrToken: signTokenPayload<SignedQrPayload>(
          { cid: qRow.id, oid: existingOrder.rows[0].id, vid: qRow.vendor_org_id, nce: qRow.nonce, typ: "meal_qr" },
          3600
        ),
        idempotentReplay: true,
      };
    }

    const empRes = await tx.query<{
      id: string;
      department: string | null;
      lifecycle_status: string;
    }>(
      "SELECT id, department, lifecycle_status FROM client_meal.client_employees WHERE id = $1 AND tenant_id = $2",
      [input.employeeId, ctx.tenantId]
    );
    const emp = empRes.rows[0];
    if (!emp || emp.lifecycle_status !== "ACTIVE") {
      throw new ForbiddenError("Employee account is offboarded or inactive; subsidies revoked.");
    }

    const slotRes = await tx.query<{
      slot_id: string;
      vendor_org_id: string;
      building_loc_id: string;
      service_date: string;
      selling_price_inr: string;
      workflow_status: string;
    }>(
      `SELECT
         ms.id AS slot_id, cm.tenant_id AS vendor_org_id, cm.building_loc_id,
         cm.service_date::text, ms.selling_price_inr::text, cm.workflow_status
       FROM erp_menu.menu_slots ms
       JOIN erp_menu.company_menus cm ON cm.id = ms.company_menu_id
       WHERE ms.id = $1 AND cm.client_org_id = $2`,
      [input.menuSlotId, ctx.tenantId]
    );
    const slot = slotRes.rows[0];
    if (!slot || slot.workflow_status !== "PUBLISHED") {
      throw new ConflictError("Selected meal slot does not belong to a PUBLISHED menu.");
    }

    const gross = Number(slot.selling_price_inr);
    let subsidy = 0;

    if (input.orderKind === "EMPLOYEE") {
      const polRes = await tx.query<{
        subsidy_mode: "PERCENT_100" | "FIXED_CAP_INR" | "FULL_CHARGE";
        max_subsidy_inr: string;
        daily_meal_limit: number;
      }>(
        `SELECT subsidy_mode, max_subsidy_inr::text, daily_meal_limit
         FROM client_meal.subsidy_policies
         WHERE tenant_id = $1 AND is_active = true
           AND (department_filter IS NULL OR department_filter = $2)
         ORDER BY department_filter NULLS LAST LIMIT 1`,
        [ctx.tenantId, emp.department ?? null]
      );
      const policy = polRes.rows[0];
      if (policy) {
        const countRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM client_meal.meal_orders
           WHERE employee_id = $1 AND service_date = $2::date AND order_status <> 'CANCELLED' AND order_kind = 'EMPLOYEE'`,
          [emp.id, slot.service_date]
        );
        if (Number(countRes.rows[0].cnt) >= policy.daily_meal_limit) {
          throw new ForbiddenError("Daily subsidized meal limit reached.");
        }
        if (policy.subsidy_mode === "PERCENT_100") subsidy = gross;
        else if (policy.subsidy_mode === "FIXED_CAP_INR") subsidy = Math.min(gross, Number(policy.max_subsidy_inr));
      }
    }

    const copay = Number(Math.max(0, gross - subsidy).toFixed(2));
    if (copay > 0) {
      const balRes = await tx.query<{ bal: string }>(
        "SELECT COALESCE(SUM(signed_amount_inr), 0)::text AS bal FROM client_meal.wallet_ledger WHERE employee_id = $1",
        [emp.id]
      );
      const balance = Number(balRes.rows[0].bal);
      if (balance < copay) {
        throw new ConflictError(`Insufficient wallet balance ₹${balance.toFixed(2)} for co-pay ₹${copay.toFixed(2)}.`);
      }
    }

    const orderId = uuidv7();
    await tx.query(
      `INSERT INTO client_meal.meal_orders (
         id, tenant_id, vendor_org_id, employee_id, building_loc_id, menu_slot_id,
         service_date, order_kind, guest_name, gross_amount, subsidy_amount, copay_amount,
         order_status, idempotency_key
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11, $12, 'BOOKED', $13)`,
      [
        orderId,
        ctx.tenantId,
        slot.vendor_org_id,
        emp.id,
        slot.building_loc_id,
        slot.slot_id,
        slot.service_date,
        input.orderKind,
        input.guestName ?? null,
        gross,
        subsidy,
        copay,
        input.idempotencyKey,
      ]
    );

    if (copay > 0) {
      await tx.query(
        `INSERT INTO client_meal.wallet_ledger (
           id, tenant_id, employee_id, entry_kind, signed_amount_inr, reference_id, idempotency_key
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          uuidv7(),
          ctx.tenantId,
          emp.id,
          input.orderKind === "GUEST" ? "GUEST_CHARGE" : input.orderKind === "TUCKSHOP" ? "TUCKSHOP_POS" : "MEAL_COPAY",
          -copay,
          orderId,
          `debit:${input.idempotencyKey}`,
        ]
      );
    }

    const couponId = uuidv7();
    const nonce = randomToken(16);
    const couponCode = `QR-${orderId.slice(0, 8).toUpperCase()}`;
    const expiresAt = new Date(Date.now() + 12 * 3600 * 1000).toISOString();

    await tx.query(
      `INSERT INTO client_meal.qr_coupons (
         id, tenant_id, vendor_org_id, order_id, coupon_code, nonce, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
      [couponId, ctx.tenantId, slot.vendor_org_id, orderId, couponCode, nonce, expiresAt]
    );

    const signedQrToken = signTokenPayload<SignedQrPayload>(
      { cid: couponId, oid: orderId, vid: slot.vendor_org_id, nce: nonce, typ: "meal_qr" },
      3600
    );

    return {
      orderId,
      couponId,
      couponCode,
      signedQrToken,
      grossAmount: gross,
      subsidyAmount: subsidy,
      copayAmount: copay,
      idempotentReplay: false,
    };
  });
}

/**
 * CLI-05 Counter Scanner Redemption:
 * Verifies HMAC signature, locks `qr_coupons FOR UPDATE` inside Vendor `withTenantTx`
 * so concurrent counter scans can NEVER double-redeem the same meal coupon.
 */
export async function redeemQrCouponAtCounter(
  ctx: TenantContext,
  signedQrToken: string,
  counterLocId?: string
) {
  authorize(ctx, "vendor.qr:redeem", { tenantId: ctx.tenantId, locationId: counterLocId });

  const claims = verifySignedToken<SignedQrPayload>(signedQrToken);
  if (!claims || claims.typ !== "meal_qr") {
    throw new UnauthorizedError("Invalid or expired QR coupon signature.", "INVALID_QR_TOKEN");
  }
  if (claims.vid !== ctx.tenantId) {
    throw new ForbiddenError("QR coupon belongs to a different service vendor.");
  }

  return withTenantTx(ctx, async (tx) => {
    const qrRes = await tx.query<{
      id: string;
      order_id: string;
      nonce: string;
      redeemed_at: string | null;
      expires_at: string;
      coupon_code: string;
    }>(
      `SELECT id, order_id, nonce, redeemed_at, expires_at, coupon_code
       FROM client_meal.qr_coupons
       WHERE id = $1 AND vendor_org_id = $2
       FOR UPDATE`,
      [claims.cid, ctx.tenantId]
    );
    const qr = qrRes.rows[0];
    if (!qr || qr.nonce !== claims.nce) {
      throw new UnauthorizedError("QR coupon nonce verification failed.");
    }
    if (qr.redeemed_at) {
      throw new ConflictError("Coupon has already been redeemed.", "COUPON_ALREADY_REDEEMED");
    }
    if (new Date(qr.expires_at).getTime() < Date.now()) {
      throw new UnauthorizedError("QR coupon expired.");
    }

    await tx.query(
      `UPDATE client_meal.qr_coupons
       SET redeemed_at = now(), redeemed_by_user_id = $2, counter_loc_id = $3
       WHERE id = $1`,
      [qr.id, ctx.userId, counterLocId ?? null]
    );
    await tx.query(
      "UPDATE client_meal.meal_orders SET order_status = 'REDEEMED' WHERE id = $1",
      [qr.order_id]
    );

    return { couponId: qr.id, orderId: qr.order_id, couponCode: qr.coupon_code, status: "REDEEMED" as const };
  });
}
