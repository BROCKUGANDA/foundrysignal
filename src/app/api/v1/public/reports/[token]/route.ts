import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { db } from "@/lib/db";
import { safeJsonParse } from "@/lib/contracts/guards";
import { hashShareToken, shareIsActive, toPublicReportPayload } from "@/lib/domain/research/report-share";
import { clientIp } from "@/lib/auth/client-ip";
import { rateLimit } from "@/lib/rate-limit";

export const GET = handler(async ({ req, requestId }) => {
  const token = req.nextUrl.pathname.split("/").filter(Boolean)[4] ?? "";
  if (!token || token.length < 20 || token.length > 200) {
    throw new ApiHttpError("NOT_FOUND", "Shared report not found.", false);
  }
  const quota = await rateLimit({ key: `public-report:${clientIp(req)}`, limit: 120, windowMs: 60_000 });
  if (!quota.allowed) throw new ApiHttpError("RATE_LIMITED", "Too many requests. Try again later.", true);

  const share = await db.researchReportShare.findUnique({
    where: { tokenHash: hashShareToken(token) },
    include: { report: true },
  });
  if (!share || !shareIsActive(share)) {
    throw new ApiHttpError("NOT_FOUND", "Shared report not found or link has expired.", false);
  }
  void db.researchReportShare
    .update({ where: { id: share.id }, data: { viewCount: { increment: 1 }, lastViewedAt: new Date() } })
    .catch(() => undefined);

  const r = share.report;
  const venture = await db.venture.findUnique({ where: { id: r.ventureId }, select: { name: true, slug: true } });
  const payload = toPublicReportPayload({
    title: r.title,
    validationStatus: r.validationStatus,
    validationIssues: r.validationIssues ? safeJsonParse<string[]>(r.validationIssues, []) : [],
    createdAt: r.createdAt,
    venture,
    sections: safeJsonParse<Array<{ id: string; heading: string; body: string }>>(r.sectionsJson, []),
    citations: safeJsonParse<Record<string, unknown>>(r.citationsJson, {}),
  });
  return {
    payload: ok(
      {
        ...payload,
        expiresAt: share.expiresAt?.toISOString() ?? null,
        notice: "Shared with read-only access by a FoundrySignal workspace member. Research information, not investment advice.",
      },
      requestId,
    ),
  };
});
