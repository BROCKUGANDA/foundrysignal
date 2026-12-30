// Workspace invitations — shared helpers for the invitation lifecycle.
// Tokens are opaque random 32-byte values; only their sha256 hash is stored.
// Accepting requires an authenticated session whose email hash matches the
// invited email hash — an invitation is never transferable.

import { randomBytes } from "crypto";
import type { MembershipInvitation, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { sha256, emailHash } from "@/lib/auth/session";
import { ApiHttpError } from "@/lib/contracts/http";
import { recordAudit } from "@/lib/domain/shared/audit";
import { sendWorkspaceInvitationEmail } from "@/lib/domain/email/service";
import { type WorkspaceRole } from "@/lib/auth/context";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { assertSeatAvailable } from "./seats";

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000; // 7 days
export const WORKSPACE_ROLE_VALUES = ["OWNER", "ADMIN", "ANALYST", "VIEWER"] as const;

/** Caller-scoped rule: OWNER may invite any role; ADMIN may invite
 * ANALYST/VIEWER only (no privilege escalation above the caller). */
export function assertInviteRoleAllowed(callerRole: WorkspaceRole, invitedRole: WorkspaceRole): void {
  const allowed: Record<WorkspaceRole, WorkspaceRole[]> = {
    OWNER: ["OWNER", "ADMIN", "ANALYST", "VIEWER"],
    ADMIN: ["ANALYST", "VIEWER"],
    ANALYST: [],
    VIEWER: [],
  };
  const roles = Object.prototype.hasOwnProperty.call(allowed, callerRole) ? allowed[callerRole] : [];
  if (!roles.includes(invitedRole)) {
    throw new ApiHttpError(
      "FORBIDDEN",
      `Your ${callerRole} role cannot invite users as ${invitedRole}.`,
      false,
    );
  }
}

export function generateInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: sha256(token) };
}

export function normalizeInviteEmail(email: string): string {
  return email.trim().toLowerCase();
}

export interface CreatedInvitation {
  invitationId: string;
  acceptUrl: string;
  /** true when email delivery was attempted and configured */
  delivered: boolean;
  /** present only when delivery is not configured — dev convenience, never a secret channel */
  devLink: boolean;
  expiresAt: string;
}

export interface CreateInvitationInput {
  workspaceId: string;
  workspaceName: string;
  email: string;
  role: WorkspaceRole;
  createdById: string;
}

export interface PreparedInvitation {
  invitationId: string;
  workspaceId: string;
  acceptUrl: string;
  email: string;
  workspaceName: string;
  role: WorkspaceRole;
  expiresAt: string;
  token: string;
}

/**
 * Creates the invitation row inside the caller's workspace-lock transaction.
 * No external HTTP or audit write happens here; delivery runs after commit.
 */
export async function prepareInvitation(
  tx: Prisma.TransactionClient,
  input: CreateInvitationInput,
): Promise<PreparedInvitation> {
  const email = normalizeInviteEmail(input.email);
  const eHash = emailHash(email);

  const existingMember = await tx.membership.findFirst({
    where: { workspaceId: input.workspaceId, user: { emailHash: eHash } },
    select: { id: true },
  });
  if (existingMember) {
    throw new ApiHttpError("CONFLICT", "That user is already a member of this workspace.", false);
  }

  // Re-issuing supersedes any pending invitation for the same email.
  await tx.membershipInvitation.updateMany({
    where: { workspaceId: input.workspaceId, emailHash: eHash, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  const { token, tokenHash } = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  const invitation = await tx.membershipInvitation.create({
    data: {
      workspaceId: input.workspaceId,
      email,
      emailHash: eHash,
      role: input.role,
      tokenHash,
      expiresAt,
      createdById: input.createdById,
    },
  });

  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://foundrysignal.aiazimara.com").replace(/\/+$/, "");
  return {
    invitationId: invitation.id,
    workspaceId: input.workspaceId,
    acceptUrl: `${siteUrl}/auth?invite=${encodeURIComponent(token)}`,
    email,
    workspaceName: input.workspaceName,
    role: input.role,
    expiresAt: expiresAt.toISOString(),
    token,
  };
}

/** Sends the invitation email and writes the audit row after the DB commit. */
export async function deliverInvitation(prepared: PreparedInvitation, actorId: string): Promise<CreatedInvitation> {
  await recordAudit({
    actorId,
    workspaceId: prepared.workspaceId,
    action: "MEMBERSHIP_INVITE_CREATE",
    targetType: "WORKSPACE",
    targetId: prepared.workspaceId,
    summary: `Invitation issued for ${prepared.email} as ${prepared.role}`,
    metadata: { invitationId: prepared.invitationId, role: prepared.role },
  });

  const delivery = await sendWorkspaceInvitationEmail(prepared.email, prepared.token, prepared.workspaceName);
  if (delivery.delivered) {
    return { invitationId: prepared.invitationId, acceptUrl: "", delivered: true, devLink: false, expiresAt: prepared.expiresAt };
  }
  if (delivery.provider === "resend") {
    console.error(JSON.stringify({ level: "warn", component: "invitations", message: `invitation email delivery failed: ${delivery.reason}` }));
  } else {
    console.info(JSON.stringify({ level: "info", component: "invitations", message: "RESEND_API_KEY not configured; invitation accept link logged for operator", acceptUrl: prepared.acceptUrl }));
  }
  return {
    invitationId: prepared.invitationId,
    acceptUrl: prepared.acceptUrl,
    delivered: false,
    devLink: delivery.provider === "none",
    expiresAt: prepared.expiresAt,
  };
}

/** Revokes pending invitations for an email when membership arrives another way. */
export async function revokePendingInvitationsForEmail(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  emailHashValue: string,
): Promise<number> {
  const result = await tx.membershipInvitation.updateMany({
    where: { workspaceId, emailHash: emailHashValue, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

async function completeAcceptance(
  invitation: MembershipInvitation | null,
  input: { userId: string; userEmailHash: string; sessionId: string },
) {
  if (!invitation) {
    throw new ApiHttpError("NOT_FOUND", "Invitation not found or already used.", false);
  }
  if (invitation.revokedAt) {
    throw new ApiHttpError("FORBIDDEN", "This invitation has been revoked.", false);
  }
  if (invitation.acceptedAt) {
    throw new ApiHttpError("CONFLICT", "This invitation has already been accepted.", false);
  }
  if (invitation.expiresAt < new Date()) {
    throw new ApiHttpError("FORBIDDEN", "This invitation has expired. Ask a workspace administrator to re-issue it.", false);
  }
  if (invitation.emailHash !== input.userEmailHash) {
    throw new ApiHttpError("FORBIDDEN", "This invitation was issued to a different email address.", false);
  }

  const outcome = await withWorkspaceLock(invitation.workspaceId, async (tx) => {
    const current = await tx.membershipInvitation.findUnique({ where: { id: invitation.id } });
    if (!current || current.revokedAt || current.acceptedAt || current.expiresAt < new Date()) {
      throw new ApiHttpError("CONFLICT", "This invitation is no longer valid.", false);
    }
    const existing = await tx.membership.findUnique({
      where: { workspaceId_userId: { workspaceId: invitation.workspaceId, userId: input.userId } },
    });
    if (existing) {
      await tx.membershipInvitation.update({ where: { id: invitation.id }, data: { acceptedAt: new Date() } });
      return { alreadyMember: true as const };
    }
    await assertSeatAvailable(tx, invitation.workspaceId, { excludeInvitationId: invitation.id });
    const created = await tx.membership.create({
      data: { workspaceId: invitation.workspaceId, userId: input.userId, role: invitation.role },
    });
    await tx.membershipInvitation.update({
      where: { id: invitation.id },
      data: { acceptedAt: new Date() },
    });
    await tx.session.updateMany({
      where: { id: input.sessionId },
      data: { activeWsId: invitation.workspaceId },
    });
    return { alreadyMember: false as const, membership: created };
  });

  if (outcome.alreadyMember) {
    throw new ApiHttpError("CONFLICT", "You are already a member of this workspace.", false);
  }

  await recordAudit({
    actorId: input.userId,
    workspaceId: invitation.workspaceId,
    action: "MEMBERSHIP_INVITE_ACCEPT",
    targetType: "WORKSPACE",
    targetId: invitation.workspaceId,
    summary: `Invitation accepted (${invitation.role})`,
    metadata: { invitationId: invitation.id },
  });

  return { workspaceId: invitation.workspaceId, role: outcome.membership.role };
}

export async function acceptInvitation(input: { userId: string; userEmailHash: string; sessionId: string; token: string }) {
  const tokenHash = sha256(input.token);
  const invitation = await db.membershipInvitation.findUnique({ where: { tokenHash } });
  return completeAcceptance(invitation, input);
}

/** Accepts an invitation by id for the signed-in invitee (in-app invitation flow). */
export async function acceptInvitationById(input: {
  invitationId: string;
  userId: string;
  userEmailHash: string;
  sessionId: string;
}) {
  const invitation = await db.membershipInvitation.findUnique({ where: { id: input.invitationId } });
  return completeAcceptance(invitation, input);
}

export async function revokeInvitation(input: { invitationId: string; workspaceId: string; actorId: string }) {
  const outcome = await withWorkspaceLock(input.workspaceId, async (tx) => {
    const invitation = await tx.membershipInvitation.findUnique({ where: { id: input.invitationId } });
    if (!invitation || invitation.workspaceId !== input.workspaceId) {
      throw new ApiHttpError("NOT_FOUND", "Invitation not found.", false);
    }
    if (invitation.acceptedAt) {
      throw new ApiHttpError("CONFLICT", "Accepted invitations cannot be revoked.", false);
    }
    if (invitation.revokedAt) return { changed: false, email: invitation.email };
    const updated = await tx.membershipInvitation.updateMany({
      where: { id: invitation.id, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count !== 1) {
      const latest = await tx.membershipInvitation.findUnique({ where: { id: invitation.id } });
      if (latest?.acceptedAt) throw new ApiHttpError("CONFLICT", "Accepted invitations cannot be revoked.", false);
      return { changed: false, email: invitation.email };
    }
    return { changed: true, email: invitation.email };
  });

  if (outcome.changed) {
    await recordAudit({
      actorId: input.actorId,
      workspaceId: input.workspaceId,
      action: "MEMBERSHIP_INVITE_REVOKE",
      targetType: "WORKSPACE",
      targetId: input.workspaceId,
      summary: `Invitation revoked for ${outcome.email}`,
      metadata: { invitationId: input.invitationId },
    });
  }
  return { revoked: true };
}

export async function listPendingInvitations(workspaceId: string) {
  const invitations = await db.membershipInvitation.findMany({
    where: { workspaceId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  return invitations.map((i) => ({
    id: i.id,
    email: i.email,
    role: i.role,
    expiresAt: i.expiresAt.toISOString(),
    createdAt: i.createdAt.toISOString(),
  }));
}
