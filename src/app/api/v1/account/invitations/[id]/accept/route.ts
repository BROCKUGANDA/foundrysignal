import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { acceptInvitationById } from "@/lib/domain/workspaces/invitations";

/** Accepts a pending invitation by id for the signed-in invitee. */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/").filter(Boolean)[4];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Invitation id required.", false);
  const user = await db.user.findUnique({ where: { id: ctx.userId }, select: { emailHash: true, status: true } });
  if (!user || user.status === "DELETED") {
    throw new ApiHttpError("UNAUTHENTICATED", "Session is no longer valid.", false);
  }
  const result = await acceptInvitationById({
    invitationId: id,
    userId: ctx.userId,
    userEmailHash: user.emailHash,
    sessionId: ctx.session.sessionId,
  });
  return { payload: ok({ accepted: true, ...result }, requestId) };
});
