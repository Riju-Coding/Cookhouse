import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  INHOUSE_DB_ENGINE: z.enum(["pg", "pglite"]).default("pglite"),
  INHOUSE_PGLITE_DIR: z.string().default(".data/inhousefm-pglite"),
  DATABASE_URL: z.string().optional(),
  DATABASE_MIGRATE_URL: z.string().optional(),
  INHOUSE_DB_SSL: z.enum(["auto", "true", "false"]).default("auto"),
  INHOUSE_DB_SSL_REJECT_UNAUTHORIZED: z
    .string()
    .transform((v) => v !== "false")
    .default("false"),
  // Max Postgres connections per server instance. Keep small (e.g. 5) on serverless hosts.
  INHOUSE_DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  // Cloud SQL Node.js connector (no IP allow-list): "project:region:instance"
  INHOUSE_CLOUDSQL_INSTANCE: z
    .string()
    .regex(/^[^:\s]+:[^:\s]+:[^:\s]+$/, "Use the instance connection name: project:region:instance")
    .optional(),
  INHOUSE_CLOUDSQL_IP_TYPE: z.enum(["PUBLIC", "PRIVATE", "PSC"]).default("PUBLIC"),
  // Service account key JSON (one line) with the Cloud SQL Client role; omit to use ADC.
  INHOUSE_CLOUDSQL_CREDENTIALS_JSON: z.string().optional(),
  REDIS_URL: z.string().optional(),
  // Vercel sends "Authorization: Bearer <CRON_SECRET>" to cron routes; unset = cron routes refuse.
  CRON_SECRET: z.string().optional(),
  ATTENDANCE_SMTP_PASS: z.string().optional(),
  NEXT_PUBLIC_DISABLE_FIRESTORE_MIRROR: z
    .string()
    .transform((v) => v === "true")
    .default("false"),
  INHOUSE_SESSION_SECRET: z
    .string()
    .min(32)
    .default("dev_only_replace_with_64_hex_chars_in_production_environment_0001"),
  INHOUSE_ENCRYPTION_KEY: z
    .string()
    .min(32)
    .default("dev_only_32_byte_base64_or_hex_key_replace_in_prod_000000000002"),
  INHOUSE_FIREBASE_BRIDGE_ENABLED: z
    .string()
    .transform((v) => v !== "false")
    .default("true"),
  INHOUSE_S3_ENDPOINT: z.string().optional(),
  INHOUSE_S3_REGION: z.string().default("ap-south-1"),
  INHOUSE_S3_BUCKET: z.string().default("inhousefm-vault-dev"),
  INHOUSE_S3_ACCESS_KEY: z.string().optional(),
  INHOUSE_S3_SECRET_KEY: z.string().optional(),
  INHOUSE_SMTP_HOST: z.string().optional(),
  INHOUSE_SMTP_PORT: z.coerce.number().int().positive().default(1025),
  // Login for the mail server (e.g. Gmail: the address and an app password).
  INHOUSE_SMTP_USER: z.string().optional(),
  INHOUSE_SMTP_PASS: z.string().optional(),
  // "Name <address>" or a bare address.
  INHOUSE_SMTP_FROM: z
    .string()
    .refine((v) => /^[^<>@\s]+@[^<>@\s]+$/.test(v) || /^[^<>]*<[^<>@\s]+@[^<>@\s]+>$/.test(v), "Use name@domain or Name <name@domain>")
    .default("no-reply@inhousefm.local"),
  // Public address of this app for links in emails. Optional on Vercel (derived from the deployment).
  INHOUSE_APP_URL: z.string().url().optional(),
});

export type AppEnv = z.infer<typeof EnvSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(overrides?: Record<string, string | undefined>): AppEnv {
  if (cachedEnv && !overrides) return cachedEnv;

  const raw = { ...process.env, ...(overrides ?? {}) };
  const parsed = EnvSchema.parse(raw);

  if (parsed.NODE_ENV === "production") {
    if (parsed.INHOUSE_SESSION_SECRET.startsWith("dev_only_")) {
      throw new Error("FATAL: INHOUSE_SESSION_SECRET must be set to a production secret.");
    }
    if (parsed.INHOUSE_ENCRYPTION_KEY.startsWith("dev_only_")) {
      throw new Error("FATAL: INHOUSE_ENCRYPTION_KEY must be set to a production KMS/key value.");
    }
    if (parsed.INHOUSE_DB_ENGINE === "pglite") {
      throw new Error("FATAL: INHOUSE_DB_ENGINE=pglite is forbidden in production.");
    }
    if (!parsed.DATABASE_URL) {
      throw new Error("FATAL: DATABASE_URL is required in production.");
    }
  }

  if (!overrides) cachedEnv = parsed;
  return parsed;
}

export function resetEnvCacheForTest(): void {
  cachedEnv = null;
}
