import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { requireRoomMember, requireRoomRole } from "@/lib/domain/rooms/access";
import { z } from "zod";

/**
 * Room discussion + shared venture collection:
 *   POST   /api/v1/rooms/{id}/activity  { kind: "MESSAGE", body, ventureId? }
 *                                      { kind: "VENTURE", ventureId }
 *   DELETE /api/v1/rooms/{id}/activity?ventureId=…   remove from collection
 *
 * Messages need MEMBER+, collection changes need REVIEWER+. A venture can only
 * be added when it is visible to the workspace (PUBLIC or owned by it).
 */

const BodySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("MESSAGE"), body: z.string().min(1).max(4000), ventureId: z.string().optional() }),
  z.object({ kind: z.literal("VENTURE"), ventureId: z.string().min(1) }),
]);

async function assertVentureVisible(ventureId: string, workspaceId: string) {
  const venture = await db.venture.findUnique({ where: { id: ventureId }, select: { id: true, visibility: true } });
  if (!venture) throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
  // WORKSPACE-visibility ventures from another tenant are invisible.
  if (venture.visibility !== "PUBLIC") {
    const owned = await db.researchRun.findFirst({ where: { ventureId, workspaceId }, select: { id: true } });
    if (!owned) throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
  }
  return venture;
}

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  const parsed = BodySchema.parse(await req.json().catch(() => ({})));

  if (parsed.kind === "MESSAGE") {
    requireRoomRole(room, "MEMBER");
    if (parsed.ventureId) await assertVentureVisible(parsed.ventureId, ctx.workspaceId);
    const message = await db.researchRoomMessage.create({
      data: { roomId: id, userId: ctx.userId, body: parsed.body, ventureId: parsed.ventureId },
    });
    return { payload: ok({ id: message.id, createdAt: message.createdAt.toISOString() }, requestId), status: 201 };
  }

  requireRoomRole(room, "REVIEWER");
  await assertVentureVisible(parsed.ventureId, ctx.workspaceId);
  const entry = await db.researchRoomVenture.upsert({
    where: { roomId_ventureId: { roomId: id, ventureId: parsed.ventureId } },
    create: { roomId: id, ventureId: parsed.ventureId, addedById: ctx.userId },
    update: {},
  });
  return { payload: ok({ id: entry.id, ventureId: parsed.ventureId }, requestId), status: 201 };
});

export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  requireRoomRole(room, "REVIEWER");
  const ventureId = req.nextUrl.searchParams.get("ventureId");
  if (!ventureId) throw new ApiHttpError("VALIDATION_FAILED", "ventureId is required.", false);
  await db.researchRoomVenture.deleteMany({ where: { roomId: id, ventureId } });
  return { payload: ok({ removed: ventureId }, requestId) };
});
