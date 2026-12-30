import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { requireEntitlement } from "@/lib/domain/billing/entitlements";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { assertSeatAvailable } from "@/lib/domain/workspaces/seats";
import { emailHash } from "@/lib/auth/session";
import {
  prepareInvitation,
  deliverInvitation,
  normalizeInviteEmail,
  assertInviteRoleAllowed,
  WORKSPACE_ROLE_VALUES,
} from "@/lib/domain/workspaces/invitations";

const CreateSchema = z.object({
  email: z.string().email().max(320),
  role: z.enum(WORKSPACE_ROLE_VALUES),
});

/** Creates an invitation for the *active* workspace. Workspace [id] must be
 * the caller's active workspace (multi-tenant guard), and the caller needs an
 * ADMIN (or OWNER) workspace role. */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Workspace id required.", false);
  if (id !== ctx.workspaceId) {
    throw new ApiHttpError("FORBIDDEN", "Resource belongs to a different workspace.", false);
  }
  requireWorkspaceRole(ctx, "ADMIN");
  await requireEntitlement(ctx, "rolePermissions", "Team roles and invitations require the Team plan.");

  const parsed = CreateSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "A valid email and role (OWNER|ADMIN|ANALYST|VIEWER) are required.", false);
  }
  assertInviteRoleAllowed(ctx.workspaceRole, parsed.data.role);

  const workspace = await db.workspace.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!workspace) throw new ApiHttpError("NOT_FOUND", "Workspace not found.", false);

  const normalizedEmail = normalizeInviteEmail(parsed.data.email);
  const prepared = await withWorkspaceLock(workspace.id, async (tx) => {
    await assertSeatAvailable(tx, workspace.id, { excludeEmailHash: emailHash(normalizedEmail) });
    return prepareInvitation(tx, {
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      email: normalizedEmail,
      role: parsed.data.role,
      createdById: ctx.userId,
    });
  });
  const result = await deliverInvitation(prepared, ctx.userId);

  return { payload: ok(result, requestId), status: 201 };
});
