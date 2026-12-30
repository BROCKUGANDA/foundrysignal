import { apiHandler, ok, ApiHttpError } from "@/lib/contracts/http";
import { hasScope } from "@/lib/api/auth";
import { db } from "@/lib/db";
import { safeJsonParse } from "@/lib/contracts/guards";

/**
 * Developer API: one validated research report with its citations.
 * Scope: read:research. Only VALID reports are exposed; a failed validation
 * stays internal and reads as not found.
 */
export const GET = apiHandler(async ({ req, requestId, api }) => {
  if (!hasScope(api.scopes, "read:research")) {
    throw new ApiHttpError("FORBIDDEN", "API key lacks the read:research scope.", false);
  }
  const id = req.nextUrl.pathname.split("/")[5]; // /api/v1/dev/reports/{id}
  const report = id ? await db.researchReport.findUnique({ where: { id } }) : null;
  if (!report || report.workspaceId !== api.workspaceId) {
    throw new ApiHttpError("NOT_FOUND", "Report not found.", false);
  }
  if (report.validationStatus !== "VALID") {
    throw new ApiHttpError("NOT_FOUND", "Report is not published (validation pending or failed).", false);
  }
  return {
    payload: ok(
      {
        id: report.id,
        title: report.title,
        validationStatus: report.validationStatus,
        sections: safeJsonParse<unknown[]>(report.sectionsJson, []),
        citations: safeJsonParse<Record<string, unknown>>(report.citationsJson, {}),
        createdAt: report.createdAt.toISOString(),
      },
      requestId
    ),
  };
});
