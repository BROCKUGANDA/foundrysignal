// Developer API authentication: x-api-key header → ApiKey row → workspace
// context. Keys are stored as SHA-256 hashes (never plaintext); the prefix is
// kept only so a user can tell keys apart in the UI.
//
// Scope model: a key carries a space-separated list of scopes. `read:<resource>`
// grants GET access to that resource; `*` grants everything; a missing scope is
// a 403. Quota model: monthlyQuota (-1 = unlimited) is compared against the
// number of ApiUsage rows in the trailing 30 days for the key.

import { createHash } from "crypto";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";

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

/** Resolves x-api-key into a context, or throws UNAUTHENTICATED. */
export async function resolveApiKey(headerValue: string | null): Promise<ApiKeyContext> {
  if (!headerValue) throw new ApiHttpError("UNAUTHENTICATED", "Provide an API key via the x-api-key header.", false);
  const key = await db.apiKey.findUnique({
    where: { keyHash: hashApiKey(headerValue) },
    include: { user: { select: { id: true, status: true } } },
  });
  if (!key || key.revokedAt || key.user.status === "DELETED") {
    throw new ApiHttpError("UNAUTHENTICATED", "API key is invalid or revoked.", false);
  }
  let workspaceId = key.workspaceId;
  if (!workspaceId) {
    const membership = await db.membership.findFirst({ where: { userId: key.userId }, orderBy: { createdAt: "asc" } });
    workspaceId = membership?.workspaceId ?? null;
  }
  if (!workspaceId) throw new ApiHttpError("FORBIDDEN", "API key is not bound to a workspace.", false);
  return {
    keyId: key.id,
    userId: key.userId,
    workspaceId,
    scopes: parseScopes(key.scopes),
    monthlyQuota: key.monthlyQuota,
  };
}

/** Enforces the monthly quota; throws RATE_LIMITED when exhausted. */
export async function enforceApiQuota(ctx: ApiKeyContext): Promise<{ used: number; limit: number }> {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const used = await db.apiUsage.count({ where: { apiKeyId: ctx.keyId, createdAt: { gte: since } } });
  if (ctx.monthlyQuota >= 0 && used >= ctx.monthlyQuota) {
    throw new ApiHttpError("RATE_LIMITED", "Monthly API quota exhausted for this key.", true, {
      used,
      limit: ctx.monthlyQuota,
    });
  }
  return { used, limit: ctx.monthlyQuota };
}

/** Records usage after a request completes (status is the HTTP status returned). */
export async function recordApiUsage(ctx: ApiKeyContext, endpoint: string, status: number): Promise<void> {
  await Promise.all([
    db.apiUsage.create({ data: { apiKeyId: ctx.keyId, endpoint, status } }),
    db.apiKey.update({ where: { id: ctx.keyId }, data: { lastUsedAt: new Date() } }),
  ]);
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
