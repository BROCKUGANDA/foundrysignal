import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { requireRoomMember, requireRoomRole } from "@/lib/domain/rooms/access";
import { z } from "zod";

/**
 * One research room: GET returns its contents (members, venture collection,
 * discussion, assignments) to room members only. PATCH renames (room OWNER or
 * workspace ADMIN); DELETE archives it (soft delete, history preserved).
 */

export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  const record = await db.researchRoom.findUniqueOrThrow({
    where: { id },
    include: {
      members: { include: { user: { select: { id: true, name: true, email: true } } }, orderBy: { createdAt: "asc" } },
      collection: { include: { venture: { select: { id: true, name: true, slug: true, category: true, status: true } } }, orderBy: { createdAt: "desc" } },
      messages: { include: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: "desc" }, take: 100 },
      assignments: { orderBy: { createdAt: "desc" }, take: 50 },
    },
  });
  return {
    payload: ok(
      {
        id: record.id,
        name: record.name,
        description: record.description,
        myRole: room.roomRole,
        members: record.members.map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role, joinedAt: m.createdAt.toISOString() })),
        collection: record.collection.map((c) => ({ venture: c.venture, addedAt: c.createdAt.toISOString() })),
        messages: record.messages.reverse().map((m) => ({ id: m.id, body: m.body, author: m.user.name ?? "member", ventureId: m.ventureId, createdAt: m.createdAt.toISOString() })),
        assignments: record.assignments.map((a) => ({
          id: a.id, title: a.title, detail: a.detail, ventureId: a.ventureId, reportId: a.reportId,
          assigneeId: a.assigneeId, createdById: a.createdById, status: a.status,
          dueAt: a.dueAt?.toISOString() ?? null, resolutionNote: a.resolutionNote,
          createdAt: a.createdAt.toISOString(), updatedAt: a.updatedAt.toISOString(),
        })),
      },
      requestId
    ),
  };
});

const PatchSchema = z.object({ name: z.string().min(2).max(120).optional(), description: z.string().max(1000).optional() });

export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  requireRoomRole(room, "OWNER");
  const parsed = PatchSchema.parse(await req.json().catch(() => ({})));
  const updated = await db.researchRoom.update({ where: { id }, data: parsed });
  return { payload: ok({ id: updated.id, name: updated.name, description: updated.description }, requestId) };
});

export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  requireRoomRole(room, "OWNER");
  const existing = await db.researchRoom.findUnique({ where: { id } });
  if (!existing) throw new ApiHttpError("NOT_FOUND", "Research room not found.", false);
  await db.researchRoom.update({ where: { id }, data: { archivedAt: new Date() } });
  await recordAudit({ actorId: ctx.userId, workspaceId: ctx.workspaceId, action: "ROOM_ARCHIVED", targetType: "ResearchRoom", targetId: id, summary: `Research room "${existing.name}" archived` });
  return { payload: ok({ id, archived: true }, requestId) };
});
