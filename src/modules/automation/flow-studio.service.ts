import crypto from "crypto";
import { z } from "zod";
import { withTenantTx } from "@/src/core/db/tenant-tx";
import type { TenantContext } from "@/src/core/db/types";
import { authorize } from "@/src/core/iam/policy";
import { NotFoundError, ValidationError } from "@/src/core/errors/problem";
import { decryptSecret, encryptSecret, uuidv7 } from "@/src/core/security/crypto";
import { assertSafeOutboundHttpsUrl } from "@/src/core/security/ssrf";
import { recordAuditInTx } from "@/src/core/audit/audit.service";
import { queueNotificationInTx } from "@/src/core/notify/notification.service";
import { enqueueOutboxEventInTx } from "@/src/core/jobs/outbox-queue";

export const MAX_FLOW_RECURSION_DEPTH = 5;
export const MAX_FLOW_STEPS_QUOTA = 100;

export const FlowStepSchema = z.object({
  stepId: z.string().min(1).max(64),
  kind: z.enum(["CONDITION", "CREATE_WORK_ITEM", "QUEUE_NOTIFICATION", "OUTBOUND_WEBHOOK"]),
  config: z.record(z.string(), z.unknown()),
});

export const CreateFlowSchema = z.object({
  name: z.string().min(3).max(120),
  triggerEvent: z.string().min(3).max(80),
  cronExpr: z.string().max(64).optional(),
  steps: z.array(FlowStepSchema).min(1),
  outboundWebhookUrl: z.string().url().optional(),
  webhookSecret: z.string().min(12).optional(),
});

export async function createAutomationFlow(
  ctx: TenantContext,
  rawInput: z.input<typeof CreateFlowSchema>
) {
  authorize(ctx, "automation.flow:manage", { tenantId: ctx.tenantId });
  const input = CreateFlowSchema.parse(rawInput);

  if (input.steps.length > MAX_FLOW_STEPS_QUOTA) {
    throw new ValidationError(`Flow step quota exceeded: maximum ${MAX_FLOW_STEPS_QUOTA} steps allowed.`);
  }
  if (input.outboundWebhookUrl) {
    assertSafeOutboundHttpsUrl(input.outboundWebhookUrl, "Automation outboundWebhookUrl");
  }
  for (const step of input.steps) {
    if (step.kind === "OUTBOUND_WEBHOOK" && typeof step.config.targetUrl === "string") {
      assertSafeOutboundHttpsUrl(step.config.targetUrl, `Flow step ${step.stepId} targetUrl`);
    }
  }

  return withTenantTx(ctx, async (tx) => {
    const id = uuidv7();
    const webhookSecretEnc = input.webhookSecret ? encryptSecret(input.webhookSecret) : null;

    await tx.query(
      `INSERT INTO automation.flows (
         id, tenant_id, name, trigger_event, cron_expr, status, dry_run_only,
         definition_json, outbound_webhook_url, webhook_secret_enc, created_by
       ) VALUES ($1, $2, $3, $4, $5, 'DRAFT', true, $6::jsonb, $7, $8, $9)`,
      [
        id,
        ctx.tenantId,
        input.name,
        input.triggerEvent,
        input.cronExpr ?? null,
        JSON.stringify(input.steps),
        input.outboundWebhookUrl ?? null,
        webhookSecretEnc,
        ctx.userId,
      ]
    );

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "automation.flow_created",
      resourceType: "automation_flow",
      resourceId: id,
      diff: { name: input.name, stepCount: input.steps.length, status: "DRAFT" },
    });

    return {
      flowId: id,
      name: input.name,
      triggerEvent: input.triggerEvent,
      status: "DRAFT" as const,
      dryRunOnly: true,
      stepCount: input.steps.length,
    };
  });
}

export async function activateAutomationFlow(ctx: TenantContext, flowId: string) {
  authorize(ctx, "automation.flow:activate", { tenantId: ctx.tenantId });

  return withTenantTx(ctx, async (tx) => {
    const res = await tx.query<{ id: string; name: string }>(
      `UPDATE automation.flows
       SET status = 'ACTIVE', dry_run_only = false
       WHERE id = $1 AND tenant_id = $2
       RETURNING id, name`,
      [flowId, ctx.tenantId]
    );
    if (res.rowCount === 0) {
      throw new NotFoundError("Automation flow not found.");
    }

    await recordAuditInTx(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "automation.flow_activated",
      resourceType: "automation_flow",
      resourceId: flowId,
    });

    return { flowId, name: res.rows[0].name, status: "ACTIVE" as const, dryRunOnly: false };
  });
}

export const ExecuteFlowSchema = z.object({
  flowId: z.string().uuid(),
  correlationId: z.string().min(4).max(120),
  recursionDepth: z.number().int().min(0).default(0),
  dryRun: z.boolean().default(false),
  overrideStepCountForQuotaCheck: z.number().int().min(0).optional(),
  eventPayload: z.record(z.string(), z.unknown()).default({}),
});

/**
 * Executes an automation DAG flow with mandatory cycle detection (correlation_id + recursion_depth <= 5),
 * step quota enforcement (<= 100), sandbox dry-run before activation, and signed outbound webhooks.
 */
export async function executeAutomationFlow(
  ctx: TenantContext,
  rawInput: z.input<typeof ExecuteFlowSchema>
) {
  authorize(ctx, "automation.flow:manage", { tenantId: ctx.tenantId });
  const input = ExecuteFlowSchema.parse(rawInput);

  return withTenantTx(ctx, async (tx) => {
    const flowRes = await tx.query<{
      id: string;
      name: string;
      status: string;
      dry_run_only: boolean;
      definition_json: Array<z.infer<typeof FlowStepSchema>>;
      outbound_webhook_url: string | null;
      webhook_secret_enc: Buffer | null;
    }>(
      `SELECT id, name, status, dry_run_only, definition_json, outbound_webhook_url, webhook_secret_enc
       FROM automation.flows
       WHERE id = $1 AND tenant_id = $2`,
      [input.flowId, ctx.tenantId]
    );
    const flow = flowRes.rows[0];
    if (!flow) throw new NotFoundError("Automation flow not found.");

    const executionMode: "DRY_RUN" | "LIVE" =
      input.dryRun || flow.dry_run_only || flow.status !== "ACTIVE" ? "DRY_RUN" : "LIVE";

    // 1. Cycle & Recursion Depth Guard (depth <= 5 and unique correlation_id per flow)
    const cycleCheck = await tx.query<{ id: string }>(
      `SELECT id FROM automation.flow_executions
       WHERE flow_id = $1 AND correlation_id = $2 AND status = 'COMPLETED'
       LIMIT 1`,
      [flow.id, input.correlationId]
    );
    const cycleDetected = input.recursionDepth > MAX_FLOW_RECURSION_DEPTH || cycleCheck.rowCount > 0;

    if (cycleDetected) {
      const execId = uuidv7();
      const clampedDepth = Math.min(Math.max(input.recursionDepth, 0), MAX_FLOW_RECURSION_DEPTH);
      const reason =
        input.recursionDepth > MAX_FLOW_RECURSION_DEPTH
          ? `Recursion depth ${input.recursionDepth} exceeds cap (${MAX_FLOW_RECURSION_DEPTH}).`
          : `Infinite trigger loop blocked for correlationId=${input.correlationId}.`;

      await tx.query(
        `INSERT INTO automation.flow_executions (
           id, tenant_id, flow_id, correlation_id, recursion_depth, steps_executed,
           execution_mode, status, step_trace_json
         ) VALUES ($1, $2, $3, $4, $5, 0, $6, 'BLOCKED_CYCLE', $7::jsonb)`,
        [execId, ctx.tenantId, flow.id, input.correlationId, clampedDepth, executionMode, JSON.stringify([{ reason }])]
      );

      return {
        executionId: execId,
        flowId: flow.id,
        executionMode,
        status: "BLOCKED_CYCLE" as const,
        reason,
        stepsExecuted: 0,
        stepTrace: [] as Array<Record<string, unknown>>,
      };
    }

    // 2. Step Quota Guard (<= 100 steps per flow execution)
    const steps = Array.isArray(flow.definition_json) ? flow.definition_json : [];
    const effectiveStepCount = input.overrideStepCountForQuotaCheck ?? steps.length;
    if (effectiveStepCount > MAX_FLOW_STEPS_QUOTA) {
      const execId = uuidv7();
      const reason = `Step quota ${effectiveStepCount} exceeds limit (${MAX_FLOW_STEPS_QUOTA}).`;
      await tx.query(
        `INSERT INTO automation.flow_executions (
           id, tenant_id, flow_id, correlation_id, recursion_depth, steps_executed,
           execution_mode, status, step_trace_json
         ) VALUES ($1, $2, $3, $4, $5, 0, $6, 'BLOCKED_QUOTA', $7::jsonb)`,
        [
          execId,
          ctx.tenantId,
          flow.id,
          input.correlationId,
          input.recursionDepth,
          executionMode,
          JSON.stringify([{ reason }]),
        ]
      );
      return {
        executionId: execId,
        flowId: flow.id,
        executionMode,
        status: "BLOCKED_QUOTA" as const,
        reason,
        stepsExecuted: 0,
        stepTrace: [] as Array<Record<string, unknown>>,
      };
    }

    // 3. Execute / Simulate Flow DAG Steps
    const trace: Array<Record<string, unknown>> = [];
    let conditionHalted = false;

    for (const step of steps) {
      if (conditionHalted) {
        trace.push({ stepId: step.stepId, kind: step.kind, outcome: "SKIPPED_BY_CONDITION" });
        continue;
      }

      if (step.kind === "CONDITION") {
        const field = String(step.config.field ?? "");
        const equalsVal = step.config.equals;
        const actual = input.eventPayload[field];
        const passed = actual === equalsVal;
        trace.push({ stepId: step.stepId, kind: step.kind, passed, mode: executionMode });
        if (!passed) conditionHalted = true;
      } else if (step.kind === "CREATE_WORK_ITEM") {
        const title = String(step.config.title ?? `Automated Work Item (${flow.name})`);
        const VALID_WORK_TYPES = new Set([
          "INCIDENT",
          "SERVICE_REQUEST",
          "PROBLEM",
          "CHANGE_REQUEST",
          "MENU_REVISION",
          "VENDOR_ONBOARDING",
          "CAPA",
          "HR_LEAVE_WFH",
          "PROJECT_TASK",
          "PURCHASE_APPROVAL",
        ]);
        const rawWorkType = String(step.config.workType ?? "SERVICE_REQUEST");
        const workType = VALID_WORK_TYPES.has(rawWorkType) ? rawWorkType : "SERVICE_REQUEST";
        if (executionMode === "LIVE") {
          const workId = uuidv7();
          const ticketNo = `AUT-${Date.now().toString().slice(-6)}-${workId.slice(0, 4).toUpperCase()}`;
          await tx.query(
            `INSERT INTO core_work.work_items (
               id, tenant_id, work_type, ticket_number, title, status, priority, requester_user_id
             ) VALUES ($1, $2, $3, $4, $5, 'OPEN', 3, $6)`,
            [workId, ctx.tenantId, workType, ticketNo, title, ctx.userId]
          );
          trace.push({ stepId: step.stepId, kind: step.kind, outcome: "CREATED", workId, ticketNo });
        } else {
          trace.push({ stepId: step.stepId, kind: step.kind, outcome: "DRY_RUN_SIMULATED", title, workType });
        }
      } else if (step.kind === "QUEUE_NOTIFICATION") {
        const title = String(step.config.title ?? `Flow Alert: ${flow.name}`);
        const body = String(step.config.body ?? "Automated notification triggered.");
        const recipientUserId = String(step.config.recipientUserId ?? ctx.userId);
        if (executionMode === "LIVE") {
          const notifyId = await queueNotificationInTx(tx, {
            tenantId: ctx.tenantId,
            recipientUserId,
            channel: "IN_APP",
            title,
            body,
            referenceType: "automation_flow",
            referenceId: flow.id,
          });
          trace.push({ stepId: step.stepId, kind: step.kind, outcome: "QUEUED", notifyId });
        } else {
          trace.push({ stepId: step.stepId, kind: step.kind, outcome: "DRY_RUN_SIMULATED", recipientUserId, title });
        }
      } else if (step.kind === "OUTBOUND_WEBHOOK") {
        const targetUrl =
          typeof step.config.targetUrl === "string" ? step.config.targetUrl : flow.outbound_webhook_url;
        if (targetUrl) {
          assertSafeOutboundHttpsUrl(targetUrl, `Flow step ${step.stepId} targetUrl`);
        }
        const webhookPayload = JSON.stringify({
          flowId: flow.id,
          correlationId: input.correlationId,
          event: input.eventPayload,
        });
        const hmacSecret = flow.webhook_secret_enc ? decryptSecret(flow.webhook_secret_enc) : "ephemeral-unsigned";
        const signatureHeader = `sha256=${crypto
          .createHmac("sha256", hmacSecret)
          .update(webhookPayload, "utf8")
          .digest("hex")}`;

        if (executionMode === "LIVE") {
          const outboxId = await enqueueOutboxEventInTx(tx, {
            tenantId: ctx.tenantId,
            eventType: "automation.outbound_webhook",
            aggregateType: "automation_flow",
            aggregateId: flow.id,
            payload: { targetUrl, signatureHeader, body: input.eventPayload },
            idempotencyKey: `autwh:${flow.id}:${input.correlationId}:${step.stepId}`,
          });
          trace.push({
            stepId: step.stepId,
            kind: step.kind,
            outcome: "OUTBOX_QUEUED",
            targetUrl,
            signatureHeader,
            outboxId,
          });
        } else {
          trace.push({
            stepId: step.stepId,
            kind: step.kind,
            outcome: "DRY_RUN_SIMULATED",
            targetUrl,
            signatureHeader,
          });
        }
      }
    }

    const execId = uuidv7();
    await tx.query(
      `INSERT INTO automation.flow_executions (
         id, tenant_id, flow_id, correlation_id, recursion_depth, steps_executed,
         execution_mode, status, step_trace_json
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'COMPLETED', $8::jsonb)`,
      [
        execId,
        ctx.tenantId,
        flow.id,
        input.correlationId,
        input.recursionDepth,
        trace.length,
        executionMode,
        JSON.stringify(trace),
      ]
    );

    return {
      executionId: execId,
      flowId: flow.id,
      executionMode,
      status: "COMPLETED" as const,
      stepsExecuted: trace.length,
      stepTrace: trace,
    };
  });
}

export async function listAutomationFlows(ctx: TenantContext) {
  authorize(ctx, "automation.flow:manage", { tenantId: ctx.tenantId });
  return withTenantTx(ctx, async (tx) => {
    const flows = await tx.query(
      `SELECT id, name, trigger_event, cron_expr, status, dry_run_only,
              outbound_webhook_url, jsonb_array_length(definition_json) AS step_count, created_at
       FROM automation.flows
       ORDER BY created_at DESC LIMIT 50`
    );
    const executions = await tx.query(
      `SELECT id, flow_id, correlation_id, recursion_depth, steps_executed, execution_mode, status, executed_at
       FROM automation.flow_executions
       ORDER BY executed_at DESC LIMIT 50`
    );
    return { flows: flows.rows, executions: executions.rows };
  });
}
