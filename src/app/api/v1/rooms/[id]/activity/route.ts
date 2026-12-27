import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, type AuthContext } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { requireRoomMember, requireRoomRole } from "@/lib/domain/rooms/access";
import { assertVentureVisible } from "@/lib/domain/ventures/access";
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

async function assertRoomVentureVisible(ctx: AuthContext, ventureId: string) {
  const venture = await db.venture.findUnique({
    where: { id: ventureId },
    select: { id: true, visibility: true, workspaceId: true },
  });
  if (!venture) throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
  await assertVentureVisible(ctx, venture);
  return venture;
}

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  const parsed = BodySchema.parse(await req.json().catch(() => ({})));

  if (parsed.kind === "MESSAGE") {
    requireRoomRole(room, "MEMBER");
    if (parsed.ventureId) await assertRoomVentureVisible(ctx, parsed.ventureId);
    const message = await db.researchRoomMessage.create({
      data: { roomId: id, userId: ctx.userId, body: parsed.body, ventureId: parsed.ventureId },
    });
    return { payload: ok({ id: message.id, createdAt: message.createdAt.toISOString() }, requestId), status: 201 };
  }

  requireRoomRole(room, "REVIEWER");
  await assertRoomVentureVisible(ctx, parsed.ventureId);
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
