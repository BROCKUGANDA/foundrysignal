import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";

/** Pending workspace invitations addressed to the signed-in account's email. */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const user = await db.user.findUnique({ where: { id: ctx.userId }, select: { emailHash: true } });
  if (!user) throw new ApiHttpError("UNAUTHENTICATED", "Session is no longer valid.", false);

  const now = new Date();
  const [invitations, memberships] = await Promise.all([
    db.membershipInvitation.findMany({
      where: { emailHash: user.emailHash, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { workspace: { select: { id: true, name: true, kind: true } } },
    }),
    db.membership.findMany({ where: { userId: ctx.userId }, select: { workspaceId: true } }),
  ]);
  const joined = new Set(memberships.map((m) => m.workspaceId));
  return {
    payload: ok(
      {
        invitations: invitations
          .filter((i) => !joined.has(i.workspaceId))
          .map((i) => ({
            id: i.id,
            role: i.role,
            expiresAt: i.expiresAt.toISOString(),
            createdAt: i.createdAt.toISOString(),
            workspace: i.workspace,
          })),
      },
      requestId,
    ),
  };
});
