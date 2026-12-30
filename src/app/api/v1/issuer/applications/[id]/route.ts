import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";

/** Withdraws a pending issuer application owned by the caller. */
export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/").filter(Boolean)[4];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Application id required.", false);
  const application = await db.issuerApplication.findUnique({ where: { id } });
  if (!application || application.userId !== ctx.userId) {
    throw new ApiHttpError("NOT_FOUND", "Issuer application not found.", false);
  }
  if (application.status !== "PENDING") {
    throw new ApiHttpError("CONFLICT", "Only a pending application can be withdrawn.", false);
  }
  const claimed = await db.issuerApplication.updateMany({
    where: { id: application.id, userId: ctx.userId, status: "PENDING" },
    data: { status: "WITHDRAWN", reviewNote: "Withdrawn by applicant.", reviewedAt: new Date() },
  });
  if (claimed.count !== 1) {
    throw new ApiHttpError("CONFLICT", "Application changed during withdrawal; refresh and try again.", false);
  }
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "ISSUER_APPLICATION_WITHDRAWN",
    targetType: "IssuerApplication",
    targetId: application.id,
    summary: `Issuer application withdrawn for venture ${application.ventureId}`,
    metadata: { ventureId: application.ventureId },
  });
  return { payload: ok({ id: application.id, status: "WITHDRAWN" }, requestId) };
});
