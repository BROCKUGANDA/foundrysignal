import { apiHandler, ok, ApiHttpError } from "@/lib/contracts/http";
import { hasScope } from "@/lib/api/auth";
import { db } from "@/lib/db";

/**
 * Developer API: validated research reports for the key's workspace
 * (`GET /api/v1/dev/reports`; the per-report route is /dev/reports/{id}).
 * Only VALID reports are listed: a report that failed citation validation
 * stays internal. Scope: read:research.
 */
export const GET = apiHandler(async ({ requestId, api }) => {
  if (!hasScope(api.scopes, "read:research")) {
    throw new ApiHttpError("FORBIDDEN", "API key lacks the read:research scope.", false);
  }
  const reports = await db.researchReport.findMany({
    where: { workspaceId: api.workspaceId, validationStatus: "VALID" },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true, title: true, validationStatus: true, createdAt: true },
  });
  return {
    payload: ok(
      reports.map((r) => ({ id: r.id, title: r.title, validationStatus: r.validationStatus, createdAt: r.createdAt.toISOString() })),
      requestId
    ),
  };
});
