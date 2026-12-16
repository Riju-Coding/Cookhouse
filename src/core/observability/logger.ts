const REDACTED_KEYS = new Set([
  "password",
  "passwordhash",
  "token",
  "refreshtoken",
  "accesstoken",
  "secret",
  "secretkey",
  "webhooksecret",
  "apitoken",
  "pushtoken",
  "signedqrtoken",
  "mfasecret",
  "credential",
  "authorization",
  "cookie",
  "pan",
  "bankaccount",
  "monthlyctc",
  "salary",
  "apikey",
  "privatekey",
]);

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export type LogLevel = "info" | "warn" | "error" | "security";

export interface LogEntry {
  ts: string;
  level: LogLevel;
  msg: string;
  traceId?: string;
  tenantId?: string;
  userId?: string;
  meta?: Record<string, unknown>;
}

export const logger = {
  log(level: LogLevel, msg: string, context?: Omit<LogEntry, "ts" | "level" | "msg">) {
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level,
      msg,
      ...(context?.traceId ? { traceId: context.traceId } : {}),
      ...(context?.tenantId ? { tenantId: context.tenantId } : {}),
      ...(context?.userId ? { userId: context.userId } : {}),
      ...(context?.meta ? { meta: redactValue(context.meta) as Record<string, unknown> } : {}),
    };
    const serialized = JSON.stringify(entry);
    if (level === "error" || level === "security") {
      console.error(serialized);
    } else if (process.env.NODE_ENV !== "test") {
      console.info(serialized);
    }
  },
  info(msg: string, context?: Omit<LogEntry, "ts" | "level" | "msg">) {
    this.log("info", msg, context);
  },
  warn(msg: string, context?: Omit<LogEntry, "ts" | "level" | "msg">) {
    this.log("warn", msg, context);
  },
  error(msg: string, context?: Omit<LogEntry, "ts" | "level" | "msg">) {
    this.log("error", msg, context);
  },
  security(msg: string, context?: Omit<LogEntry, "ts" | "level" | "msg">) {
    this.log("security", msg, context);
  },
};
