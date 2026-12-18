import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { createVenture, listVentures } from "@/lib/domain/ventures/service";
import { ZodError } from "zod";
import { ApiHttpError } from "@/lib/contracts/http";
import { emitWebhookEvent } from "@/lib/domain/webhooks/service";

export const GET = handler(async ({ req, requestId }) => {
  // Guest discovery: the venture list is public (spec 5B). Only PUBLIC ventures
  // are listed; private workspace records stay behind authentication.
  const sp = req.nextUrl.searchParams;
  const result = await listVentures({
    q: sp.get("q") ?? undefined,
    category: sp.get("category") ?? undefined,
    status: sp.get("status") ?? undefined,
    ecosystem: sp.get("ecosystem") ?? undefined,
    hasToken: sp.get("hasToken") === "true",
    hasRepo: sp.get("hasRepo") === "true",
    sort: (sp.get("sort") as "RECENT" | "NAME" | "ACTIVITY" | null) ?? undefined,
    cursor: sp.get("cursor") ? parseInt(sp.get("cursor")!, 10) : undefined,
    limit: sp.get("limit") ? parseInt(sp.get("limit")!, 10) : undefined,
  });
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
      void emitWebhookEvent(ctx.workspaceId, "venture.created", { ventureId: result.ventureId, slug: result.slug }).catch(() => undefined);
    } else if (result.identities.length > 0) {
      // A re-submission that attached new identity links changed the record.
      void emitWebhookEvent(ctx.workspaceId, "venture.updated", {
        ventureId: result.ventureId,
        slug: result.slug,
        attachedIdentities: result.identities.map((i) => i.type),
      }).catch(() => undefined);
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
