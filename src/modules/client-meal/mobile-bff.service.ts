import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { SqlClient, TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ForbiddenError, NotFoundError } from "@/src/core/errors/problem";
import { encryptSecret, sha256Hex, signTokenPayload, uuidv7 } from "@/src/core/security/crypto";
import { placeMealOrderWithQr, type SignedQrPayload } from "@/src/modules/client-meal/dining-qr.service";

interface ActiveMobileEmployee {
  [key: string]: unknown;
  id: string;
  employee_code: string;
  full_name: string;
  corporate_email: string;
  department: string | null;
  home_building_id: string | null;
  dietary_preference: string | null;
  lifecycle_status: string;
}

async function resolveActiveMobileEmployeeInTx(
  tx: SqlClient,
  ctx: TenantContext
): Promise<ActiveMobileEmployee> {
  const res = await tx.query<ActiveMobileEmployee>(
    `SELECT id, employee_code, full_name, corporate_email, department,
            home_building_id, dietary_preference, lifecycle_status
     FROM client_meal.client_employees
     WHERE user_id = $1 AND tenant_id = $2
     LIMIT 1`,
    [ctx.userId, ctx.tenantId]
  );
  const emp = res.rows[0];
  if (!emp || emp.lifecycle_status !== "ACTIVE") {
    throw new ForbiddenError("Mobile BFF access denied: employee profile is inactive or offboarded.");
  }
  return emp;
}

export const RegisterDeviceSchema = z.object({
  deviceUuid: z.string().min(6).max(120),
  platform: z.enum(["ANDROID", "IOS", "PWA"]),
  appVersion: z.string().min(1).max(32),
  pushToken: z.string().min(8).max(512).optional(),
});

export async function registerMobileDevice(
  ctx: TenantContext,
  rawInput: z.input<typeof RegisterDeviceSchema>
) {
  authorize(ctx, "client.mobile:self", { tenantId: ctx.tenantId });
  const input = RegisterDeviceSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const emp = await resolveActiveMobileEmployeeInTx(tx, ctx);
    const id = uuidv7();
    const pushEnc = input.pushToken ? encryptSecret(input.pushToken) : null;
    const pushFingerprint = input.pushToken ? `${input.pushToken.slice(0, 6)}...${input.pushToken.slice(-4)}` : null;

    await tx.query(
      `INSERT INTO client_meal.mobile_devices (
         id, tenant_id, employee_id, device_uuid, platform, app_version,
         push_token_enc, push_token_fingerprint, is_active, last_seen_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, now())
       ON CONFLICT (tenant_id, employee_id, device_uuid) DO UPDATE SET
         platform = EXCLUDED.platform,
         app_version = EXCLUDED.app_version,
         push_token_enc = COALESCE(EXCLUDED.push_token_enc, client_meal.mobile_devices.push_token_enc),
         push_token_fingerprint = COALESCE(EXCLUDED.push_token_fingerprint, client_meal.mobile_devices.push_token_fingerprint),
         is_active = true,
         last_seen_at = now()`,
      [id, ctx.tenantId, emp.id, input.deviceUuid, input.platform, input.appVersion, pushEnc, pushFingerprint]
    );

    return {
      employeeId: emp.id,
      deviceUuid: input.deviceUuid,
      platform: input.platform,
      pushRegistered: Boolean(input.pushToken),
      pushTokenFingerprint: pushFingerprint,
    };
  });
}

/**
 * CLI-08 Mobile Bootstrap Feed:
 * Returns lightweight deltas with strong HTTP ETag (`If-None-Match` -> 304 Not Modified).
 * Strictly enforces blind-cost DTO projection (no vendor procurement/ingredient costs).
 */
export async function getMobileBootstrapFeed(ctx: TenantContext, clientEtag?: string | null) {
  authorize(ctx, "client.mobile:self", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const emp = await resolveActiveMobileEmployeeInTx(tx, ctx);

    const [buildingsRes, menusRes, walletRes, couponsRes, notifyRes] = await Promise.all([
      tx.query(
        `SELECT id, name, location_kind, code
         FROM core_tenancy.org_locations
         WHERE tenant_id = $1 AND location_kind IN ('BUILDING', 'CAFETERIA', 'SITE') AND is_active = true
         ORDER BY name`,
        [ctx.tenantId]
      ),
      tx.query(
        `SELECT
           cm.id AS company_menu_id, cm.building_loc_id, cm.service_date::text,
           ms.id AS menu_slot_id, ms.service_name, ms.sub_service_name,
           ms.meal_plan_name, ms.sub_meal_plan_name, ms.item_name_snapshot,
           ms.dietary_tag_snap, ms.allergens_snap, ms.selling_price_inr::text
         FROM erp_menu.company_menus cm
         JOIN erp_menu.menu_slots ms ON ms.company_menu_id = cm.id
         WHERE cm.client_org_id = $1 AND cm.workflow_status = 'PUBLISHED'
         ORDER BY cm.service_date DESC, ms.service_name, ms.meal_plan_name
         LIMIT 100`,
        [ctx.tenantId]
      ),
      tx.query<{ balance: string }>(
        "SELECT COALESCE(SUM(signed_amount_inr), 0)::text AS balance FROM client_meal.wallet_ledger WHERE employee_id = $1",
        [emp.id]
      ),
      tx.query<{
        order_id: string;
        coupon_id: string;
        coupon_code: string;
        nonce: string;
        vendor_org_id: string;
        service_date: string;
        order_status: string;
        gross_amount: string;
        subsidy_amount: string;
        copay_amount: string;
        redeemed_at: string | null;
      }>(
        `SELECT
           mo.id AS order_id, qc.id AS coupon_id, qc.coupon_code, qc.nonce, qc.vendor_org_id,
           mo.service_date::text, mo.order_status, mo.gross_amount::text,
           mo.subsidy_amount::text, mo.copay_amount::text, qc.redeemed_at::text
         FROM client_meal.meal_orders mo
         JOIN client_meal.qr_coupons qc ON qc.order_id = mo.id
         WHERE mo.employee_id = $1 AND mo.tenant_id = $2
         ORDER BY mo.created_at DESC
         LIMIT 25`,
        [emp.id, ctx.tenantId]
      ),
      tx.query(
        `SELECT id, title, body, reference_type, reference_id, read_at::text
         FROM core_platform.notifications
         WHERE recipient_id = $1
         ORDER BY created_at DESC LIMIT 20`,
        [ctx.userId]
      ),
    ]);

    const activeCoupons = couponsRes.rows
      .filter((r) => r.order_status === "BOOKED" && !r.redeemed_at)
      .map((r) => ({
        orderId: r.order_id,
        couponId: r.coupon_id,
        couponCode: r.coupon_code,
        serviceDate: r.service_date,
        grossAmountInr: Number(r.gross_amount),
        subsidyAmountInr: Number(r.subsidy_amount),
        copayAmountInr: Number(r.copay_amount),
        signedQrToken: signTokenPayload<SignedQrPayload>(
          { cid: r.coupon_id, oid: r.order_id, vid: r.vendor_org_id, nce: r.nonce, typ: "meal_qr" },
          3600
        ),
      }));

    // Deterministic ETag payload (excludes volatile ephemeral token signature jitter; hashes immutable entity state)
    const etagBasis = {
      employee: {
        id: emp.id,
        dietaryPreference: emp.dietary_preference,
        homeBuildingId: emp.home_building_id,
      },
      buildings: buildingsRes.rows,
      menus: menusRes.rows,
      walletBalanceInr: Number(walletRes.rows[0].balance),
      orderStates: couponsRes.rows.map((r) => ({
        o: r.order_id,
        s: r.order_status,
        rd: r.redeemed_at,
      })),
      notifications: notifyRes.rows,
    };

    const etag = `"${sha256Hex(JSON.stringify(etagBasis)).slice(0, 24)}"`;
    if (clientEtag && clientEtag === etag) {
      return { notModified: true as const, etag };
    }

    return {
      notModified: false as const,
      etag,
      employee: {
        id: emp.id,
        employeeCode: emp.employee_code,
        fullName: emp.full_name,
        department: emp.department,
        homeBuildingId: emp.home_building_id,
        dietaryPreference: emp.dietary_preference,
      },
      buildings: buildingsRes.rows,
      publishedMenuSlots: menusRes.rows,
      walletBalanceInr: Number(walletRes.rows[0].balance),
      activeCoupons,
      mealHistory: couponsRes.rows.map((r) => ({
        orderId: r.order_id,
        couponCode: r.coupon_code,
        serviceDate: r.service_date,
        orderStatus: r.order_status,
        grossAmountInr: Number(r.gross_amount),
        subsidyAmountInr: Number(r.subsidy_amount),
        copayAmountInr: Number(r.copay_amount),
        redeemedAt: r.redeemed_at,
      })),
      notifications: notifyRes.rows,
    };
  });
}

export const UpdateMobilePreferencesSchema = z.object({
  dietaryPreference: z.enum(["VEG", "NON_VEG", "EGG", "VEGAN", "JAIN"]),
  homeBuildingId: z.string().uuid().optional(),
});

export async function updateMobileFoodPreferences(
  ctx: TenantContext,
  rawInput: z.input<typeof UpdateMobilePreferencesSchema>
) {
  authorize(ctx, "client.mobile:self", { tenantId: ctx.tenantId });
  const input = UpdateMobilePreferencesSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const emp = await resolveActiveMobileEmployeeInTx(tx, ctx);
    await tx.query(
      `UPDATE client_meal.client_employees
       SET dietary_preference = $2,
           home_building_id = COALESCE($3, home_building_id)
       WHERE id = $1 AND tenant_id = $4`,
      [emp.id, input.dietaryPreference, input.homeBuildingId ?? null, ctx.tenantId]
    );
    return {
      employeeId: emp.id,
      dietaryPreference: input.dietaryPreference,
      homeBuildingId: input.homeBuildingId ?? emp.home_building_id,
    };
  });
}

export async function placeMobileMealOrder(
  ctx: TenantContext,
  input: { menuSlotId: string; idempotencyKey: string }
) {
  authorize(ctx, "client.mobile:self", { tenantId: ctx.tenantId });

  // Derive employee identity strictly from authenticated token (`ctx.userId`), never caller body
  const emp = await withTenantTx(ctx, (tx) => resolveActiveMobileEmployeeInTx(tx, ctx));

  // Delegate atomically to shared dining-qr order engine (subsidy + wallet debit + signed QR)
  return placeMealOrderWithQr(ctx, {
    employeeId: emp.id,
    menuSlotId: input.menuSlotId,
    orderKind: "EMPLOYEE",
    idempotencyKey: input.idempotencyKey,
  });
}

export const SubmitFeedbackSchema = z.object({
  orderId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(1000).optional(),
  raiseComplaint: z.boolean().default(false),
});

export async function submitMobileMealFeedback(
  ctx: TenantContext,
  rawInput: z.input<typeof SubmitFeedbackSchema>
) {
  authorize(ctx, "client.mobile:self", { tenantId: ctx.tenantId });
  const input = SubmitFeedbackSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const emp = await resolveActiveMobileEmployeeInTx(tx, ctx);

    const orderRes = await tx.query<{
      id: string;
      employee_id: string;
      vendor_org_id: string;
    }>(
      `SELECT id, employee_id, vendor_org_id
       FROM client_meal.meal_orders
       WHERE id = $1 AND tenant_id = $2`,
      [input.orderId, ctx.tenantId]
    );
    const order = orderRes.rows[0];
    if (!order) throw new NotFoundError("Meal order not found.");
    if (order.employee_id !== emp.id) {
      throw new ForbiddenError("Employees can only submit feedback on their own meal orders.");
    }

    let complaintWorkItemId: string | null = null;
    if (input.raiseComplaint || input.rating <= 2) {
      complaintWorkItemId = uuidv7();
      const ticketNo = `CMP-${Date.now().toString().slice(-6)}-${complaintWorkItemId.slice(0, 4).toUpperCase()}`;
      await tx.query(
        `INSERT INTO core_work.work_items (
           id, tenant_id, counterparty_org_id, work_type, ticket_number,
           title, description, status, priority, requester_user_id, extension_data
         ) VALUES ($1, $2, $3, 'INCIDENT', $4, $5, $6, 'OPEN', $7, $8, $9::jsonb)`,
        [
          complaintWorkItemId,
          ctx.tenantId,
          order.vendor_org_id,
          ticketNo,
          `Meal Quality Feedback (${input.rating}/5)`,
          input.comment ?? "Employee escalated dining complaint via Mobile BFF.",
          input.rating === 1 ? 1 : 2,
          ctx.userId,
          JSON.stringify({ source: "MOBILE_MEAL_COMPLAINT", orderId: order.id }),
        ]
      );
    }

    const fbId = uuidv7();
    await tx.query(
      `INSERT INTO client_meal.meal_feedback (
         id, tenant_id, employee_id, vendor_org_id, order_id, rating, comment, complaint_work_item_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        fbId,
        ctx.tenantId,
        emp.id,
        order.vendor_org_id,
        order.id,
        input.rating,
        input.comment ?? null,
        complaintWorkItemId,
      ]
    );

    return {
      feedbackId: fbId,
      orderId: order.id,
      rating: input.rating,
      complaintWorkItemId,
    };
  });
}
