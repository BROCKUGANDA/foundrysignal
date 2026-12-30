import { z } from "zod";
import { randomBytes } from "crypto";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { slugifyWorkspace } from "@/lib/domain/shared/slug";
import { withSerializableRetry } from "@/lib/domain/shared/tx";

const CreateWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(120),
});

/** Creates a TEAM workspace owned by the caller and makes it active. */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const parsed = CreateWorkspaceSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "Workspace name must be 2-120 characters.", false);
  }
  const count = await db.membership.count({ where: { userId: ctx.userId } });
  if (count >= 50) {
    throw new ApiHttpError("CONFLICT", "You have reached the maximum number of workspaces.", false);
  }

  const name = parsed.data.name;
  const slug = `${slugifyWorkspace(name)}-${randomBytes(3).toString("hex")}`;
  const workspace = await withSerializableRetry(async (tx) => {
    return tx.workspace.create({
      data: {
        name,
        slug,
        kind: "TEAM",
        memberships: { create: { userId: ctx.userId, role: "OWNER" } },
      },
      select: { id: true, name: true, slug: true, kind: true, createdAt: true },
    });
  });

  await db.session.update({ where: { id: ctx.session.sessionId }, data: { activeWsId: workspace.id } });
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: workspace.id,
    action: "WORKSPACE_CREATE",
    targetType: "WORKSPACE",
    targetId: workspace.id,
    summary: `Workspace "${workspace.name}" created`,
    metadata: { kind: workspace.kind },
  });

  return {
    payload: ok(
      {
        workspace: { ...workspace, createdAt: workspace.createdAt.toISOString() },
        role: "OWNER",
        activeWorkspaceId: workspace.id,
      },
      requestId,
    ),
    status: 201,
  };
});
