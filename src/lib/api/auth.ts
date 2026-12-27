// Developer API authentication: x-api-key header → ApiKey row → workspace
// context. Keys are stored as SHA-256 hashes (never plaintext); the prefix is
// kept only so a user can tell keys apart in the UI.
//
// Scope model: a key carries a space-separated list of scopes. `read:<resource>`
// grants GET access to that resource; `*` grants everything; a missing scope is
// a 403. Quota model: the workspace plan's `apiMonthlyCalls` is resolved live
// and aggregated across every key in the workspace over a rolling 30-day window.

import { createHash } from "crypto";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { getEntitlements, isEntitled, planLimit } from "@/lib/domain/billing/entitlements";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";

export const API_SCOPES = ["read:ventures", "read:markets", "read:networks", "read:research"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export interface ApiKeyContext {
  keyId: string;
  userId: string;
  workspaceId: string;
  scopes: string[];
  monthlyQuota: number;
}

export function hashApiKey(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}

/** Longest-prefix match: `read:ventures` matches resource `ventures`. */
export function hasScope(scopes: string[], required: string): boolean {
  if (scopes.includes("*")) return true;
  return scopes.includes(required);
}

function parseScopes(raw: string): string[] {
  return raw.split(/[\s,]+/).filter(Boolean);
}

function quotaWindowStart(): Date {
  return new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
}

/** Resolves x-api-key into a context, or throws UNAUTHENTICATED/FORBIDDEN/PAYMENT_REQUIRED. */
export async function resolveApiKey(headerValue: string | null): Promise<ApiKeyContext> {
  if (!headerValue) throw new ApiHttpError("UNAUTHENTICATED", "Provide an API key via the x-api-key header.", false);
  const key = await db.apiKey.findUnique({
    where: { keyHash: hashApiKey(headerValue) },
    include: { user: { select: { id: true, status: true } } },
  });
  if (!key || key.revokedAt || key.user.status !== "ACTIVE") {
    throw new ApiHttpError("UNAUTHENTICATED", "API key is invalid or revoked.", false);
  }

  let workspaceId = key.workspaceId;
  if (!workspaceId) {
    const membership = await db.membership.findFirst({ where: { userId: key.userId }, orderBy: { createdAt: "asc" } });
    workspaceId = membership?.workspaceId ?? null;
  }
  if (!workspaceId) throw new ApiHttpError("FORBIDDEN", "API key is not bound to a workspace.", false);

  const membership = await db.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: key.userId } },
    select: { id: true },
  });
  if (!membership) throw new ApiHttpError("FORBIDDEN", "API key owner is not a member of this workspace.", false);

  const entitlements = await getEntitlements(workspaceId);
  if (!isEntitled(entitlements, "apiAccess")) {
    throw new ApiHttpError("PAYMENT_REQUIRED", "API access is not included in this workspace's plan. Upgrade to a plan with API access.", false, {
      feature: "apiAccess",
    });
  }
  return {
    keyId: key.id,
    userId: key.userId,
    workspaceId,
    scopes: parseScopes(key.scopes),
    monthlyQuota: planLimit(entitlements, "apiMonthlyCalls"),
  };
}

/** Enforces the workspace-aggregate monthly quota without reserving a row. */
export async function enforceApiQuota(ctx: ApiKeyContext): Promise<{ used: number; limit: number }> {
  const entitlements = await getEntitlements(ctx.workspaceId);
  if (!isEntitled(entitlements, "apiAccess")) {
    throw new ApiHttpError("PAYMENT_REQUIRED", "API access is not included in this workspace's plan.", false);
  }
  const limit = planLimit(entitlements, "apiMonthlyCalls");
  const used = await db.apiUsage.count({
    where: { apiKey: { workspaceId: ctx.workspaceId }, createdAt: { gte: quotaWindowStart() } },
  });
  if (limit >= 0 && used >= limit) {
    throw new ApiHttpError("RATE_LIMITED", "Monthly API quota exhausted for this workspace.", true, {
      used,
      limit,
    });
  }
  return { used, limit };
}

/**
 * Atomically checks the workspace quota and inserts a usage row with status 0
 * (updated after the handler completes). Serializes concurrent requests through
 * the workspace row lock so a burst cannot overshoot the plan limit.
 */
export async function reserveApiUsage(
  ctx: ApiKeyContext,
  endpoint: string
): Promise<{ usageId: string; limit: number; used: number }> {
  return withWorkspaceLock(ctx.workspaceId, async (tx) => {
    const entitlements = await getEntitlements(ctx.workspaceId);
    if (!isEntitled(entitlements, "apiAccess")) {
      throw new ApiHttpError("PAYMENT_REQUIRED", "API access is not included in this workspace's plan.", false);
    }
    const limit = planLimit(entitlements, "apiMonthlyCalls");
    const used = await tx.apiUsage.count({
      where: { apiKey: { workspaceId: ctx.workspaceId }, createdAt: { gte: quotaWindowStart() } },
    });
    if (limit >= 0 && used >= limit) {
      throw new ApiHttpError("RATE_LIMITED", "Monthly API quota exhausted for this workspace.", true, {
        used,
        limit,
      });
    }
    const row = await tx.apiUsage.create({ data: { apiKeyId: ctx.keyId, endpoint, status: 0 } });
    await tx.apiKey.update({ where: { id: ctx.keyId }, data: { lastUsedAt: new Date() } });
    return { usageId: row.id, limit, used: used + 1 };
  });
}

/** Records the final HTTP status for a previously reserved request. */
export async function completeApiUsage(usageId: string, status: number): Promise<void> {
  await db.apiUsage.update({ where: { id: usageId }, data: { status } }).catch(() => undefined);
}

/** Generates a fresh key: `fs_<12-char prefix>_<40-char secret>`. */
export function generateApiKey(): { plaintext: string; prefix: string; hash: string } {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const secret = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const prefix = `fs_${secret.slice(0, 12)}`;
  const plaintext = `${prefix}_${secret}`;
  return { plaintext, prefix, hash: hashApiKey(plaintext) };
}
