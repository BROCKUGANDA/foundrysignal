import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { recordAudit } from "@/lib/domain/shared/audit";
import { withSerializableRetry } from "@/lib/domain/shared/tx";
import { normalizeWebsite } from "@/lib/domain/ventures/service";
import { safeJsonParse } from "@/lib/contracts/guards";
import { z } from "zod";

const PatchSchema = z.object({
  status: z.enum(["APPROVED", "REJECTED"]),
  reviewNote: z.string().max(2000).optional(),
});

/**
 * Moderator decision on an issuer submission:
 * PATCH /api/v1/admin/issuer/submissions/{id}
 *
 * Approval is the only path by which issuer-provided fields reach a venture.
 * The application must still be APPROVED; the claim, venture update, dispute
 * resolution and submission update run atomically in one serializable tx.
 */
export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["MODERATOR", "PLATFORM_ADMIN"]);
  const id = req.nextUrl.pathname.split("/")[6]; // /api/v1/admin/issuer/submissions/{id}
  const parsed = PatchSchema.parse(await req.json().catch(() => ({})));

  const outcome = await withSerializableRetry(async (tx) => {
    const submission = id
      ? await tx.issuerSubmission.findUnique({ where: { id }, include: { application: true } })
      : null;
    if (!submission) throw new ApiHttpError("NOT_FOUND", "Issuer submission not found.", false);
    if (submission.status !== "PENDING") {
      throw new ApiHttpError("CONFLICT", `Submission was already ${submission.status.toLowerCase()}.`, false);
    }
    if (parsed.status === "APPROVED" && submission.application.status !== "APPROVED") {
      throw new ApiHttpError("FORBIDDEN", "Issuer authority is no longer approved for this application.", false);
    }

    const claim = await tx.issuerSubmission.updateMany({
      where: { id: submission.id, status: "PENDING" },
      data: { status: parsed.status, reviewNote: parsed.reviewNote, reviewerId: ctx.userId, reviewedAt: new Date() },
    });
    if (claim.count !== 1) throw new ApiHttpError("CONFLICT", "Submission changed during review.", false);

    const fields = safeJsonParse<Record<string, string>>(submission.fieldsJson, {});
    const ventureId = submission.application.ventureId;
    const applied: string[] = [];

    if (parsed.status === "APPROVED" && submission.kind !== "RESPONSE") {
      const update: Record<string, string> = {};
      for (const key of ["name", "tagline", "description", "category", "logoUrl"]) {
        if (typeof fields[key] === "string" && fields[key]) update[key] = fields[key];
      }
      if (typeof fields.website === "string" && fields.website) {
        const normalized = normalizeWebsite(fields.website);
        if (!normalized) {
          throw new ApiHttpError("VALIDATION_FAILED", "Submission website URL is not a valid public http(s) URL.", false);
        }
        const clash = await tx.venture.findUnique({ where: { websiteKey: normalized.domain } });
        if (clash && clash.id !== ventureId) {
          throw new ApiHttpError("CONFLICT", "Another venture already owns this website identity.", false);
        }
        update.website = normalized.url;
        update.websiteKey = normalized.domain;
      }
      if (Object.keys(update).length > 0) {
        await tx.venture.update({ where: { id: ventureId }, data: update });
        applied.push(...Object.keys(update).filter((k) => k !== "websiteKey"));
        await tx.ventureHistoryEvent.create({
          data: { ventureId, kind: "ISSUER_UPDATE", summary: `Issuer-approved update: ${applied.join(", ")}` },
        });
      }
    }

    if (parsed.status === "APPROVED" && submission.kind === "RESPONSE" && submission.disputeId) {
      const resolved = await tx.disputeRecord.updateMany({
        where: { id: submission.disputeId, resolution: "OPEN" },
        data: { resolution: "RESOLVED", resolutionNote: parsed.reviewNote ?? "Founder response accepted.", resolvedAt: new Date() },
      });
      if (resolved.count !== 1) {
        throw new ApiHttpError("CONFLICT", "The linked dispute is no longer open.", false);
      }
    }

    return { submission, ventureId, applied };
  });

  await recordAudit({
    actorId: ctx.userId,
    action: "ISSUER_SUBMISSION_REVIEWED",
    targetType: "IssuerSubmission",
    targetId: id,
    summary: `Issuer submission ${parsed.status.toLowerCase()}${outcome.applied.length ? ` (applied: ${outcome.applied.join(", ")})` : ""}`,
    metadata: { ventureId: outcome.ventureId, kind: outcome.submission.kind, disputeId: outcome.submission.disputeId },
  });
  return { payload: ok({ id, status: parsed.status, applied: outcome.applied }, requestId) };
});
