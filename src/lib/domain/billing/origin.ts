import { ApiHttpError } from "@/lib/contracts/http";

function normalizeOrigin(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function isLocalHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1" || host === "0.0.0.0";
}

/**
 * Resolves a validated redirect/return origin. The client-supplied Origin
 * header is never trusted on its own: it must match an allowlisted origin —
 * NEXT_PUBLIC_SITE_URL, APP_URL, NEXT_PUBLIC_APP_URL, ALLOWED_ORIGINS, or the
 * deployment origin for local development.
 */
export function resolveAllowedOrigin(originHeader: string | null, requestOrigin: string): string {
  const configured = [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.APP_URL,
    ...(process.env.ALLOWED_ORIGINS ?? "").split(","),
  ]
    .map(normalizeOrigin)
    .filter((v): v is string => !!v);
  const request = normalizeOrigin(requestOrigin);
  const requestHostname = request ? new URL(request).hostname : null;
  const requestIsLocal = !!requestHostname && isLocalHost(requestHostname);
  // Same-origin requests are always allowed; behind a proxy the Host header may
  // be the provider hostname while browsers send the configured custom origin.
  const allowed = new Set<string>([...configured, ...(request ? [request] : [])]);
  const fallback = configured[0] ?? request;

  if (originHeader) {
    const normalized = normalizeOrigin(originHeader);
    if (normalized && !allowed.has(normalized) && requestIsLocal) {
      // Local dev servers often bind 0.0.0.0 while the browser sends localhost.
      const originHost = new URL(normalized).hostname;
      if (isLocalHost(originHost)) return normalized;
    }
    if (!normalized || !allowed.has(normalized)) {
      throw new ApiHttpError("FORBIDDEN", "Origin is not allowed for billing redirects.", false);
    }
    return normalized;
  }
  if (!fallback) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "No public site origin is configured for billing redirects.", false);
  }
  return fallback;
}
