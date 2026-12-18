import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { normalizeWebsite } from "@/lib/domain/ventures/service";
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
 * The applied field set is the same server-side whitelist the submission route
 * enforced; a website change also re-derives the normalized website identity
 * (and is refused if another venture already owns that domain). Issuer data is
 * recorded as ISSUER_RESPONSE provenance, never as independent evidence.
 */
export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["MODERATOR", "PLATFORM_ADMIN"]);
  const id = req.nextUrl.pathname.split("/")[6]; // /api/v1/admin/issuer/submissions/{id}
  const parsed = PatchSchema.parse(await req.json().catch(() => ({})));
  const submission = id ? await db.issuerSubmission.findUnique({ where: { id }, include: { application: true } }) : null;
  if (!submission) throw new ApiHttpError("NOT_FOUND", "Issuer submission not found.", false);
  if (submission.status !== "PENDING") {
    throw new ApiHttpError("CONFLICT", `Submission was already ${submission.status.toLowerCase()}.`, false);
  }

  const fields = JSON.parse(submission.fieldsJson) as Record<string, string>;
  const ventureId = submission.application.ventureId;
  const applied: string[] = [];

  if (parsed.status === "APPROVED" && submission.kind !== "RESPONSE") {
    const update: Record<string, string> = {};
    for (const key of ["name", "tagline", "description", "category", "logoUrl"]) {
      if (typeof fields[key] === "string" && fields[key]) update[key] = fields[key];
    }
    if (typeof fields.website === "string" && fields.website) {
      const normalized = normalizeWebsite(fields.website);
      if (normalized) {
        const clash = await db.venture.findUnique({ where: { websiteKey: normalized.domain } });
        if (clash && clash.id !== ventureId) {
          throw new ApiHttpError("CONFLICT", "Another venture already owns this website identity.", false);
        }
        update.website = normalized.url;
        update.websiteKey = normalized.domain;
      }
    }
    if (Object.keys(update).length > 0) {
      await db.venture.update({ where: { id: ventureId }, data: update });
      applied.push(...Object.keys(update).filter((k) => k !== "websiteKey"));
      await db.ventureHistoryEvent.create({
        data: { ventureId, kind: "ISSUER_UPDATE", summary: `Issuer-approved update: ${applied.join(", ")}` },
      });
    }
  }

  if (parsed.status === "APPROVED" && submission.kind === "RESPONSE" && submission.disputeId) {
    // A founder's answer resolves the dispute from the issuer's side; the
    // moderator note records whether the answer was accepted.
    await db.disputeRecord.update({
      where: { id: submission.disputeId },
      data: { resolution: "RESOLVED", resolutionNote: parsed.reviewNote ?? "Founder response accepted.", resolvedAt: new Date() },
    });
  }

  const updated = await db.issuerSubmission.update({
    where: { id: submission.id },
    data: { status: parsed.status, reviewNote: parsed.reviewNote, reviewerId: ctx.userId, reviewedAt: new Date() },
  });
  await recordAudit({
    actorId: ctx.userId,
    action: "ISSUER_SUBMISSION_REVIEWED",
    targetType: "IssuerSubmission",
    targetId: updated.id,
    summary: `Issuer submission ${parsed.status.toLowerCase()}${applied.length ? ` (applied: ${applied.join(", ")})` : ""}`,
    metadata: { ventureId, kind: submission.kind, disputeId: submission.disputeId },
  });
  return { payload: ok({ id: updated.id, status: updated.status, applied }, requestId) };
});
