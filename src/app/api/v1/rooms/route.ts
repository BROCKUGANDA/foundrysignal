import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { requireEntitlement } from "@/lib/domain/billing/entitlements";
import { z } from "zod";

/**
 * Research rooms (spec 5Q), collection level:
 *   GET  /api/v1/rooms   rooms the caller belongs to (plus admin visibility
 *                       for workspace OWNER/ADMIN), with member counts
 *   POST /api/v1/rooms   create a room; the creator becomes its OWNER
 *
 * Room contents are membership-scoped (see src/lib/domain/rooms/access.ts).
 */

const CreateSchema = z.object({
  name: z.string().min(2).max(120),
  description: z.string().max(1000).optional(),
});

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  await requireEntitlement(ctx, "researchRooms", "Research rooms require the Team plan.");
  const isWsAdmin = ctx.workspaceRole === "OWNER" || ctx.workspaceRole === "ADMIN";
  const rooms = await db.researchRoom.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      archivedAt: null,
      ...(isWsAdmin ? {} : { members: { some: { userId: ctx.userId } } }),
    },
    orderBy: { createdAt: "desc" },
    include: {
      _count: { select: { members: true, collection: true, messages: true, assignments: true } },
      members: { where: { userId: ctx.userId }, select: { role: true } },
    },
  });
  return {
    payload: ok(
      rooms.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        myRole: (r.members[0]?.role as string | undefined) ?? (isWsAdmin ? "ADMIN_VIEW" : null),
        counts: r._count,
        createdAt: r.createdAt.toISOString(),
      })),
      requestId
    ),
  };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requireEntitlement(ctx, "researchRooms", "Research rooms require the Team plan.");
  if (ctx.workspaceRole === "VIEWER") {
    throw new ApiHttpError("FORBIDDEN", "A VIEWER cannot create research rooms.", false);
  }
  const parsed = CreateSchema.parse(await req.json().catch(() => ({})));
  const room = await db.researchRoom.create({
    data: {
      workspaceId: ctx.workspaceId,
      name: parsed.name,
      description: parsed.description,
      createdById: ctx.userId,
      members: { create: { userId: ctx.userId, role: "OWNER" } },
    },
  });
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "ROOM_CREATED",
    targetType: "ResearchRoom",
    targetId: room.id,
    summary: `Research room "${parsed.name}" created`,
  });
  return { payload: ok({ id: room.id, name: room.name }, requestId), status: 201 };
});
