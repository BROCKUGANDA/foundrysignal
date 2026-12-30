import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { createVenture, listVentures } from "@/lib/domain/ventures/service";
import { ZodError } from "zod";
import { ApiHttpError } from "@/lib/contracts/http";
import { emitWebhookEvent } from "@/lib/domain/webhooks/service";
import { parseVentureQuery } from "@/lib/contracts/venture-query";
import { resolveSession } from "@/lib/auth/session";
import { db } from "@/lib/db";

export const GET = handler(async ({ req, requestId }) => {
  // Guest discovery: public ventures are visible to everyone. Authenticated
  // members also see workspace-private ventures from their active workspace.
  const session = await resolveSession();
  let viewer: { workspaceId: string } | null = null;
  if (session) {
    const row = await db.session.findUnique({ where: { id: session.sessionId }, select: { activeWsId: true } });
    if (row?.activeWsId) {
      const membership = await db.membership.findUnique({
        where: { workspaceId_userId: { workspaceId: row.activeWsId, userId: session.userId } },
        select: { workspaceId: true },
      });
      if (membership) viewer = { workspaceId: membership.workspaceId };
    }
  }
  const result = await listVentures(parseVentureQuery(req.nextUrl.searchParams), viewer);
  return { payload: ok(result, requestId, result.nextCursor ? String(result.nextCursor) : undefined) };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const body = await req.json().catch(() => ({}));
  try {
    const result = await createVenture(body, ctx.userId, { workspaceId: ctx.workspaceId });
    if (!result.existing) {
      // Best-effort notification to the workspace's webhook endpoints; a
      // delivery problem must never fail venture registration.
      void emitWebhookEvent(
        ctx.workspaceId,
        "venture.created",
        { ventureId: result.ventureId, slug: result.slug },
        `venture.created:${result.ventureId}`,
      ).catch(() => undefined);
    } else if (result.identities.length > 0) {
      // A re-submission that attached new identity links changed the record.
      const attached = result.identities.map((i) => i.type).sort().join(",");
      void emitWebhookEvent(
        ctx.workspaceId,
        "venture.updated",
        {
          ventureId: result.ventureId,
          slug: result.slug,
          attachedIdentities: result.identities.map((i) => i.type),
        },
        `venture.updated:${result.ventureId}:${attached}`,
      ).catch(() => undefined);
    }
    // 201 = fresh registration; 200 = matched an existing venture by normalized
    // website identity (idempotent re-submission, nothing duplicated).
    return { payload: ok(result, requestId), status: result.existing ? 200 : 201 };
  } catch (err) {
    if (err instanceof ZodError) {
      throw new ApiHttpError("VALIDATION_FAILED", "Invalid venture submission.", false, {
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    throw err;
  }
});
