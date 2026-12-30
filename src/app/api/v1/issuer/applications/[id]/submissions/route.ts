import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { VENTURE_CATEGORIES, normalizeWebsite } from "@/lib/domain/ventures/service";
import { z } from "zod";

/**
 * Issuer submissions for one approved application:
 *   POST /api/v1/issuer/applications/{id}/submissions
 *
 * Two kinds:
 *  - PROFILE_UPDATE / CORRECTION: a whitelisted set of venture fields proposed
 *    for change. Nothing is applied here; a moderator approves it, and only
 *    approval updates the venture.
 *  - RESPONSE: an answer to an open dispute raised against this venture.
 *
 * The whitelist deliberately excludes anything that could rewrite research
 * history (slug, status, visibility, source, ids). Payment plays no part.
 */

const ALLOWED_FIELDS = ["name", "tagline", "description", "website", "category", "logoUrl"] as const;

const SubmitSchema = z.object({
  kind: z.enum(["PROFILE_UPDATE", "CORRECTION", "RESPONSE"]).default("PROFILE_UPDATE"),
  fields: z
    .object({
      name: z.string().min(2).max(120).optional(),
      tagline: z.string().max(200).optional(),
      description: z.string().max(2000).optional(),
      website: z
        .string()
        .url()
        .max(500)
        .refine((value) => normalizeWebsite(value) !== null, "Website must be a public http(s) URL with a domain.")
        .optional(),
      category: z.enum(VENTURE_CATEGORIES).optional(),
      logoUrl: z.string().url().max(500).optional(),
    })
    .strict()
    .default({}),
  message: z.string().max(2000).optional(),
  disputeId: z.string().optional(),
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[5]; // /api/v1/issuer/applications/{id}/submissions
  const application = id ? await db.issuerApplication.findUnique({ where: { id } }) : null;
  if (!application || application.userId !== ctx.userId) {
    throw new ApiHttpError("NOT_FOUND", "Issuer application not found.", false);
  }
  if (application.status !== "APPROVED") {
    throw new ApiHttpError("FORBIDDEN", "Submissions are accepted only for an approved issuer application.", false);
  }
  const parsed = SubmitSchema.parse(await req.json().catch(() => ({})));
  const fieldKeys = Object.keys(parsed.fields);
  if (parsed.kind !== "RESPONSE" && fieldKeys.length === 0) {
    throw new ApiHttpError("VALIDATION_FAILED", "Propose at least one field to update.", false);
  }
  if (parsed.kind === "RESPONSE") {
    if (!parsed.disputeId || !parsed.message) {
      throw new ApiHttpError("VALIDATION_FAILED", "A response needs the dispute id and a message.", false);
    }
    const dispute = await db.disputeRecord.findUnique({ where: { id: parsed.disputeId } });
    if (!dispute || dispute.ventureId !== application.ventureId || dispute.resolution !== "OPEN") {
      throw new ApiHttpError("NOT_FOUND", "Open dispute not found for this venture.", false);
    }
  }
  const submission = await db.issuerSubmission.create({
    data: {
      applicationId: application.id,
      kind: parsed.kind,
      fieldsJson: JSON.stringify(parsed.fields),
      message: parsed.message,
      disputeId: parsed.disputeId,
    },
  });
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "ISSUER_SUBMISSION_CREATED",
    targetType: "IssuerSubmission",
    targetId: submission.id,
    summary: `Issuer ${parsed.kind.toLowerCase().replace("_", " ")} submitted (fields: ${fieldKeys.join(", ") || "none"})`,
    metadata: { applicationId: application.id, ventureId: application.ventureId, disputeId: parsed.disputeId },
  });
  return { payload: ok({ id: submission.id, status: submission.status, allowedFields: ALLOWED_FIELDS }, requestId), status: 201 };
});
