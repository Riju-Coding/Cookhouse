import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ConflictError, NotFoundError } from "@/src/core/errors/problem";
import { uuidv7 } from "@/src/core/security/crypto";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import {
  calculateRegionTax,
  formatMoney,
  resolveSiteLocaleConfig,
  type SiteLocaleConfig,
} from "@/lib/i18n/locale-config";

export const CreateProductionPlanSchema = z.object({
  contractId: z.string().uuid().optional(),
  kitchenLocId: z.string().uuid(),
  clientBldgLocId: z.string().uuid().optional(),
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  mealSlotName: z.string().min(2).max(60),
  recipeVersionId: z.string().uuid(),
  minimumGuarantee: z.number().int().nonnegative(),
  plannedPortions: z.number().int().nonnegative(),
});

/**
 * VND-11: Schedules Kitchen KOT Production & automatically computes Per-Person Quantity (PPQ)
 * normalized to Minimum Guarantee (`MG`) directly from Recipe BOM base quantities.
 */
export async function createProductionPlanWithPpq(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateProductionPlanSchema>
) {
  authorize(ctx, "erp.production:manage", { tenantId: ctx.tenantId, locationId: rawInput.kitchenLocId });
  const input = CreateProductionPlanSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const bomSummary = await tx.query<{
      standard_portions: string;
      portion_weight_g: string | null;
      total_bom_g: string;
    }>(
      `SELECT
         rv.standard_portions::text,
         rv.portion_weight_g::text,
         COALESCE(SUM(b.qty_base_uom), 0)::text AS total_bom_g
       FROM erp_catalog.recipe_versions rv
       LEFT JOIN erp_catalog.recipe_bom_lines b ON b.recipe_version_id = rv.id
       WHERE rv.id = $1
       GROUP BY rv.id`,
      [input.recipeVersionId]
    );
    const rv = bomSummary.rows[0];
    if (!rv) throw new NotFoundError("Recipe version not found.");

    const basePortions = Number(rv.standard_portions);
    const stdPortionWeight = rv.portion_weight_g
      ? Number(rv.portion_weight_g)
      : Number(rv.total_bom_g) / basePortions;
    const totalBatchFoodGrams = stdPortionWeight * input.plannedPortions;
    const ppqGrams =
      input.minimumGuarantee > 0
        ? Number((totalBatchFoodGrams / input.minimumGuarantee).toFixed(3))
        : Number(stdPortionWeight.toFixed(3));

    const id = uuidv7();
    await tx.query(
      `INSERT INTO erp_ops_fin.production_plans (
         id, tenant_id, contract_id, kitchen_loc_id, client_bldg_loc_id, service_date,
         meal_slot_name, recipe_version_id, minimum_guarantee, planned_portions, ppq_grams, status, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, 'PLANNED', $12)`,
      [
        id,
        ctx.tenantId,
        input.contractId ?? null,
        input.kitchenLocId,
        input.clientBldgLocId ?? null,
        input.serviceDate,
        input.mealSlotName,
        input.recipeVersionId,
        input.minimumGuarantee,
        input.plannedPortions,
        ppqGrams,
        ctx.userId,
      ]
    );

    return { id, ppqGrams, minimumGuarantee: input.minimumGuarantee, plannedPortions: input.plannedPortions };
  });
}

export async function logWastage(
  ctx: TenantContext,
  input: {
    locationId: string;
    ingredientId?: string;
    batchId?: string;
    wasteCategory: "PREP_TRIM" | "OVERPRODUCTION" | "EXPIRY_SPOILAGE" | "TRANSIT_DAMAGE" | "PLATE_WASTE";
    qtyBase: number;
    costLossInr: number;
    reasonNotes?: string;
  }
) {
  authorize(ctx, "erp.production:manage", { tenantId: ctx.tenantId, locationId: input.locationId });
  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO erp_ops_fin.wastage_logs (
         id, tenant_id, location_id, ingredient_id, batch_id, waste_category, qty_base, cost_loss_inr, reason_notes, logged_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        ctx.tenantId,
        input.locationId,
        input.ingredientId ?? null,
        input.batchId ?? null,
        input.wasteCategory,
        input.qtyBase,
        input.costLossInr,
        input.reasonNotes ?? null,
        ctx.userId,
      ]
    );
    return { id, costLossInr: input.costLossInr };
  });
}

export async function recordFssaiCcpLog(
  ctx: TenantContext,
  input: {
    locationId: string;
    checkKind:
      | "CHILLER_TEMP"
      | "FREEZER_TEMP"
      | "COOK_CORE_TEMP"
      | "HOLDING_TEMP"
      | "OIL_TPC"
      | "HYGIENE_AUDIT"
      | "SAMPLE_RETENTION";
    measuredValue?: number;
    unit?: string;
    passed: boolean;
    notes?: string;
    evidenceDocId?: string;
  }
) {
  authorize(ctx, "erp.fssai:log", { tenantId: ctx.tenantId, locationId: input.locationId });
  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO erp_ops_fin.fssai_compliance_logs (
         id, tenant_id, location_id, check_kind, measured_value, unit, passed, notes, evidence_doc_id, logged_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        ctx.tenantId,
        input.locationId,
        input.checkKind,
        input.measuredValue ?? null,
        input.unit ?? null,
        input.passed,
        input.notes ?? null,
        input.evidenceDocId ?? null,
        ctx.userId,
      ]
    );
    return { id, passed: input.passed };
  });
}

export const GenerateClientInvoiceSchema = z.object({
  contractId: z.string().uuid(),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  supplyType: z.enum(["INTRA_STATE_CGST_SGST", "INTER_STATE_IGST"]).default("INTRA_STATE_CGST_SGST"),
  regionPreset: z.string().min(2).max(8).optional(),
  currencyCode: z.string().min(3).max(8).optional(),
  taxRegime: z.enum(["GST", "VAT", "SALES_TAX", "NONE"]).optional(),
  taxRatePct: z.number().min(0).max(50).optional(),
  lines: z
    .array(
      z.object({
        serviceLabel: z.string().min(2),
        mgCount: z.number().int().nonnegative(),
        actualCount: z.number().int().nonnegative(),
        ratePerMeal: z.number().positive(),
      })
    )
    .min(1),
});

/**
 * VND-13 (Internationalized): Generates tax-compliant Client Invoices across
 * India GST (`SAC 996333`, CGST+SGST / IGST), UAE/UK/EU VAT, and US Sales Tax
 * using `max(MG, Actual)` billing counts and client organization locale presets.
 */
export async function draftClientInvoice(
  ctx: TenantContext,
  rawInput: z.input<typeof GenerateClientInvoiceSchema>
) {
  authorize(ctx, "erp.billing:manage", { tenantId: ctx.tenantId });
  const input = GenerateClientInvoiceSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const contractRes = await tx.query<{
      id: string;
      vendor_org_id: string;
      client_org_id: string;
      tax_mode: "GST_5_NO_ITC" | "GST_18_WITH_ITC";
      sac_code: string;
      client_settings_json: Record<string, unknown> | null;
    }>(
      `SELECT c.id, c.vendor_org_id, c.client_org_id, c.tax_mode, c.sac_code,
              co.settings_json AS client_settings_json
       FROM core_tenancy.vendor_client_contracts c
       LEFT JOIN core_tenancy.organizations co ON co.id = c.client_org_id
       WHERE c.id = $1 AND c.vendor_org_id = $2 AND c.status = 'ACTIVE'`,
      [input.contractId, ctx.tenantId]
    );
    const contract = contractRes.rows[0];
    if (!contract) throw new NotFoundError("Active vendor-client contract not found.");

    const orgLocaleRaw = (contract.client_settings_json?.localeConfig ?? {}) as Partial<SiteLocaleConfig> & {
      regionPreset?: string;
    };
    const localeCfg = resolveSiteLocaleConfig({
      ...orgLocaleRaw,
      regionPreset: input.regionPreset ?? orgLocaleRaw.regionPreset,
      currency: input.currencyCode?.toUpperCase() ?? orgLocaleRaw.currency,
      taxRegime: input.taxRegime ?? orgLocaleRaw.taxRegime,
      defaultTaxRatePct:
        typeof input.taxRatePct === "number" ? input.taxRatePct : orgLocaleRaw.defaultTaxRatePct,
    });
    const regionPreset = (input.regionPreset || orgLocaleRaw.regionPreset || localeCfg.countryCode || "IN")
      .toUpperCase()
      .slice(0, 8);

    let taxableAmount = 0;
    const computedLines = input.lines.map((l) => {
      const billableCount = Math.max(l.mgCount, l.actualCount);
      const lineAmount = Number((billableCount * l.ratePerMeal).toFixed(2));
      taxableAmount += lineAmount;
      return { ...l, billableCount, lineAmount };
    });

    taxableAmount = Number(taxableAmount.toFixed(2));
    const effectiveRatePct =
      typeof input.taxRatePct === "number"
        ? input.taxRatePct
        : localeCfg.taxRegime === "GST"
          ? contract.tax_mode === "GST_18_WITH_ITC"
            ? 18
            : 5
          : localeCfg.defaultTaxRatePct;

    const taxBreakdown = calculateRegionTax(taxableAmount, effectiveRatePct, localeCfg, {
      interStateGst: input.supplyType === "INTER_STATE_IGST",
    });

    const cgst = taxBreakdown.components.find((c) => c.label === "CGST")?.amount ?? 0;
    const sgst = taxBreakdown.components.find((c) => c.label === "SGST")?.amount ?? 0;
    const igst = taxBreakdown.components.find((c) => c.label === "IGST")?.amount ?? 0;
    const otherTaxAmount =
      localeCfg.taxRegime === "GST" ? 0 : Number(taxBreakdown.taxAmount.toFixed(2));
    const totalInvoiceAmt = taxBreakdown.total;

    const invoiceId = uuidv7();
    const invoiceNumber = `INV-${Date.now().toString().slice(-6)}-${invoiceId.slice(0, 4).toUpperCase()}`;

    await tx.query(
      `INSERT INTO erp_ops_fin.client_invoices (
         id, tenant_id, client_org_id, contract_id, invoice_number, period_start, period_end,
         supply_type, tax_mode, sac_code, taxable_amount, cgst_amount, sgst_amount, igst_amount,
         total_invoice_amt, region_preset, currency_code, tax_regime, tax_rate_pct, other_tax_amount,
         recon_status, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 'SENT_FOR_RECON', $21)`,
      [
        invoiceId,
        ctx.tenantId,
        contract.client_org_id,
        contract.id,
        invoiceNumber,
        input.periodStart,
        input.periodEnd,
        input.supplyType,
        contract.tax_mode,
        contract.sac_code,
        taxableAmount,
        cgst,
        sgst,
        igst,
        totalInvoiceAmt,
        regionPreset,
        localeCfg.currency,
        localeCfg.taxRegime,
        effectiveRatePct,
        otherTaxAmount,
        ctx.userId,
      ]
    );

    for (const l of computedLines) {
      await tx.query(
        `INSERT INTO erp_ops_fin.client_invoice_lines (
           id, tenant_id, invoice_id, service_label, mg_count, actual_count, billable_count, rate_per_meal, line_amount
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [uuidv7(), ctx.tenantId, invoiceId, l.serviceLabel, l.mgCount, l.actualCount, l.billableCount, l.ratePerMeal, l.lineAmount]
      );
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "erp.client_invoice_generated",
      resourceType: "client_invoice",
      resourceId: invoiceId,
      diff: {
        invoiceNumber,
        regionPreset,
        currencyCode: localeCfg.currency,
        taxRegime: localeCfg.taxRegime,
        taxRatePct: effectiveRatePct,
        taxableAmount,
        totalInvoiceAmt,
      },
    });

    return {
      invoiceId,
      invoiceNumber,
      sacCode: contract.sac_code,
      taxMode: contract.tax_mode,
      regionPreset,
      currencyCode: localeCfg.currency,
      taxRegime: localeCfg.taxRegime,
      taxRatePct: effectiveRatePct,
      taxableAmount,
      cgst,
      sgst,
      igst,
      otherTaxAmount,
      totalInvoiceAmt,
      formattedTotal: formatMoney(totalInvoiceAmt, localeCfg),
      taxComponents: taxBreakdown.components,
      reconStatus: "SENT_FOR_RECON" as const,
    };
  });
}

export async function listClientInvoices(ctx: TenantContext) {
  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query(
      `SELECT id, tenant_id, client_org_id, invoice_number, period_start, period_end,
              supply_type, tax_mode, sac_code, taxable_amount, cgst_amount, sgst_amount,
              igst_amount, other_tax_amount, total_invoice_amt, region_preset, currency_code,
              tax_regime, tax_rate_pct, recon_status, created_at
       FROM erp_ops_fin.client_invoices
       ORDER BY created_at DESC`
    );
    return res.rows;
  });
}
