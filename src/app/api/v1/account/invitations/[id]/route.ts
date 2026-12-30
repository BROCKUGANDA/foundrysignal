import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";

/** Declines an invitation addressed to the signed-in account. */
export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/").filter(Boolean)[4];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Invitation id required.", false);
  const user = await db.user.findUnique({ where: { id: ctx.userId }, select: { emailHash: true } });
  if (!user) throw new ApiHttpError("UNAUTHENTICATED", "Session is no longer valid.", false);

  const invitation = await db.membershipInvitation.findUnique({ where: { id } });
  if (!invitation || invitation.emailHash !== user.emailHash) {
    throw new ApiHttpError("NOT_FOUND", "Invitation not found.", false);
  }
  if (invitation.acceptedAt) {
    throw new ApiHttpError("CONFLICT", "This invitation has already been accepted.", false);
  }
  if (!invitation.revokedAt) {
    const claimed = await db.membershipInvitation.updateMany({
      where: { id: invitation.id, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (claimed.count === 1) {
      await recordAudit({
        actorId: ctx.userId,
        workspaceId: invitation.workspaceId,
        action: "MEMBERSHIP_INVITE_DECLINE",
        targetType: "WORKSPACE",
        targetId: invitation.workspaceId,
        summary: `Invitation declined by invitee (${invitation.role})`,
        metadata: { invitationId: invitation.id },
      });
    }
  }
  return { payload: ok({ declined: true }, requestId) };
});
