import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { handler } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { collectMetrics } from "@/lib/ops/metrics";

/**
 * Prometheus scrape endpoint.
 * Auth: `Authorization: Bearer $METRICS_TOKEN` when METRICS_TOKEN is set
 * (intended for a scrape agent), otherwise a PLATFORM_ADMIN session.
 */
function bearerMatches(req: NextRequest): boolean {
  const token = process.env.METRICS_TOKEN?.trim();
  if (!token) return false;
  const header = req.headers.get("authorization") ?? "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!supplied) return false;
  // Constant-time compare over fixed-length digests.
  const a = createHash("sha256").update(supplied).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}

export const GET = handler(async ({ req }) => {
  if (!bearerMatches(req)) {
    const ctx = await requireAuth();
    await requirePlatformRole(ctx, ["PLATFORM_ADMIN"]);
  }
  const body = await collectMetrics();
  return new NextResponse(body, {
    status: 200,
    headers: {
      "content-type": "text/plain; version=0.0.4; charset=utf-8",
      "cache-control": "no-store",
    },
  });
});
