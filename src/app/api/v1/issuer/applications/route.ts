import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { z } from "zod";
import { assertVentureVisible } from "@/lib/domain/ventures/access";
import { safeJsonParse } from "@/lib/contracts/guards";

/**
 * Issuer portal (spec 5R): a founder applies to represent a venture.
 *
 * GET  /api/v1/issuer/applications   my applications + their submissions
 * POST /api/v1/issuer/applications   apply for a venture (or re-apply after REJECTED)
 *
 * An application grants nothing by itself: only a moderator approval makes the
 * account an issuer representative, and even then issuer submissions are
 * reviewed before touching venture records.
 */

const ApplySchema = z.object({
  ventureId: z.string().min(1),
  role: z.string().max(80).optional(),
  justification: z.string().min(20).max(2000),
  proofUrl: z.string().url().max(500).optional().or(z.literal("")),
});

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const applications = await db.issuerApplication.findMany({
    where: { userId: ctx.userId },
    orderBy: { createdAt: "desc" },
    include: {
      submissions: { orderBy: { createdAt: "desc" }, take: 20 },
    },
  });
  const ventureIds = [...new Set(applications.map((a) => a.ventureId))];
  const [ventures, openDisputes] = await Promise.all([
    db.venture.findMany({
      where: { id: { in: ventureIds } },
      select: { id: true, name: true, slug: true },
    }),
    db.disputeRecord.findMany({
      where: { ventureId: { in: ventureIds }, resolution: "OPEN" },
      orderBy: { createdAt: "desc" },
      select: { id: true, ventureId: true, statement: true, kind: true, createdAt: true },
    }),
  ]);
  const nameById = new Map(ventures.map((v) => [v.id, v]));
  const disputesByVenture = new Map<string, Array<{ id: string; statement: string; kind: string; createdAt: string }>>();
  for (const d of openDisputes) {
    if (!d.ventureId) continue;
    const list = disputesByVenture.get(d.ventureId) ?? [];
    list.push({ id: d.id, statement: d.statement, kind: d.kind, createdAt: d.createdAt.toISOString() });
    disputesByVenture.set(d.ventureId, list);
  }
  return {
    payload: ok(
      applications.map((a) => ({
        id: a.id,
        venture: nameById.get(a.ventureId) ?? { id: a.ventureId, name: null, slug: null },
        role: a.role,
        justification: a.justification,
        proofUrl: a.proofUrl,
        status: a.status,
        reviewNote: a.reviewNote,
        reviewedAt: a.reviewedAt?.toISOString() ?? null,
        createdAt: a.createdAt.toISOString(),
        openDisputes: disputesByVenture.get(a.ventureId) ?? [],
        submissions: a.submissions.map((s) => ({
          id: s.id,
          kind: s.kind,
          fields: safeJsonParse<Record<string, unknown>>(s.fieldsJson, {}),
          message: s.message,
          disputeId: s.disputeId,
          status: s.status,
          reviewNote: s.reviewNote,
          reviewedAt: s.reviewedAt?.toISOString() ?? null,
          createdAt: s.createdAt.toISOString(),
        })),
      })),
      requestId
    ),
  };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const parsed = ApplySchema.parse(await req.json().catch(() => ({})));
  const venture = await db.venture.findUnique({ where: { id: parsed.ventureId }, select: { id: true, name: true, visibility: true, workspaceId: true } });
  if (!venture) throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
  await assertVentureVisible(ctx, venture);

  const existing = await db.issuerApplication.findUnique({
    where: { ventureId_userId: { ventureId: venture.id, userId: ctx.userId } },
  });
  if (existing && existing.status !== "REJECTED" && existing.status !== "REVOKED" && existing.status !== "WITHDRAWN") {
    throw new ApiHttpError("CONFLICT", `You already have a ${existing.status.toLowerCase()} application for this venture.`, false);
  }

  const data = {
    role: parsed.role,
    justification: parsed.justification,
    proofUrl: parsed.proofUrl || null,
    // A resubmission after rejection reopens review with the new statement.
    status: "PENDING",
    reviewerId: null,
    reviewNote: null,
    reviewedAt: null,
  };
  let application;
  try {
    application = existing
      ? await db.issuerApplication.update({ where: { id: existing.id }, data })
      : await db.issuerApplication.create({ data: { ventureId: venture.id, userId: ctx.userId, ...data } });
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002") {
      throw new ApiHttpError("CONFLICT", "An application for this venture is already being processed.", false);
    }
    throw err;
  }

  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "ISSUER_APPLICATION_SUBMITTED",
    targetType: "IssuerApplication",
    targetId: application.id,
    summary: `Issuer application submitted for ${venture.name}`,
    metadata: { ventureId: venture.id, resubmitted: !!existing },
  });
  return { payload: ok({ id: application.id, status: application.status }, requestId), status: existing ? 200 : 201 };
});
