import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { requireRoomMember, requireRoomRole } from "@/lib/domain/rooms/access";
import { withSerializableRetry } from "@/lib/domain/shared/tx";
import { emailHash } from "@/lib/auth/session";
import { z } from "zod";

/**
 * Room membership (OWNER-managed):
 *   POST   /api/v1/rooms/{id}/members   { userId? | email, role }
 *   DELETE /api/v1/rooms/{id}/members?userId=…
 * Removing a member takes effect immediately: every room read re-checks
 * membership against the database, so a revoked member's next request fails.
 */

const AddSchema = z.object({
  userId: z.string().optional(),
  email: z.string().email().optional(),
  role: z.enum(["REVIEWER", "MEMBER", "VIEWER"]).default("MEMBER"),
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  requireRoomRole(room, "OWNER");
  const parsed = AddSchema.parse(await req.json().catch(() => ({})));

  let userId = parsed.userId;
  if (!userId && parsed.email) {
    const user = await db.user.findFirst({
      where: { emailHash: emailHash(parsed.email.trim().toLowerCase()), status: "ACTIVE" },
      select: { id: true },
    });
    if (!user) throw new ApiHttpError("NOT_FOUND", "No active account uses that email.", false);
    userId = user.id;
  }
  if (!userId) throw new ApiHttpError("VALIDATION_FAILED", "Provide a userId or email.", false);

  // The target must already belong to the room's workspace: rooms never
  // reach across tenants.
  const membership = await db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: ctx.workspaceId, userId } } });
  if (!membership) throw new ApiHttpError("NOT_FOUND", "That account is not a member of this workspace.", false);

  const member = await db.researchRoomMember.upsert({
    where: { roomId_userId: { roomId: id, userId } },
    create: { roomId: id, userId, role: parsed.role, addedById: ctx.userId },
    update: { role: parsed.role },
  });
  return { payload: ok({ userId: member.userId, role: member.role }, requestId), status: 201 };
});

export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  const target = req.nextUrl.searchParams.get("userId");
  if (!target) throw new ApiHttpError("VALIDATION_FAILED", "userId is required.", false);
  // Owners can remove anyone; anyone can leave; nobody can remove the last owner.
  if (target !== ctx.userId) requireRoomRole(room, "OWNER");
  await withSerializableRetry(async (tx) => {
    const member = await tx.researchRoomMember.findUnique({ where: { roomId_userId: { roomId: id, userId: target } } });
    if (!member) throw new ApiHttpError("NOT_FOUND", "Not a member of this room.", false);
    if (member.role === "OWNER") {
      const owners = await tx.researchRoomMember.count({ where: { roomId: id, role: "OWNER" } });
      if (owners <= 1) throw new ApiHttpError("CONFLICT", "The last room owner cannot be removed.", false);
    }
    await tx.researchRoomMember.delete({ where: { roomId_userId: { roomId: id, userId: target } } });
  });
  return { payload: ok({ removed: target }, requestId) };
});
