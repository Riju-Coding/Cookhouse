import { ZodError } from "zod";
import { logger } from "@/src/core/observability/logger";

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  traceId: string;
  errors?: Array<{ field: string; message: string }>;
}

export class AppError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly type: string;
  public readonly exposeDetail: boolean;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    type?: string;
    exposeDetail?: boolean;
  }) {
    super(options.message);
    this.status = options.status;
    this.code = options.code;
    this.type = options.type ?? `https://inhousefm.dev/problems/${options.code.toLowerCase()}`;
    this.exposeDetail = options.exposeDetail ?? options.status < 500;
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Authentication is required.", code = "UNAUTHORIZED") {
    super({ status: 401, code, message });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You lack permission or scope for this action.", code = "FORBIDDEN") {
    super({ status: 403, code, message });
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Requested resource was not found.", code = "NOT_FOUND") {
    super({ status: 404, code, message });
  }
}

export class ConflictError extends AppError {
  constructor(message = "Operation conflicts with current resource state.", code = "CONFLICT") {
    super({ status: 409, code, message });
  }
}

export class ValidationError extends AppError {
  public readonly fieldErrors?: Array<{ field: string; message: string }>;
  constructor(message = "Validation failed.", fieldErrors?: Array<{ field: string; message: string }>) {
    super({ status: 400, code: "VALIDATION_ERROR", message });
    this.fieldErrors = fieldErrors;
  }
}

export class RateLimitError extends AppError {
  public readonly retryAfterSec: number;
  constructor(retryAfterSec = 60) {
    super({
      status: 429,
      code: "RATE_LIMITED",
      message: `Too many requests. Retry after ${retryAfterSec} seconds.`,
    });
    this.retryAfterSec = retryAfterSec;
  }
}

export function toProblemDetails(err: unknown, traceId: string): ProblemDetails {
  if (err instanceof ValidationError) {
    return {
      type: err.type,
      title: "Bad Request",
      status: 400,
      detail: err.message,
      code: err.code,
      traceId,
      ...(err.fieldErrors ? { errors: err.fieldErrors } : {}),
    };
  }

  if (err instanceof ZodError) {
    return {
      type: "https://inhousefm.dev/problems/validation_error",
      title: "Validation Failed",
      status: 400,
      detail: "One or more request parameters are invalid.",
      code: "VALIDATION_ERROR",
      traceId,
      errors: err.errors.map((e) => ({
        field: e.path.join(".") || "body",
        message: e.message,
      })),
    };
  }

  if (err instanceof AppError) {
    return {
      type: err.type,
      title: err.code,
      status: err.status,
      detail: err.exposeDetail ? err.message : "An internal error occurred.",
      code: err.code,
      traceId,
    };
  }

  // Never leak raw SQL/stack traces to clients
  logger.error("Unhandled internal server error", {
    traceId,
    meta: { errorName: err instanceof Error ? err.name : typeof err, message: err instanceof Error ? err.message : String(err) },
  });

  return {
    type: "https://inhousefm.dev/problems/internal_error",
    title: "Internal Server Error",
    status: 500,
    detail: "An unexpected internal error occurred. Reference the traceId with support.",
    code: "INTERNAL_ERROR",
    traceId,
  };
}
