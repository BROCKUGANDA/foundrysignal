import { ApiHttpError } from "@/lib/contracts/http";

/**
 * Resolves a validated redirect/return origin. The client-supplied Origin
 * header is never trusted on its own: it must match an allowlisted origin —
 * NEXT_PUBLIC_SITE_URL, any ALLOWED_ORIGINS entries, or the deployment origin.
 */
export function resolveAllowedOrigin(originHeader: string | null, requestOrigin: string): string {
  const allowed = new Set<string>(
    [
      process.env.NEXT_PUBLIC_SITE_URL,
      ...(process.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()),
      requestOrigin,
    ]
      .filter((v): v is string => !!v)
      .map((v) => v.replace(/\/+$/, ""))
  );
  if (originHeader) {
    const normalized = originHeader.replace(/\/+$/, "");
    if (!allowed.has(normalized)) {
      throw new ApiHttpError("FORBIDDEN", "Origin is not allowed for billing redirects.", false, { origin: originHeader });
    }
    return normalized;
  }
  return process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") ?? requestOrigin;
}
