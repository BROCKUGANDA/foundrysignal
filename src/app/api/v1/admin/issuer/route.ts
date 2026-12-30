import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { safeJsonParse } from "@/lib/contracts/guards";

/**
 * Issuer review queue for moderators (spec 5R/5T): applications awaiting
 * review and pending submissions. Approval happens per item (see [id] routes);
 * this only lists. Query: ?status=PENDING|APPROVED|REJECTED|REVOKED (default
 * PENDING), ?kind=APPLICATION|SUBMISSION (default SUBMISSION).
 */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["MODERATOR", "PLATFORM_ADMIN"]);
  const status = (req.nextUrl.searchParams.get("status") ?? "PENDING").toUpperCase();
  const kind = (req.nextUrl.searchParams.get("kind") ?? "SUBMISSION").toUpperCase();

  if (kind === "APPLICATION") {
    const applications = await db.issuerApplication.findMany({
      where: { status },
      orderBy: { createdAt: "asc" },
      take: 50,
    });
    const ventureIds = [...new Set(applications.map((a) => a.ventureId))];
    const userIds = [...new Set(applications.map((a) => a.userId))];
    const [ventures, users] = await Promise.all([
      db.venture.findMany({ where: { id: { in: ventureIds } }, select: { id: true, name: true, slug: true } }),
      db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true, name: true } }),
    ]);
    const vById = new Map(ventures.map((v) => [v.id, v]));
    const uById = new Map(users.map((u) => [u.id, u]));
    return {
      payload: ok(
        applications.map((a) => ({
          id: a.id,
          venture: vById.get(a.ventureId) ?? null,
          applicant: uById.get(a.userId) ?? null,
          role: a.role,
          justification: a.justification,
          proofUrl: a.proofUrl,
          status: a.status,
          reviewNote: a.reviewNote,
          createdAt: a.createdAt.toISOString(),
          reviewedAt: a.reviewedAt?.toISOString() ?? null,
        })),
        requestId
      ),
    };
  }

  const submissions = await db.issuerSubmission.findMany({
    where: { status },
    orderBy: { createdAt: "asc" },
    take: 50,
    include: { application: true },
  });
  const ventureIds = [...new Set(submissions.map((s) => s.application.ventureId))];
  const ventures = await db.venture.findMany({ where: { id: { in: ventureIds } }, select: { id: true, name: true, slug: true } });
  const vById = new Map(ventures.map((v) => [v.id, v]));
  return {
    payload: ok(
      submissions.map((s) => ({
        id: s.id,
        applicationId: s.applicationId,
        venture: vById.get(s.application.ventureId) ?? null,
        kind: s.kind,
        fields: safeJsonParse<Record<string, unknown>>(s.fieldsJson, {}),
        message: s.message,
        disputeId: s.disputeId,
        status: s.status,
        reviewNote: s.reviewNote,
        createdAt: s.createdAt.toISOString(),
        reviewedAt: s.reviewedAt?.toISOString() ?? null,
      })),
      requestId
    ),
  };
});
