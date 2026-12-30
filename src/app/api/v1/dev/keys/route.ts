import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { getEntitlements, planLimit } from "@/lib/domain/billing/entitlements";
import { recordAudit } from "@/lib/domain/shared/audit";
import { generateApiKey } from "@/lib/api/auth";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { z } from "zod";

/**
 * API key management for the caller's workspace. Keys are workspace-scoped and
 * gated on the plan's `apiAccess` entitlement. The plaintext key is returned
 * exactly once (on create); afterwards only prefix, scopes and usage remain.
 */

const CreateKeySchema = z.object({
  name: z.string().min(1).max(80),
  scopes: z.array(z.enum(["read:ventures", "read:markets", "read:networks", "read:research"])).min(1),
});

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const keys = await db.apiKey.findMany({
    where: { workspaceId: ctx.workspaceId },
    orderBy: { createdAt: "desc" },
    include: { usage: { select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 1 } },
  });
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const counts = await db.apiUsage.groupBy({
    by: ["apiKeyId"],
    where: { apiKeyId: { in: keys.map((k) => k.id) }, createdAt: { gte: since } },
    _count: { _all: true },
  });
  const used = new Map(counts.map((c) => [c.apiKeyId, c._count._all]));
  return {
    payload: ok(
      keys.map((k) => ({
        id: k.id,
        name: k.name,
        prefix: k.prefix,
        scopes: k.scopes.split(/[\s,]+/).filter(Boolean),
        usedLast30d: used.get(k.id) ?? 0,
        lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
        revokedAt: k.revokedAt?.toISOString() ?? null,
        createdAt: k.createdAt.toISOString(),
      })),
      requestId
    ),
  };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const entitlements = await getEntitlements(ctx.workspaceId);
  const apiCalls = planLimit(entitlements, "apiMonthlyCalls");
  if (planLimit(entitlements, "apiAccess") === 0 || apiCalls === 0) {
    throw new ApiHttpError("PAYMENT_REQUIRED", "API access is not included in your plan. Upgrade to a plan with API access.", false);
  }
  const parsed = CreateKeySchema.parse(await req.json().catch(() => ({})));
  const key = generateApiKey();
  const row = await withWorkspaceLock(ctx.workspaceId, async (tx) => {
    const active = await tx.apiKey.count({ where: { workspaceId: ctx.workspaceId, revokedAt: null } });
    if (active >= 10) {
      throw new ApiHttpError("CONFLICT", "This workspace already has 10 active API keys. Revoke one first.", false);
    }
    return tx.apiKey.create({
      data: {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        name: parsed.name,
        prefix: key.prefix,
        keyHash: key.hash,
        scopes: parsed.scopes.join(" "),
      },
    });
  });
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "API_KEY_CREATED",
    targetType: "ApiKey",
    targetId: row.id,
    summary: `API key "${parsed.name}" created with scopes ${parsed.scopes.join(", ")}`,
  });
  return {
    // plaintext is the only time the full key ever leaves the server
    payload: ok({ id: row.id, name: row.name, prefix: row.prefix, plaintext: key.plaintext, scopes: parsed.scopes }, requestId),
    status: 201,
  };
});
