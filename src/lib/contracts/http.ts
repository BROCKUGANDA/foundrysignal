import { NextRequest, NextResponse } from "next/server";
import { ok, fail, ApiResponse } from "./api";
import { randomUUID } from "crypto";
import { resolveSession } from "@/lib/auth/session";
import { clientIp } from "@/lib/auth/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import { ZodError } from "zod";
import { resolveApiKey, reserveApiUsage, completeApiUsage, type ApiKeyContext } from "@/lib/api/auth";

export interface HandlerCtx {
  requestId: string;
  req: NextRequest;
}

function withHeaders(res: NextResponse, requestId: string): NextResponse {
  res.headers.set("x-request-id", requestId);
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  return res;
}

/** Client-supplied x-request-id is only honored when it is a sane token;
 * anything else (newline-bearing, overlong, empty) is replaced so callers
 * cannot poison log correlation or the response header. */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
function resolveRequestId(req: NextRequest): string {
  const supplied = req.headers.get("x-request-id");
  if (supplied && REQUEST_ID_PATTERN.test(supplied)) return supplied;
  return randomUUID();
}

/** Bodies over this cap are rejected before any route logic runs. */
const MAX_CONTENT_LENGTH = 256_000;

/**
 * Postgres-backed, shared per-user rate limit for mutating (non-GET)
 * requests — 60 requests per 60 seconds per key, keyed on the session user
 * id with a client-IP fallback for anonymous callers. The billing webhook
 * is excluded (it carries no session and has its own per-IP throttle).
 * Buckets live in the RateLimitBucket table (see src/lib/rate-limit.ts), so
 * the limit holds across processes and restarts.
 */
const RATE_LIMIT_MAX = 60;
const RATE_LIMIT_WINDOW_MS = 60_000;
const WEBHOOK_PATH = "/api/v1/billing/webhook";

async function checkRateLimit(key: string): Promise<void> {
  const { allowed } = await rateLimit({
    key: `write:${key}`,
    limit: RATE_LIMIT_MAX,
    windowMs: RATE_LIMIT_WINDOW_MS,
  });
  if (!allowed) {
    throw new ApiHttpError("RATE_LIMITED", "Too many requests. Try again later.", true);
  }
}

/**
 * CSRF defense-in-depth (layer 2, on top of SameSite=Lax): mutating requests
 * that carry an Origin header must match the deployment's host. Browser
 * same-origin POSTs always send Origin; cross-origin attackers cannot spoof
 * it. Server-to-server calls (e.g. the billing webhook) send no Origin and
 * pass through. A Sec-Fetch-Site of cross-site is also rejected.
 */
function configuredPublicHosts(): string[] {
  const raw = [
    process.env.APP_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.NEXTAUTH_URL,
    ...(process.env.ALLOWED_ORIGINS ?? "").split(","),
  ];
  const hosts: string[] = [];
  for (const value of raw) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    try {
      hosts.push(new URL(trimmed).host.toLowerCase());
    } catch {
      // ignore malformed configuration entries
    }
  }
  return hosts;
}

function verifyMutationOrigin(req: NextRequest): void {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
  const host = req.headers.get("host")?.toLowerCase();
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");

  if (fetchSite === "cross-site") {
    throw new ApiHttpError("FORBIDDEN", "Cross-site request rejected.", false);
  }
  if (origin && host) {
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = null;
    }
    // Behind Cloudflare/Render the Host header may be the provider hostname
    // while browsers send the configured custom-domain Origin. Accept the
    // deployment's configured public hosts in addition to the request host.
    if (!originHost || (originHost !== host && !configuredPublicHosts().includes(originHost))) {
      throw new ApiHttpError("FORBIDDEN", "Origin does not match request host.", false);
    }
  }
}

/**
 * Wraps a route handler: assigns request ID, catches errors into the
 * envelope, sets security headers. Domain errors are thrown as ApiHttpError.
 * Handlers may either return { payload, status } (JSON envelope) or a raw
 * NextResponse (passthrough — used for file downloads), which still gets
 * security headers, the request ID, and error handling.
 */
/**
 * Developer-API flavor of `handler`: the same envelope, request id, body cap,
 * origin check and error taxonomy, but callers authenticate with an
 * `x-api-key` header instead of a session cookie. Domain code receives an
 * ApiKeyContext (workspace-scoped) so it can enforce tenant isolation and
 * plan quotas exactly like a signed-in user. Every request is metered into
 * ApiUsage after the response status is known.
 */
export function apiHandler(
  fn: (ctx: HandlerCtx & { api: ApiKeyContext }) => Promise<{ payload: ApiResponse<unknown>; status?: number } | NextResponse>
) {
  return async (req: NextRequest): Promise<NextResponse> => {
    const requestId = resolveRequestId(req);
    let api: ApiKeyContext | null = null;
    let usageId: string | null = null;
    try {
      const contentLength = Number(req.headers.get("content-length") ?? "0");
      if (Number.isFinite(contentLength) && contentLength > MAX_CONTENT_LENGTH) {
        throw new ApiHttpError("PAYLOAD_TOO_LARGE", "Request body exceeds the 256 KB limit.", false);
      }
      api = await resolveApiKey(req.headers.get("x-api-key"));
      const reservation = await reserveApiUsage(api, req.nextUrl.pathname);
      usageId = reservation.usageId;
      verifyMutationOrigin(req);
      const result = await fn({ requestId, req, api });
      const response = result instanceof NextResponse
        ? withHeaders(result, requestId)
        : withHeaders(NextResponse.json(result.payload, { status: result.status ?? 200 }), requestId);
      await completeApiUsage(reservation.usageId, response.status);
      usageId = null;
      return response;
    } catch (err) {
      const mapped =
        err instanceof ApiHttpError
          ? err
          : err instanceof ZodError
            ? new ApiHttpError("VALIDATION_FAILED", err.issues[0] ? `${err.issues[0].path.join(".") || "body"}: ${err.issues[0].message}` : "Request validation failed.", false)
            : null;
      if (!mapped) {
        console.error(JSON.stringify({ level: "error", requestId, path: req.nextUrl.pathname, message: String(err) }));
      }
      const { payload, status } = mapped
        ? fail(mapped.code, mapped.message, requestId, { retryable: mapped.retryable, details: mapped.details })
        : fail("INTERNAL", "An unexpected error occurred.", requestId);
      // Scope/handler rejections already have a reserved usage row; update its
      // final status. A quota rejection happens before reservation, so it
      // writes nothing.
      if (usageId) await completeApiUsage(usageId, status);
      return withHeaders(NextResponse.json(payload, { status }), requestId);
    }
  };
}

export function handler(fn: (ctx: HandlerCtx) => Promise<{ payload: ApiResponse<unknown>; status?: number } | NextResponse>) {
  return async (req: NextRequest): Promise<NextResponse> => {
    const requestId = resolveRequestId(req);
    try {
      // Reject oversized bodies before any route logic runs. Only the
      // declared Content-Length is inspected; chunked bodies without a
      // length still reach the route (they are bounded by the platform's
      // own limits).
      const contentLength = Number(req.headers.get("content-length") ?? "0");
      if (Number.isFinite(contentLength) && contentLength > MAX_CONTENT_LENGTH) {
        throw new ApiHttpError("PAYLOAD_TOO_LARGE", "Request body exceeds the 256 KB limit.", false);
      }

      // Per-user throttle for mutating requests (Postgres-backed, shared
      // across processes; see rate-limit.ts for the fail-open policy).
      if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS"
          && req.nextUrl.pathname !== WEBHOOK_PATH) {
        const session = await resolveSession();
        await checkRateLimit(session?.userId ?? clientIp(req));
      }

      verifyMutationOrigin(req);
      const result = await fn({ requestId, req });
      if (result instanceof NextResponse) {
        return withHeaders(result, requestId);
      }
      return withHeaders(NextResponse.json(result.payload, { status: result.status ?? 200 }), requestId);
    } catch (err) {
      if (err instanceof ApiHttpError) {
        const { payload, status } = fail(err.code, err.message, requestId, {
          retryable: err.retryable,
          details: err.details,
        });
        return withHeaders(NextResponse.json(payload, { status }), requestId);
      }
      // Zod failures from `Schema.parse()` at service boundaries are caller
      // errors, not server faults: map them to the same 422 envelope that
      // explicit VALIDATION_FAILED throws produce instead of a generic 500.
      if (err instanceof ZodError) {
        const issue = err.issues[0];
        const message = issue
          ? `${issue.path.join(".") || "body"}: ${issue.message}`
          : "Request validation failed.";
        const { payload, status } = fail("VALIDATION_FAILED", message, requestId, { retryable: false });
        return withHeaders(NextResponse.json(payload, { status }), requestId);
      }
      console.error(
        JSON.stringify({ level: "error", requestId, path: req.nextUrl.pathname, message: String(err) })
      );
      const { payload, status } = fail("INTERNAL", "An unexpected error occurred.", requestId);
      return withHeaders(NextResponse.json(payload, { status }), requestId);
    }
  };
}

export class ApiHttpError extends Error {
  constructor(
    public code: Parameters<typeof fail>[0],
    message: string,
    public retryable = false,
    public details?: Record<string, unknown>
  ) {
    super(message);
  }
}

export { ok, fail };
