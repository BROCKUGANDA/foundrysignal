import { NextResponse } from "next/server";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { requireEntitlement } from "@/lib/domain/billing/entitlements";
import { exportAuditEvents, toCsv } from "@/lib/domain/admin/audit-export";

function parseDate(value: string | null, name: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ApiHttpError("VALIDATION_FAILED", `${name} must be an ISO date.`, false);
  }
  return date;
}

/**
 * Workspace-scoped compliance export (Team/Enterprise auditExports entitlement).
 * GET /api/v1/workspaces/{id}/audit/export?format=csv|json&since=ISO&until=ISO&limit=N
 */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Workspace id required.", false);
  if (id !== ctx.workspaceId) throw new ApiHttpError("FORBIDDEN", "Resource belongs to a different workspace.", false);
  requireWorkspaceRole(ctx, "ADMIN");
  await requireEntitlement(ctx, "auditExports", "Workspace audit export requires the Team plan.");

  const url = new URL(req.url);
  const format = url.searchParams.get("format") ?? "json";
  if (format !== "json" && format !== "csv") {
    throw new ApiHttpError("VALIDATION_FAILED", "format must be json or csv.", false);
  }
  const limitParam = url.searchParams.get("limit");
  const limit = limitParam ? Number(limitParam) : undefined;
  if (limitParam && (!Number.isInteger(limit) || (limit as number) < 1)) {
    throw new ApiHttpError("VALIDATION_FAILED", "limit must be a positive integer.", false);
  }

  const rows = await exportAuditEvents({
    workspaceId: ctx.workspaceId,
    since: parseDate(url.searchParams.get("since"), "since"),
    until: parseDate(url.searchParams.get("until"), "until"),
    limit,
  });

  if (format === "csv") {
    const stamp = new Date().toISOString().slice(0, 10);
    return new NextResponse(toCsv(rows), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="foundrysignal-workspace-audit-${stamp}.csv"`,
        "cache-control": "no-store",
      },
    });
  }
  return { payload: ok({ exportedAt: new Date().toISOString(), count: rows.length, rows }, requestId) };
});
