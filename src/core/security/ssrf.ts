import { ValidationError } from "@/src/core/errors/problem";

/**
 * Shared SSRF guard for all external HTTPS webhook / integration endpoints
 * (DevOps provider URLs, Automation Flow Studio outbound webhooks).
 */
export function assertSafeOutboundHttpsUrl(rawUrl: string, label = "External URL"): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ValidationError(`${label} must be a valid URL.`);
  }

  if (parsed.protocol !== "https:") {
    throw new ValidationError(`${label} must enforce HTTPS.`);
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError(`${label} must not contain embedded URL credentials.`);
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost") ||
    host.startsWith("127.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.startsWith("169.254.") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:")
  ) {
    throw new ValidationError(`${label} resolves to a private, loopback, or metadata address blocked by SSRF policy.`);
  }

  const rfc172 = /^172\.(\d{1,3})\./.exec(host);
  if (rfc172) {
    const secondOctet = Number(rfc172[1]);
    if (secondOctet >= 16 && secondOctet <= 31) {
      throw new ValidationError(`${label} targets an internal RFC 1918 address blocked by SSRF policy.`);
    }
  }
}
