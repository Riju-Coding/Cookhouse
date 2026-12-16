import { z } from "zod";
import { withAnalyticsReadTx, withTenantTx } from "@/src/core/db/tenant-tx";
import type { SqlClient, TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { ForbiddenError } from "@/src/core/errors/problem";
import { sha256Hex, uuidv7 } from "@/src/core/security/crypto";
import { enqueueOutboxEventInTx } from "@/src/core/jobs/outbox-queue";

function sanitizeCsvCell(raw: unknown): string {
  const str = String(raw ?? "");
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function toSafeCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const head = headers.map((h) => sanitizeCsvCell(h)).join(",");
  const body = rows.map((r) => r.map((c) => sanitizeCsvCell(c)).join(","));
  return [head, ...body].join("\n");
}

async function aggregateTenantMetricsInTx(tx: SqlClient, ctx: TenantContext): Promise<Record<string, number>> {
  if (ctx.orgType === "VENDOR") {
    const res = await tx.query<{
      recipes_count: string;
      menus_count: string;
      invoices_count: string;
      billed_inr: string;
      wastage_loss_inr: string;
      redeemed_qr_count: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM erp_catalog.recipes WHERE tenant_id = $1 AND is_active = true)::text AS recipes_count,
         (SELECT COUNT(*) FROM erp_menu.company_menus WHERE tenant_id = $1)::text AS menus_count,
         (SELECT COUNT(*) FROM erp_ops_fin.client_invoices WHERE tenant_id = $1)::text AS invoices_count,
         (SELECT COALESCE(SUM(total_invoice_amt), 0) FROM erp_ops_fin.client_invoices WHERE tenant_id = $1)::text AS billed_inr,
         (SELECT COALESCE(SUM(cost_loss_inr), 0) FROM erp_ops_fin.wastage_logs WHERE tenant_id = $1)::text AS wastage_loss_inr,
         (SELECT COUNT(*) FROM client_meal.qr_coupons WHERE vendor_org_id = $1 AND redeemed_at IS NOT NULL)::text AS redeemed_qr_count`,
      [ctx.tenantId]
    );
    const r = res.rows[0];
    return {
      activeRecipesCount: Number(r.recipes_count),
      companyMenusCount: Number(r.menus_count),
      clientInvoicesCount: Number(r.invoices_count),
      totalBilledRevenueInr: Number(r.billed_inr),
      totalWastageLossInr: Number(r.wastage_loss_inr),
      redeemedQrCouponsCount: Number(r.redeemed_qr_count),
    };
  }

  if (ctx.orgType === "CLIENT") {
    // Blind-cost isolation: NEVER joins vendor supplier prices or ingredient purchase rates
    const res = await tx.query<{
      active_employees: string;
      published_menus: string;
      total_orders: string;
      redeemed_orders: string;
      gross_spend_inr: string;
      subsidy_inr: string;
      copay_inr: string;
      avg_rating: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM client_meal.client_employees WHERE tenant_id = $1 AND lifecycle_status = 'ACTIVE')::text AS active_employees,
         (SELECT COUNT(*) FROM erp_menu.company_menus WHERE client_org_id = $1 AND workflow_status = 'PUBLISHED')::text AS published_menus,
         (SELECT COUNT(*) FROM client_meal.meal_orders WHERE tenant_id = $1 AND order_status <> 'CANCELLED')::text AS total_orders,
         (SELECT COUNT(*) FROM client_meal.meal_orders WHERE tenant_id = $1 AND order_status = 'REDEEMED')::text AS redeemed_orders,
         (SELECT COALESCE(SUM(gross_amount), 0) FROM client_meal.meal_orders WHERE tenant_id = $1 AND order_status <> 'CANCELLED')::text AS gross_spend_inr,
         (SELECT COALESCE(SUM(subsidy_amount), 0) FROM client_meal.meal_orders WHERE tenant_id = $1 AND order_status <> 'CANCELLED')::text AS subsidy_inr,
         (SELECT COALESCE(SUM(copay_amount), 0) FROM client_meal.meal_orders WHERE tenant_id = $1 AND order_status <> 'CANCELLED')::text AS copay_inr,
         (SELECT COALESCE(ROUND(AVG(rating), 2), 0) FROM client_meal.meal_feedback WHERE tenant_id = $1)::text AS avg_rating`,
      [ctx.tenantId]
    );
    const r = res.rows[0];
    return {
      activeEmployeesCount: Number(r.active_employees),
      publishedMenusCount: Number(r.published_menus),
      totalOrdersCount: Number(r.total_orders),
      redeemedOrdersCount: Number(r.redeemed_orders),
      totalGrossSpendInr: Number(r.gross_spend_inr),
      totalSubsidyInr: Number(r.subsidy_inr),
      totalCopayInr: Number(r.copay_inr),
      avgMealFeedbackRating: Number(r.avg_rating),
    };
  }

  // PLATFORM_OPERATOR: Strictly excludes `hrms_restricted` salary/bank/PAN columns
  const res = await tx.query<{
    active_employees: string;
    work_items_open: string;
    p1_incidents: string;
    active_projects: string;
    hours_logged: string;
    allocated_assets: string;
    open_risks: string;
    prod_deploys: string;
    rollbacks: string;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM hrms.employees WHERE tenant_id = $1 AND employment_status = 'ACTIVE')::text AS active_employees,
       (SELECT COUNT(*) FROM core_work.work_items WHERE tenant_id = $1 AND status <> 'CLOSED')::text AS work_items_open,
       (SELECT COUNT(*) FROM core_work.work_items WHERE tenant_id = $1 AND work_type = 'INCIDENT' AND priority = 1)::text AS p1_incidents,
       (SELECT COUNT(*) FROM projects.projects WHERE tenant_id = $1 AND status = 'ACTIVE')::text AS active_projects,
       (SELECT COALESCE(SUM(hours_logged), 0) FROM projects.timesheets WHERE tenant_id = $1)::text AS hours_logged,
       (SELECT COUNT(*) FROM itam_grc.assets WHERE tenant_id = $1 AND lifecycle_status = 'ALLOCATED')::text AS allocated_assets,
       (SELECT COUNT(*) FROM itam_grc.risks_controls WHERE tenant_id = $1 AND status = 'OPEN')::text AS open_risks,
       (SELECT COUNT(*) FROM devops.deployments WHERE tenant_id = $1 AND environment = 'production' AND deploy_status = 'DEPLOYED')::text AS prod_deploys,
       (SELECT COUNT(*) FROM devops.deployments WHERE tenant_id = $1 AND deploy_status = 'ROLLED_BACK')::text AS rollbacks`,
    [ctx.tenantId]
  );
  const r = res.rows[0];
  return {
    activeHeadcount: Number(r.active_employees),
    openWorkItemsCount: Number(r.work_items_open),
    p1IncidentsCount: Number(r.p1_incidents),
    activeProjectsCount: Number(r.active_projects),
    totalProjectHoursLogged: Number(r.hours_logged),
    allocatedAssetsCount: Number(r.allocated_assets),
    openComplianceRisksCount: Number(r.open_risks),
    prodDeploymentsCount: Number(r.prod_deploys),
    rollbacksCount: Number(r.rollbacks),
  };
}

export async function computeAndStoreKpiSnapshot(ctx: TenantContext, snapshotDate?: string) {
  authorize(ctx, "analytics.bi:read", { tenantId: ctx.tenantId });
  const dateStr = snapshotDate ?? new Date().toISOString().slice(0, 10);

  return withTenantTx(ctx, async (tx) => {
    const metrics = await aggregateTenantMetricsInTx(tx, ctx);
    const id = uuidv7();
    await tx.query(
      `INSERT INTO analytics.kpi_snapshots (
         id, tenant_id, snapshot_date, org_type, domain_metrics_json, computed_by
       ) VALUES ($1, $2, $3::date, $4, $5::jsonb, $6)
       ON CONFLICT (tenant_id, snapshot_date, org_type) DO UPDATE SET
         domain_metrics_json = EXCLUDED.domain_metrics_json,
         computed_by = EXCLUDED.computed_by,
         computed_at = now()`,
      [id, ctx.tenantId, dateStr, ctx.orgType, JSON.stringify(metrics), ctx.userId]
    );
    return { snapshotDate: dateStr, orgType: ctx.orgType, metrics };
  });
}

export async function queryExecutiveBiDashboard(ctx: TenantContext, statementTimeoutMs = 5000) {
  authorize(ctx, "analytics.bi:read", { tenantId: ctx.tenantId });

  return withAnalyticsReadTx(
    ctx,
    async (tx) => {
      const liveMetrics = await aggregateTenantMetricsInTx(tx, ctx);
      const historyRes = await tx.query<{
        snapshot_date: string;
        org_type: string;
        domain_metrics_json: Record<string, number>;
        computed_at: string;
      }>(
        `SELECT snapshot_date::text, org_type, domain_metrics_json, computed_at::text
         FROM analytics.kpi_snapshots
         ORDER BY snapshot_date DESC LIMIT 30`
      );
      const recentReports = await tx.query(
        `SELECT id, report_type, output_format, status, row_count, artifact_checksum, created_at
         FROM analytics.report_jobs
         ORDER BY created_at DESC LIMIT 20`
      );
      return {
        orgType: ctx.orgType,
        readReplicaIsolated: true,
        liveMetrics,
        snapshots: historyRes.rows,
        recentReports: recentReports.rows,
      };
    },
    statementTimeoutMs
  );
}

export const GenerateReportSchema = z.object({
  reportType: z.enum(["VENDOR_BILLING_GST", "CLIENT_CONSUMPTION_SUBSIDY", "WORKPLACE_SLA_DORA", "EXECUTIVE_PACK"]),
  outputFormat: z.enum(["JSON", "CSV", "XLSX_SPEC"]).default("CSV"),
  filters: z.record(z.string(), z.unknown()).default({}),
});

export async function generateAsyncReportJob(
  ctx: TenantContext,
  rawInput: z.input<typeof GenerateReportSchema>
) {
  authorize(ctx, "analytics.report:export", { tenantId: ctx.tenantId });
  const input = GenerateReportSchema.parse(rawInput);

  if (input.reportType === "VENDOR_BILLING_GST" && ctx.orgType === "CLIENT") {
    throw new ForbiddenError("Client organizations cannot export vendor tax/supplier billing ledgers.");
  }
  if (input.reportType === "WORKPLACE_SLA_DORA" && ctx.orgType !== "PLATFORM_OPERATOR") {
    throw new ForbiddenError("Internal workplace SLA/DORA reports require Platform Operator context.");
  }

  // Stage 1: Execute heavy BI extraction inside read-only statement-timeout guarded tx
  const extracted = await withAnalyticsReadTx(ctx, async (tx) => {
    if (input.reportType === "VENDOR_BILLING_GST") {
      const q = await tx.query<{
        invoice_number: string;
        period_start: string;
        period_end: string;
        taxable_amount: string;
        total_invoice_amt: string;
        recon_status: string;
      }>(
        `SELECT invoice_number, period_start::text, period_end::text, taxable_amount::text, total_invoice_amt::text, recon_status
         FROM erp_ops_fin.client_invoices ORDER BY created_at DESC LIMIT 500`
      );
      return {
        headers: ["invoice_number", "period_start", "period_end", "taxable_amount", "total_invoice_amt", "recon_status"],
        rows: q.rows.map((r) => [
          r.invoice_number,
          r.period_start,
          r.period_end,
          r.taxable_amount,
          r.total_invoice_amt,
          r.recon_status,
        ]),
      };
    }

    if (input.reportType === "CLIENT_CONSUMPTION_SUBSIDY") {
      const q = await tx.query<{
        service_date: string;
        order_kind: string;
        gross_amount: string;
        subsidy_amount: string;
        copay_amount: string;
        order_status: string;
      }>(
        `SELECT service_date::text, order_kind, gross_amount::text, subsidy_amount::text, copay_amount::text, order_status
         FROM client_meal.meal_orders WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 500`,
        [ctx.tenantId]
      );
      return {
        headers: ["service_date", "order_kind", "gross_amount", "subsidy_amount", "copay_amount", "order_status"],
        rows: q.rows.map((r) => [
          r.service_date,
          r.order_kind,
          r.gross_amount,
          r.subsidy_amount,
          r.copay_amount,
          r.order_status,
        ]),
      };
    }

    if (input.reportType === "WORKPLACE_SLA_DORA") {
      const q = await tx.query<{
        ticket_number: string;
        work_type: string;
        title: string;
        status: string;
        priority: number;
      }>(
        `SELECT ticket_number, work_type, title, status, priority
         FROM core_work.work_items ORDER BY created_at DESC LIMIT 500`
      );
      return {
        headers: ["ticket_number", "work_type", "title", "status", "priority"],
        rows: q.rows.map((r) => [r.ticket_number, r.work_type, r.title, r.status, r.priority]),
      };
    }

    // EXECUTIVE_PACK
    const metrics = await aggregateTenantMetricsInTx(tx, ctx);
    return {
      headers: ["metric_key", "metric_value"],
      rows: Object.entries(metrics).map(([k, v]) => [k, v]),
    };
  });

  const payloadText =
    input.outputFormat === "CSV"
      ? toSafeCsv(extracted.headers, extracted.rows)
      : JSON.stringify({ headers: extracted.headers, rows: extracted.rows });
  const checksum = sha256Hex(payloadText);

  // Stage 2: Persist completed report job & emit outbox notification event
  return withTenantTx(ctx, async (tx) => {
    const jobId = uuidv7();
    await tx.query(
      `INSERT INTO analytics.report_jobs (
         id, tenant_id, report_type, output_format, status, filters_json,
         row_count, artifact_checksum, preview_payload, requested_by, completed_at
       ) VALUES ($1, $2, $3, $4, 'COMPLETED', $5::jsonb, $6, $7, $8, $9, now())`,
      [
        jobId,
        ctx.tenantId,
        input.reportType,
        input.outputFormat,
        JSON.stringify(input.filters),
        extracted.rows.length,
        checksum,
        payloadText.slice(0, 8000),
        ctx.userId,
      ]
    );

    await enqueueOutboxEventInTx(tx, {
      tenantId: ctx.tenantId,
      eventType: "analytics.report_ready",
      aggregateType: "report_job",
      aggregateId: jobId,
      payload: { reportType: input.reportType, outputFormat: input.outputFormat, checksum },
      idempotencyKey: `anlrpt:${jobId}`,
    });

    return {
      jobId,
      reportType: input.reportType,
      outputFormat: input.outputFormat,
      status: "COMPLETED" as const,
      rowCount: extracted.rows.length,
      artifactChecksum: checksum,
      previewPayload: payloadText,
    };
  });
}
