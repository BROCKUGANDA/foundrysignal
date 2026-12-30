// SCIM 2.0 user provisioning (RFC 7643/7644) for enterprise IdPs.
//
// Scope: the Users resource only (no Groups). Provisioned users join
// SSO_DEFAULT_WORKSPACE_ID (role SSO_DEFAULT_ROLE, default ANALYST) after the
// workspace's Enterprise ssoScim entitlement and seat cap are checked.
// Deprovisioning (PATCH active=false or DELETE) SUSPENDS the account and
// revokes sessions/API keys/pending auth tokens; research records are never
// destroyed by an IdP.
//
// Auth: Authorization: Bearer $SCIM_TOKEN, compared in constant time.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { emailHash, hashPassword } from "@/lib/auth/session";
import { getEntitlements, isEntitled } from "@/lib/domain/billing/entitlements";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { assertSeatAvailable } from "@/lib/domain/workspaces/seats";
import { revokePendingInvitationsForEmail } from "@/lib/domain/workspaces/invitations";

export const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_LIST_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
export const SCIM_ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error";
export const SCIM_PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

export interface ScimError {
  status: number;
  detail: string;
}

export function scimAuthorized(authorizationHeader: string | null): boolean {
  const token = process.env.SCIM_TOKEN?.trim();
  if (!token) return false;
  const supplied = authorizationHeader?.startsWith("Bearer ") ? authorizationHeader.slice(7) : "";
  if (!supplied) return false;
  const a = createHash("sha256").update(supplied).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}

interface ScimUserResource {
  schemas: [string];
  id: string;
  userName: string;
  name: { givenName: string; familyName: string };
  emails: Array<{ value: string; primary: boolean }>;
  active: boolean;
  meta: { resourceType: "User"; created: string; lastModified: string };
}

function toScim(user: {
  id: string;
  email: string;
  name: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}): ScimUserResource {
  const [givenName, ...rest] = (user.name ?? "").split(" ");
  return {
    schemas: [SCIM_USER_SCHEMA],
    id: user.id,
    userName: user.email,
    name: { givenName: givenName ?? "", familyName: rest.join(" ") },
    emails: [{ value: user.email, primary: true }],
    active: user.status === "ACTIVE",
    meta: { resourceType: "User", created: user.createdAt.toISOString(), lastModified: user.updatedAt.toISOString() },
  };
}

async function scimWorkspace(): Promise<{ workspaceId: string } | { error: ScimError }> {
  const workspaceId = process.env.SSO_DEFAULT_WORKSPACE_ID?.trim();
  if (!workspaceId) {
    return { error: { status: 403, detail: "SCIM is not enabled: SSO_DEFAULT_WORKSPACE_ID is not configured." } };
  }
  const workspace = await db.workspace.findUnique({ where: { id: workspaceId }, select: { id: true } });
  if (!workspace) {
    return { error: { status: 403, detail: "SCIM workspace does not exist." } };
  }
  const entitlements = await getEntitlements(workspaceId);
  if (!isEntitled(entitlements, "ssoScim")) {
    return { error: { status: 403, detail: "SCIM is not enabled for this workspace's plan." } };
  }
  return { workspaceId };
}

function defaultRole(): string {
  const configured = (process.env.SSO_DEFAULT_ROLE ?? "ANALYST").toUpperCase();
  return ["OWNER", "ADMIN", "ANALYST", "VIEWER"].includes(configured) ? configured : "ANALYST";
}

function parseEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export async function createScimUser(body: Record<string, unknown>): Promise<{ status: number; resource?: ScimUserResource; error?: ScimError }> {
  const workspaceResult = await scimWorkspace();
  if ("error" in workspaceResult) return { status: workspaceResult.error.status, error: workspaceResult.error };
  const workspaceId = workspaceResult.workspaceId;

  const email =
    parseEmail(body.userName) ??
    (Array.isArray(body.emails) ? parseEmail((body.emails as Array<{ value?: unknown }>).find((e) => e?.value)?.value) : null);
  if (!email) return { status: 400, error: { status: 400, detail: "userName must be a valid email address." } };

  const name =
    typeof body.name === "object" && body.name
      ? [((body.name as Record<string, unknown>).givenName ?? ""), ((body.name as Record<string, unknown>).familyName ?? "")].filter(Boolean).join(" ")
      : undefined;
  const passwordHash = await hashPassword(randomBytes(24).toString("base64url"));

  try {
    const outcome = await withWorkspaceLock(workspaceId, async (tx) => {
      const existing = await tx.user.findUnique({ where: { emailHash: emailHash(email) } });
      if (existing) {
        if (existing.status !== "ACTIVE") {
          throw new ApiHttpError("CONFLICT", "A user with that userName already exists.", false);
        }
        const membership = await tx.membership.findUnique({
          where: { workspaceId_userId: { workspaceId, userId: existing.id } },
        });
        if (membership) {
          throw new ApiHttpError("CONFLICT", "A user with that userName already exists.", false);
        }
        await assertSeatAvailable(tx, workspaceId);
        await tx.membership.create({ data: { workspaceId, userId: existing.id, role: defaultRole() } });
        await revokePendingInvitationsForEmail(tx, workspaceId, emailHash(email));
        return { user: existing, created: false };
      }
      await assertSeatAvailable(tx, workspaceId);
      const created = await tx.user.create({
        data: {
          email,
          emailHash: emailHash(email),
          passwordHash,
          name: name || null,
          platformRole: "USER",
          userType: "VENTURE_INVESTOR",
          emailVerifiedAt: new Date(), // the IdP asserted the identity
          status: body.active === false ? "SUSPENDED" : "ACTIVE",
        },
      });
      await tx.membership.create({ data: { workspaceId, userId: created.id, role: defaultRole() } });
      await revokePendingInvitationsForEmail(tx, workspaceId, emailHash(email));
      return { user: created, created: true };
    });
    await db.auditEvent.create({
      data: {
        action: "SCIM_USER_PROVISION",
        workspaceId,
        targetType: "USER",
        targetId: outcome.user.id,
        summary: `SCIM provisioned ${email}`,
      },
    });
    return { status: outcome.created ? 201 : 200, resource: toScim(outcome.user) };
  } catch (err) {
    if (err instanceof ApiHttpError) {
      const status = err.code === "PAYMENT_REQUIRED" ? 402 : err.code === "CONFLICT" ? 409 : 403;
      return { status, error: { status, detail: err.message } };
    }
    if (err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002") {
      return { status: 409, error: { status: 409, detail: "A user with that userName already exists." } };
    }
    throw err;
  }
}

export async function listScimUsers(query: {
  filter?: string | null;
  startIndex?: number;
  count?: number;
}): Promise<{ status: number; list?: Record<string, unknown>; error?: ScimError }> {
  const workspaceResult = await scimWorkspace();
  if ("error" in workspaceResult) return { status: workspaceResult.error.status, error: workspaceResult.error };
  const workspaceId = workspaceResult.workspaceId;

  const where: { emailHash?: string; memberships: { some: { workspaceId: string } } } = {
    memberships: { some: { workspaceId } },
  };
  if (query.filter) {
    const match = /^\s*userName\s+eq\s+"([^"]+)"\s*$/i.exec(query.filter);
    if (!match) {
      return { status: 400, error: { status: 400, detail: "Only the filter userName eq \"<email>\" is supported." } };
    }
    where.emailHash = emailHash(match[1].trim().toLowerCase());
  }
  const startIndex = Math.max(1, query.startIndex ?? 1);
  const count = Math.min(Math.max(query.count ?? 50, 1), 200);
  const [total, rows] = await Promise.all([
    db.user.count({ where }),
    db.user.findMany({ where, orderBy: { createdAt: "asc" }, skip: startIndex - 1, take: count }),
  ]);
  return {
    status: 200,
    list: {
      schemas: [SCIM_LIST_SCHEMA],
      totalResults: total,
      startIndex,
      itemsPerPage: rows.length,
      Resources: rows.map(toScim),
    },
  };
}

export async function getScimUser(id: string): Promise<{ status: number; resource?: ScimUserResource; error?: ScimError }> {
  const workspaceResult = await scimWorkspace();
  if ("error" in workspaceResult) return { status: workspaceResult.error.status, error: workspaceResult.error };
  const user = await db.user.findFirst({
    where: { id, memberships: { some: { workspaceId: workspaceResult.workspaceId } } },
  });
  if (!user) return { status: 404, error: { status: 404, detail: "User not found." } };
  return { status: 200, resource: toScim(user) };
}

/** Sets `active`; deactivation revokes sessions, API keys and pending auth state. */
async function setActive(id: string, active: boolean): Promise<{ status: number; resource?: ScimUserResource; error?: ScimError }> {
  const workspaceResult = await scimWorkspace();
  if ("error" in workspaceResult) return { status: workspaceResult.error.status, error: workspaceResult.error };
  const workspaceId = workspaceResult.workspaceId;

  const user = await db.user.findFirst({
    where: { id, memberships: { some: { workspaceId } } },
  });
  if (!user) return { status: 404, error: { status: 404, detail: "User not found." } };
  if (user.status === "DELETED") {
    return { status: 409, error: { status: 409, detail: "A deleted account cannot be changed by SCIM." } };
  }
  const updated = await db.user.update({ where: { id }, data: { status: active ? "ACTIVE" : "SUSPENDED" } });
  if (!active) {
    await Promise.all([
      db.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
      db.apiKey.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
      db.verificationToken.deleteMany({
        where: {
          OR: [
            { identifier: user.id, action: "MFA_CHALLENGE", usedAt: null },
            { identifier: { in: [user.email.trim().toLowerCase(), user.email] }, usedAt: null },
          ],
        },
      }),
    ]);
  }
  await db.auditEvent.create({
    data: {
      action: active ? "SCIM_USER_REACTIVATE" : "SCIM_USER_DEPROVISION",
      workspaceId,
      targetType: "USER",
      targetId: id,
      summary: `SCIM ${active ? "reactivated" : "suspended"} ${user.email}`,
    },
  });
  return { status: 200, resource: toScim(updated) };
}

export async function patchScimUser(id: string, body: Record<string, unknown>): Promise<{ status: number; resource?: ScimUserResource; error?: ScimError }> {
  const operations = Array.isArray(body.Operations) ? body.Operations : Array.isArray(body.operations) ? body.operations : null;
  if (!operations) return { status: 400, error: { status: 400, detail: "PATCH requires an Operations array." } };

  let active: boolean | null = null;
  for (const op of operations as Array<Record<string, unknown>>) {
    const opName = String(op.op ?? "").toLowerCase();
    if (opName !== "replace" && opName !== "add") continue;
    const path = String(op.path ?? "").toLowerCase();
    if (path === "active" && typeof op.value === "boolean") active = op.value;
    if (!path && op.value && typeof op.value === "object" && typeof (op.value as Record<string, unknown>).active === "boolean") {
      active = (op.value as Record<string, unknown>).active as boolean;
    }
  }
  if (active === null) {
    return { status: 400, error: { status: 400, detail: "Only active replacements are supported." } };
  }
  return setActive(id, active);
}

export async function deleteScimUser(id: string): Promise<{ status: number; error?: ScimError }> {
  const result = await setActive(id, false);
  if (result.error) return { status: result.status, error: result.error };
  return { status: 204 };
}
