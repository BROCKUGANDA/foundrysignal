import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { withSerializableRetry } from "@/lib/domain/shared/tx";
import { z } from "zod";

const PatchSchema = z.object({
  status: z.enum(["APPROVED", "REJECTED", "REVOKED"]),
  reviewNote: z.string().max(2000).optional(),
});

/**
 * Moderator decision on an issuer application: PATCH /api/v1/admin/issuer/{id}
 * applied to an application id. Approval authorizes the applicant to submit
 * updates for the venture; it does not itself change any venture data.
 */
export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["MODERATOR", "PLATFORM_ADMIN"]);
  const id = req.nextUrl.pathname.split("/")[5];
  const parsed = PatchSchema.parse(await req.json().catch(() => ({})));
  const application = id ? await db.issuerApplication.findUnique({ where: { id } }) : null;
  if (!application) throw new ApiHttpError("NOT_FOUND", "Issuer application not found.", false);

  const updated = await withSerializableRetry(async (tx) => {
    const next = await tx.issuerApplication.update({
      where: { id: application.id },
      data: { status: parsed.status, reviewNote: parsed.reviewNote, reviewerId: ctx.userId, reviewedAt: new Date() },
    });
    if (parsed.status === "REVOKED") {
      // Revocation ends the authority behind every pending submission.
      await tx.issuerSubmission.updateMany({
        where: { applicationId: application.id, status: "PENDING" },
        data: {
          status: "REJECTED",
          reviewNote: "Rejected automatically: issuer application was revoked.",
          reviewerId: ctx.userId,
          reviewedAt: new Date(),
        },
      });
    }
    return next;
  });
  await recordAudit({
    actorId: ctx.userId,
    action: "ISSUER_APPLICATION_REVIEWED",
    targetType: "IssuerApplication",
    targetId: updated.id,
    summary: `Issuer application ${parsed.status.toLowerCase()}`,
    metadata: { ventureId: application.ventureId, applicantId: application.userId },
  });
  return {
    payload: ok({ id: updated.id, status: updated.status, reviewNote: updated.reviewNote, reviewedAt: updated.reviewedAt?.toISOString() ?? null }, requestId),
  };
});
