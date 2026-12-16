import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ConflictError, ForbiddenError, NotFoundError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { queueNotificationInTx } from "@/src/core/notify/notification.service";

export const CreateMenuCatalogItemSchema = z.object({
  recipeVersionId: z.string().uuid().optional(),
  name: z.string().min(2).max(160),
  dietaryTag: z.enum(["VEG", "NON_VEG", "EGG", "VEGAN", "JAIN"]),
  allergens: z.array(z.string()).default([]),
  defaultPriceInr: z.number().nonnegative(),
  isTuckshopSku: z.boolean().default(false),
  barcodeSku: z.string().max(64).optional(),
});

export async function createMenuCatalogItem(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateMenuCatalogItemSchema>
) {
  authorize(ctx, "vendor.menu:publish", { tenantId: ctx.tenantId });
  const input = CreateMenuCatalogItemSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO erp_menu.menu_items_catalog (
         id, tenant_id, recipe_version_id, name, dietary_tag, allergens,
         default_price_inr, is_tuckshop_sku, barcode_sku
       ) VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $8, $9)`,
      [
        id,
        ctx.tenantId,
        input.recipeVersionId ?? null,
        input.name,
        input.dietaryTag,
        input.allergens,
        input.defaultPriceInr,
        input.isTuckshopSku,
        input.barcodeSku ?? null,
      ]
    );
    return { id, ...input };
  });
}

export const SubmitCompanyMenuSchema = z.object({
  contractId: z.string().uuid(),
  buildingLocId: z.string().uuid(),
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slots: z
    .array(
      z.object({
        serviceName: z.string().min(2),
        subServiceName: z.string().default("Main"),
        mealPlanName: z.string().min(2),
        subMealPlanName: z.string().default("Standard"),
        menuItemId: z.string().uuid(),
        mgHeadcount: z.number().int().nonnegative().default(0),
        sellingPriceInr: z.number().nonnegative(),
        cutoffTimestamp: z.string().optional(),
        maxDailyQty: z.number().int().positive().optional(),
      })
    )
    .min(1),
});

/**
 * VND-08 -> CLI-03: Vendor submits a versioned 5-tier Building Menu for Client review.
 * Automatically validates an ACTIVE B2B contract & spawns an audited work_item.
 */
export async function submitCompanyMenuForApproval(
  ctx: TenantContext,
  rawInput: z.input<typeof SubmitCompanyMenuSchema>
) {
  authorize(ctx, "vendor.menu:publish", { tenantId: ctx.tenantId });
  const input = SubmitCompanyMenuSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const contractRes = await tx.query<{ id: string; client_org_id: string }>(
      `SELECT id, client_org_id
       FROM core_tenancy.vendor_client_contracts
       WHERE id = $1 AND vendor_org_id = $2 AND status = 'ACTIVE'`,
      [input.contractId, ctx.tenantId]
    );
    const contract = contractRes.rows[0];
    if (!contract) {
      throw new ForbiddenError("No active B2B contract authorizes menu submission for this client.");
    }

    const verRes = await tx.query<{ max_ver: number | null }>(
      "SELECT MAX(version_no) AS max_ver FROM erp_menu.company_menus WHERE building_loc_id = $1 AND service_date = $2::date",
      [input.buildingLocId, input.serviceDate]
    );
    const nextVersion = (verRes.rows[0]?.max_ver ?? 0) + 1;

    // Create linked MENU_REVISION work_item so Client Building Admins see it in Approval Inbox
    const workItemId = uuidv7();
    const ticketNo = `MCR-${Date.now().toString().slice(-6)}-${workItemId.slice(0, 4).toUpperCase()}`;
    await tx.query(
      `INSERT INTO core_work.work_items (
         id, tenant_id, counterparty_org_id, work_type, ticket_number, title,
         status, priority, location_id, requester_user_id
       ) VALUES ($1, $2, $3, 'MENU_REVISION', $4, $5, 'AWAITING_APPROVAL', 2, $6, $7)`,
      [
        workItemId,
        ctx.tenantId,
        contract.client_org_id,
        ticketNo,
        `Menu v${nextVersion} for ${input.serviceDate}`,
        input.buildingLocId,
        ctx.userId,
      ]
    );

    const menuId = uuidv7();
    await tx.query(
      `INSERT INTO erp_menu.company_menus (
         id, tenant_id, client_org_id, contract_id, building_loc_id, service_date,
         version_no, workflow_status, work_item_id, submitted_by
       ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, 'SUBMITTED', $8, $9)`,
      [
        menuId,
        ctx.tenantId,
        contract.client_org_id,
        contract.id,
        input.buildingLocId,
        input.serviceDate,
        nextVersion,
        workItemId,
        ctx.userId,
      ]
    );

    const slotIds: string[] = [];
    for (const s of input.slots) {
      const catRes = await tx.query<{ name: string; dietary_tag: string; allergens: string[] }>(
        "SELECT name, dietary_tag, allergens FROM erp_menu.menu_items_catalog WHERE id = $1 AND tenant_id = $2",
        [s.menuItemId, ctx.tenantId]
      );
      const cat = catRes.rows[0];
      if (!cat) throw new NotFoundError(`Catalog item ${s.menuItemId} not found in active vendor catalog.`);

      const slotId = uuidv7();
      await tx.query(
        `INSERT INTO erp_menu.menu_slots (
           id, tenant_id, client_org_id, company_menu_id, service_name, sub_service_name,
           meal_plan_name, sub_meal_plan_name, menu_item_id, item_name_snapshot,
           dietary_tag_snap, allergens_snap, mg_headcount, selling_price_inr,
           cutoff_timestamp, max_daily_qty
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::text[], $13, $14, $15::timestamptz, $16)`,
        [
          slotId,
          ctx.tenantId,
          contract.client_org_id,
          menuId,
          s.serviceName,
          s.subServiceName,
          s.mealPlanName,
          s.subMealPlanName,
          s.menuItemId,
          cat.name,
          cat.dietary_tag,
          cat.allergens ?? [],
          s.mgHeadcount,
          s.sellingPriceInr,
          s.cutoffTimestamp ?? null,
          s.maxDailyQty ?? null,
        ]
      );
      slotIds.push(slotId);
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "erp_menu.submitted",
      resourceType: "company_menu",
      resourceId: menuId,
      diff: { clientOrgId: contract.client_org_id, serviceDate: input.serviceDate, versionNo: nextVersion },
    });

    return { menuId, workItemId, ticketNo, versionNo: nextVersion, slotIds, workflowStatus: "SUBMITTED" as const };
  });
}

/**
 * CLI-03: Client Building/Corp Admin approves & publishes OR rejects a submitted menu.
 * Enforces ABAC building location scope (`locationId`).
 */
export async function decideCompanyMenu(
  ctx: TenantContext,
  menuId: string,
  decision: "APPROVED" | "REJECTED",
  notes?: string
) {
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{
      id: string;
      tenant_id: string;
      client_org_id: string;
      building_loc_id: string;
      workflow_status: string;
      submitted_by: string | null;
      work_item_id: string | null;
    }>(
      `SELECT id, tenant_id, client_org_id, building_loc_id, workflow_status, submitted_by, work_item_id
       FROM erp_menu.company_menus WHERE id = $1 FOR UPDATE`,
      [menuId]
    );
    const menu = res.rows[0];
    if (!menu) throw new NotFoundError("Submitted company menu not found.");
    if (menu.client_org_id !== ctx.tenantId) {
      throw new ForbiddenError("Only the target client organization can approve/publish this menu.");
    }

    // ABAC Building scope check (Building 1 Admin cannot approve Building 2 menus)
    authorize(ctx, "client.menu:approve", {
      tenantId: ctx.tenantId,
      locationId: menu.building_loc_id,
    });

    if (menu.workflow_status !== "SUBMITTED") {
      throw new ConflictError(`Menu is in status ${menu.workflow_status}, not SUBMITTED.`);
    }

    const nextStatus = decision === "APPROVED" ? "PUBLISHED" : "REJECTED";
    await tx.query(
      `UPDATE erp_menu.company_menus
       SET workflow_status = $2, approved_by = $3, approved_at = now(), rejection_notes = $4
       WHERE id = $1`,
      [menuId, nextStatus, ctx.userId, notes ?? null]
    );

    if (menu.submitted_by) {
      await queueNotificationInTx(tx, {
        tenantId: ctx.tenantId,
        recipientUserId: menu.submitted_by,
        channel: "IN_APP",
        title: `Menu ${nextStatus}`,
        body: notes ?? `Menu ${menuId} was ${nextStatus.toLowerCase()}.`,
        referenceType: "company_menu",
        referenceId: menuId,
      });
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: `client_menu.${nextStatus.toLowerCase()}`,
      resourceType: "company_menu",
      resourceId: menuId,
      diff: { notes },
    });

    return { menuId, workflowStatus: nextStatus };
  });
}

export async function listClientMenusForBuilding(
  ctx: TenantContext,
  options: { buildingLocId?: string; serviceDate?: string; publishedOnly?: boolean }
) {
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      `SELECT
         cm.id AS menu_id,
         cm.tenant_id AS vendor_org_id,
         cm.building_loc_id,
         cm.service_date::text,
         cm.version_no,
         cm.workflow_status,
         ms.id AS slot_id,
         ms.service_name,
         ms.sub_service_name,
         ms.meal_plan_name,
         ms.sub_meal_plan_name,
         ms.selling_price_inr::text,
         ms.item_name_snapshot AS item_name,
         ms.dietary_tag_snap AS dietary_tag,
         ms.allergens_snap AS allergens
       FROM erp_menu.company_menus cm
       JOIN erp_menu.menu_slots ms ON ms.company_menu_id = cm.id
       WHERE cm.client_org_id = $1
         AND ($2::uuid IS NULL OR cm.building_loc_id = $2::uuid)
         AND ($3::date IS NULL OR cm.service_date = $3::date)
         AND ($4::boolean = false OR cm.workflow_status = 'PUBLISHED')
       ORDER BY cm.service_date DESC, cm.version_no DESC, ms.service_name, ms.meal_plan_name`,
      [
        ctx.tenantId,
        options.buildingLocId ?? null,
        options.serviceDate ?? null,
        options.publishedOnly ?? true,
      ]
    );
    return res.rows;
  });
}
