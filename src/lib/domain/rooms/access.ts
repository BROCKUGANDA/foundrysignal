import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import type { AuthContext } from "@/lib/auth/context";
import { requireEntitlement } from "@/lib/domain/billing/entitlements";

// Research-room access control. Rooms are workspace-scoped containers whose
// contents are visible only to their own members: a member of the workspace
// who never joined a room gets NOT_FOUND (not FORBIDDEN) so the room's
// existence is not leaked across teams.

export type RoomRole = "OWNER" | "REVIEWER" | "MEMBER" | "VIEWER";

const ROOM_RANK: Record<RoomRole, number> = { VIEWER: 0, MEMBER: 1, REVIEWER: 2, OWNER: 3 };

export interface RoomContext extends AuthContext {
  roomId: string;
  roomRole: RoomRole;
}

/**
 * Resolves a room the caller belongs to. Workspace ADMIN/OWNER of the owning
 * workspace may inspect a room without joining (administration), but ordinary
 * members cannot. Throws NOT_FOUND when the room is not in the caller's
 * workspace or the caller has no access.
 */
export async function requireRoomMember(ctx: AuthContext, roomId: string): Promise<RoomContext> {
  await requireEntitlement(ctx, "researchRooms", "Research rooms require the Team plan.");
  const room = await db.researchRoom.findUnique({ where: { id: roomId } });
  if (!room || room.workspaceId !== ctx.workspaceId || room.archivedAt) {
    throw new ApiHttpError("NOT_FOUND", "Research room not found.", false);
  }
  const member = await db.researchRoomMember.findUnique({ where: { roomId_userId: { roomId, userId: ctx.userId } } });
  const workspaceAdmin = ctx.workspaceRole === "OWNER" || ctx.workspaceRole === "ADMIN";
  if (!member && !workspaceAdmin) {
    throw new ApiHttpError("NOT_FOUND", "Research room not found.", false);
  }
  // Unknown/legacy room roles fail closed to the lowest role. A non-member
  // workspace OWNER/ADMIN gets room-owner capability for administration.
  const memberRole: RoomRole | null = member
    ? Object.prototype.hasOwnProperty.call(ROOM_RANK, member.role)
      ? (member.role as RoomRole)
      : "VIEWER"
    : null;
  const roomRole: RoomRole = memberRole ?? "OWNER";
  return { ...ctx, roomId, roomRole };
}

export function requireRoomRole(room: RoomContext, min: RoomRole): void {
  const rank = Object.prototype.hasOwnProperty.call(ROOM_RANK, room.roomRole) ? ROOM_RANK[room.roomRole] : -1;
  const minRank = Object.prototype.hasOwnProperty.call(ROOM_RANK, min) ? ROOM_RANK[min] : Number.POSITIVE_INFINITY;
  if (rank < minRank) {
    throw new ApiHttpError("FORBIDDEN", `Requires ${min} role in this research room.`, false);
  }
}
