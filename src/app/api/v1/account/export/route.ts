import { handler, ok } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { exportAccountData } from "@/lib/domain/account/export";
import { recordAudit } from "@/lib/domain/shared/audit";

/** JSON export of the caller's own account data (credentials excluded). */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const data = await exportAccountData(ctx.userId);
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "ACCOUNT_EXPORT",
    targetType: "USER",
    targetId: ctx.userId,
    summary: "Account data exported",
  });
  return { payload: ok(data, requestId) };
});
