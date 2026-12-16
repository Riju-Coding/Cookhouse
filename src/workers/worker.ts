import { Worker } from "bullmq";
import IORedis from "ioredis";
import { getEnv } from "@/src/core/config/env";
import { logger } from "@/src/core/observability/logger";
import { relayPendingOutboxEvents } from "@/src/core/jobs/outbox-queue";

/**
 * Standalone Worker Process (`pnpm worker:start`).
 * Polls PostgreSQL transactional outbox and processes durable BullMQ queues cleanly.
 */
async function startWorker() {
  const env = getEnv();
  logger.info("Starting INhouseFM background worker", { meta: { dbEngine: env.INHOUSE_DB_ENGINE } });

  if (env.REDIS_URL) {
    const connection = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
    const worker = new Worker(
      "inhousefm-events",
      async (job) => {
        logger.info("Processing BullMQ job", {
          meta: { jobId: job.id, name: job.name },
        });
      },
      { connection: connection as any, concurrency: 10 }
    );

    worker.on("failed", (job, err) => {
      logger.error("BullMQ job moved toward DLQ", {
        meta: { jobId: job?.id, name: job?.name, err: err.message },
      });
    });
  }

  // Relay outbox loop
  const timer = setInterval(() => {
    relayPendingOutboxEvents().catch((err) => {
      logger.error("Outbox loop error", { meta: { error: err instanceof Error ? err.message : String(err) } });
    });
  }, 5000);

  const shutdown = () => {
    clearInterval(timer);
    logger.info("INhouseFM worker shutdown complete.");
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (require.main === module) {
  startWorker().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
