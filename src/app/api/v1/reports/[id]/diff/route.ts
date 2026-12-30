import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { requireEntitlement } from "@/lib/domain/billing/entitlements";
import { db } from "@/lib/db";
import { safeJsonParse } from "@/lib/contracts/guards";
import { diffReports, type ReportSnapshot } from "@/lib/domain/research/report-diff";

function toSnapshot(report: {
  id: string;
  createdAt: Date;
  title: string;
  validationStatus: string;
  sectionsJson: string;
  citationsJson: string;
}): ReportSnapshot {
  const sections = safeJsonParse<Array<{ id: string; heading: string; body: string }>>(report.sectionsJson, []);
  const citations = safeJsonParse<Record<string, { evidenceId?: unknown }>>(report.citationsJson, {});
  const citationIds = [...new Set(Object.values(citations).map((c) => String(c?.evidenceId ?? "")).filter(Boolean))].sort();
  return {
    id: report.id,
    createdAt: report.createdAt.toISOString(),
    title: report.title,
    validationStatus: report.validationStatus,
    sections: sections.map((s) => ({ id: s.id, heading: s.heading, body: s.body })),
    citationIds,
  };
}

/**
 * GET /api/v1/reports/{id}/diff?against={otherReportId}
 * Version comparison of two reports for the same venture, both in the
 * caller's workspace. Read-only.
 */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requireEntitlement(ctx, "comparativeResearch", "Comparative report diffing requires the Professional plan or above.");
  const id = req.nextUrl.pathname.split("/")[4]; // /api/v1/reports/{id}/diff
  const against = req.nextUrl.searchParams.get("against");
  if (!against) {
    throw new ApiHttpError("VALIDATION_FAILED", "Pass ?against=<reportId> with the earlier report.", false);
  }

  const [base, compare] = await Promise.all([
    db.researchReport.findUnique({ where: { id: against } }),
    db.researchReport.findUnique({ where: { id } }),
  ]);
  if (!base || !compare) throw new ApiHttpError("NOT_FOUND", "Report not found.", false);
  if (base.workspaceId !== ctx.workspaceId || compare.workspaceId !== ctx.workspaceId) {
    throw new ApiHttpError("FORBIDDEN", "Cross-tenant access denied.", false);
  }
  if (base.ventureId !== compare.ventureId) {
    throw new ApiHttpError("VALIDATION_FAILED", "Reports concern different ventures and cannot be diffed.", false);
  }

  return { payload: ok(diffReports(toSnapshot(base), toSnapshot(compare)), requestId) };
});
