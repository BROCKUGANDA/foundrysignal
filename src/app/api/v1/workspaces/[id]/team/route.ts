import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { requireEntitlement } from "@/lib/domain/billing/entitlements";
import { getSeatUsage } from "@/lib/domain/workspaces/seats";
import { listPendingInvitations } from "@/lib/domain/workspaces/invitations";

/** Workspace team management payload (ADMIN+, Team/Enterprise plan). */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Workspace id required.", false);
  if (id !== ctx.workspaceId) throw new ApiHttpError("FORBIDDEN", "Resource belongs to a different workspace.", false);
  requireWorkspaceRole(ctx, "ADMIN");
  await requireEntitlement(ctx, "rolePermissions", "Team management requires the Team plan.");

  const [seats, members, invitations] = await Promise.all([
    getSeatUsage(ctx),
    db.membership.findMany({
      where: { workspaceId: ctx.workspaceId },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: "asc" },
    }),
    listPendingInvitations(ctx.workspaceId),
  ]);

  return {
    payload: ok(
      {
        seats,
        members: members.map((m) => ({
          membershipId: m.id,
          userId: m.userId,
          name: m.user.name,
          email: m.user.email,
          role: m.role,
          createdAt: m.createdAt.toISOString(),
        })),
        invitations,
      },
      requestId
    ),
  };
});
