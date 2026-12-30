import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { requireEntitlement } from "@/lib/domain/billing/entitlements";
import { db } from "@/lib/db";
import {
  SHARE_EXPIRY_DAYS_DEFAULT,
  SHARE_EXPIRY_DAYS_MAX,
  createShareToken,
  shareIsActive,
} from "@/lib/domain/research/report-share";
import { z } from "zod";

const createSchema = z.object({
  expiresInDays: z.number().int().min(1).max(SHARE_EXPIRY_DAYS_MAX).default(SHARE_EXPIRY_DAYS_DEFAULT),
});

function reportIdFrom(req: Request): string {
  return new URL(req.url).pathname.split("/").filter(Boolean)[3];
}

async function ownedReport(ctx: Awaited<ReturnType<typeof requireAuth>>, id: string) {
  const report = await db.researchReport.findUnique({ where: { id }, select: { id: true, workspaceId: true } });
  if (!report) throw new ApiHttpError("NOT_FOUND", "Report not found.", false);
  if (report.workspaceId !== ctx.workspaceId) throw new ApiHttpError("FORBIDDEN", "Cross-tenant access denied.", false);
  await requireEntitlement(ctx, "reportExport", "Public report sharing requires a plan with report export.");
  if (!["OWNER", "ADMIN", "ANALYST"].includes(ctx.workspaceRole)) {
    throw new ApiHttpError("FORBIDDEN", "Viewers cannot create public report share links.", false);
  }
  return report;
}

export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const report = await ownedReport(ctx, reportIdFrom(req));
  const shares = await db.researchReportShare.findMany({
    where: { reportId: report.id, workspaceId: ctx.workspaceId },
    orderBy: { createdAt: "desc" },
    take: 25,
  });
  const now = new Date();
  return {
    payload: ok(
      shares.map((s) => ({
        id: s.id,
        createdAt: s.createdAt.toISOString(),
        expiresAt: s.expiresAt?.toISOString() ?? null,
        revokedAt: s.revokedAt?.toISOString() ?? null,
        viewCount: s.viewCount,
        lastViewedAt: s.lastViewedAt?.toISOString() ?? null,
        active: shareIsActive(s, now),
      })),
      requestId,
    ),
  };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const report = await ownedReport(ctx, reportIdFrom(req));
  const parsed = createSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", `expiresInDays must be 1-${SHARE_EXPIRY_DAYS_MAX}.`, false);
  }
  const { token, tokenHash } = createShareToken();
  const expiresAt = new Date(Date.now() + parsed.data.expiresInDays * 24 * 60 * 60 * 1000);
  const share = await db.researchReportShare.create({
    data: {
      reportId: report.id,
      workspaceId: ctx.workspaceId,
      tokenHash,
      createdById: ctx.userId,
      expiresAt,
    },
  });
  return {
    payload: ok(
      {
        id: share.id,
        token,
        path: `/reports/${token}`,
        expiresAt: share.expiresAt?.toISOString() ?? null,
        createdAt: share.createdAt.toISOString(),
        note: "Copy this link now — the raw token is not stored server-side and cannot be shown again.",
      },
      requestId,
    ),
  };
});

export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const report = await ownedReport(ctx, reportIdFrom(req));
  const url = new URL(req.url);
  const body = (await req.json().catch(() => ({}))) as { shareId?: unknown };
  const shareId = typeof body.shareId === "string" ? body.shareId : url.searchParams.get("shareId") ?? "";
  if (!shareId) throw new ApiHttpError("VALIDATION_FAILED", "shareId is required.", false);
  const share = await db.researchReportShare.findFirst({
    where: { id: shareId, reportId: report.id, workspaceId: ctx.workspaceId },
    select: { id: true, revokedAt: true },
  });
  if (!share) throw new ApiHttpError("NOT_FOUND", "Share link not found.", false);
  if (!share.revokedAt) {
    await db.researchReportShare.updateMany({
      where: { id: share.id, reportId: report.id, workspaceId: ctx.workspaceId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  return { payload: ok({ id: share.id, revoked: true }, requestId) };
});
