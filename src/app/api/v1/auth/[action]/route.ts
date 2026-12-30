import { randomBytes } from "crypto";
import { z } from "zod";
import { handler, ApiHttpError } from "@/lib/contracts/http";
import { acceptTerms, registerUser, loginUser, logoutUser, requestVerificationEmail } from "@/lib/auth/service";
import { requireAuth } from "@/lib/auth/context";
import { promoteBootstrapAdminIfEligible } from "@/lib/auth/bootstrap-admin";
import { resolveSession, sha256, emailHash, hashPassword } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { sendPasswordResetEmail } from "@/lib/domain/email/service";
import { recordAudit } from "@/lib/domain/shared/audit";
import { withSerializableRetry } from "@/lib/domain/shared/tx";
import { clientIp } from "@/lib/auth/client-ip";
import { verifyMfaChallenge } from "@/lib/auth/mfa";
import { createWalletChallenge, verifyWalletChallenge } from "@/lib/auth/wallet";
import { acceptInvitation } from "@/lib/domain/workspaces/invitations";
import { rateLimit } from "@/lib/rate-limit";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

function meta(requestId: string) {
  return { requestId, timestamp: new Date().toISOString(), version: "v1" };
}

const VerifySchema = z.object({ token: z.string().min(16).max(512) });
const ResetSchema = z.object({
  token: z.string().min(16).max(512),
  password: z.string().min(10, "Password must be at least 10 characters.").max(200),
});
const RequestResetSchema = z.object({ email: z.string().max(320) });
const MfaVerifySchema = z.object({
  challenge: z.string().min(16).max(512),
  code: z.string().regex(/^\d{6,8}$/).optional(),
  recoveryCode: z.string().min(8).max(64).optional(),
  workspaceId: z.string().min(1).max(64).optional(),
});
const WalletChallengeSchema = z.object({
  address: z.string().min(32).max(44),
});
const WalletVerifySchema = z.object({
  nonce: z.string().regex(/^[a-f0-9]{32}$/),
  address: z.string().min(32).max(44),
  // 64-byte Ed25519 signature, base64. Upper bound leaves room for padding.
  signature: z.string().min(64).max(512),
  signedMessage: z.string().max(8192).optional(),
});

/**
 * Canonical origin for the SIWS domain binding. Configured site URL wins;
 * request headers are only a development fallback, never in production.
 */
function challengeOrigin(req: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "NEXT_PUBLIC_SITE_URL must be set for wallet sign-in.", false);
  }
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.nextUrl.protocol.replace(":", "");
  const host =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    req.headers.get("host") ||
    req.nextUrl.host;
  return `${proto}://${host}`;
}

/** Consumes a VERIFY_EMAIL token and marks the account's email verified.
 * Already-used tokens are treated as success (mail clients may prefetch
 * links), but expired or unknown tokens fail honestly. */
async function verifyEmailToken(body: unknown) {
  const parsed = VerifySchema.safeParse(body);
  if (!parsed.success) throw new ApiHttpError("VALIDATION_FAILED", "A verification token is required.", false);
  const tokenHash = sha256(parsed.data.token);
  const record = await db.verificationToken.findUnique({ where: { tokenHash } });
  if (!record || record.action !== "VERIFY_EMAIL") {
    throw new ApiHttpError("VALIDATION_FAILED", "Invalid verification token.", false);
  }
  const account = await db.user.findUnique({ where: { emailHash: emailHash(record.identifier) } });
  if (!account) throw new ApiHttpError("VALIDATION_FAILED", "Invalid verification token.", false);
  if (account.status !== "ACTIVE") {
    throw new ApiHttpError("FORBIDDEN", "This account is not active.", false);
  }
  if (record.usedAt) {
    if (account.emailVerifiedAt) await promoteBootstrapAdminIfEligible(account).catch(() => undefined);
    return { verified: true, alreadyUsed: true };
  }
  if (record.expires < new Date()) {
    throw new ApiHttpError("VALIDATION_FAILED", "This verification link has expired. Register again to receive a fresh one.", false);
  }
  const outcome = await withSerializableRetry(async (tx) => {
    const claim = await tx.verificationToken.updateMany({
      where: { id: record.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (claim.count === 0) return { alreadyUsed: true, userId: null as string | null };
    const user = await tx.user.findUnique({ where: { id: account.id } });
    if (user && !user.emailVerifiedAt) {
      await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
      return { alreadyUsed: false, userId: user.id };
    }
    return { alreadyUsed: false, userId: user?.id ?? null };
  });
  if (!outcome.alreadyUsed && outcome.userId) {
    await recordAudit({ actorId: outcome.userId, action: "AUTH_EMAIL_VERIFY", targetType: "USER", targetId: outcome.userId, summary: "Email verified" });
  }
  if (outcome.userId) {
    const verified = await db.user.findUnique({ where: { id: outcome.userId } }).catch(() => null);
    if (verified) await promoteBootstrapAdminIfEligible(verified).catch(() => undefined);
  }
  return { verified: true, alreadyUsed: outcome.alreadyUsed };
}

/** Consumes a PASSWORD_RESET token: sets the new password and revokes every
 * existing session for the account. */
async function resetPasswordWithToken(body: unknown) {
  const parsed = ResetSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error?.issues?.[0]?.message ?? "A token and a password of at least 10 characters are required.";
    throw new ApiHttpError("VALIDATION_FAILED", issue, false);
  }
  const tokenHash = sha256(parsed.data.token);
  const record = await db.verificationToken.findUnique({ where: { tokenHash } });
  if (!record || record.action !== "PASSWORD_RESET") {
    throw new ApiHttpError("VALIDATION_FAILED", "Invalid password-reset token.", false);
  }
  if (record.usedAt) throw new ApiHttpError("VALIDATION_FAILED", "This reset link has already been used. Request a new one.", false);
  if (record.expires < new Date()) {
    throw new ApiHttpError("VALIDATION_FAILED", "This reset link has expired. Request a new one.", false);
  }
  const user = await db.user.findUnique({ where: { emailHash: emailHash(record.identifier) } });
  if (!user || user.status !== "ACTIVE") {
    throw new ApiHttpError("VALIDATION_FAILED", "This reset link is no longer valid.", false);
  }
  const passwordHash = await hashPassword(parsed.data.password);
  await withSerializableRetry(async (tx) => {
    const claim = await tx.verificationToken.updateMany({
      where: { id: record.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (claim.count !== 1) {
      throw new ApiHttpError("CONFLICT", "This reset link has already been used. Request a new one.", false);
    }
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
    await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    // A challenge issued before the reset must not survive the credential change.
    await tx.verificationToken.deleteMany({
      where: { identifier: user.id, action: "MFA_CHALLENGE", usedAt: null },
    });
  });
  await recordAudit({
    actorId: user.id,
    action: "AUTH_PASSWORD_RESET",
    targetType: "USER",
    targetId: user.id,
    summary: "Password reset via emailed link; all sessions revoked",
  });
  return { reset: true };
}

/** Self-service reset request. Always responds success so the endpoint never
 * reveals which emails have accounts. */
async function requestPasswordReset(body: unknown) {
  const parsed = RequestResetSchema.safeParse(body);
  if (!parsed.success) throw new ApiHttpError("VALIDATION_FAILED", "A valid email address is required.", false);
  const email = z.string().email().parse(parsed.data.email.trim().toLowerCase());
  const throttle = await rateLimit({ key: `reset:${emailHash(email)}`, limit: 3, windowMs: 15 * 60 * 1000 });
  if (!throttle.allowed) return { sent: true };
  const user = await db.user.findUnique({ where: { emailHash: emailHash(email) } });
  if (user && user.status === "ACTIVE") {
    const token = randomBytes(32).toString("base64url");
    await db.verificationToken.deleteMany({
      where: { identifier: email, action: "PASSWORD_RESET", usedAt: null },
    });
    await db.verificationToken.create({
      data: {
        identifier: email,
        tokenHash: sha256(token),
        action: "PASSWORD_RESET",
        expires: new Date(Date.now() + 60 * 60 * 1000), // 1 hour
      },
    });
    const result = await sendPasswordResetEmail(email, token);
    if (!result.delivered) {
      console.error(JSON.stringify({ level: "warn", component: "auth", message: `password reset email not delivered: ${result.reason ?? "unknown"}` }));
    }
  }
  return { sent: true };
}

export const POST = handler(async ({ req, requestId }) => {
  const action = req.nextUrl.pathname.split("/").pop();
  const body = await req.json().catch(() => ({}));

  if (action === "register") {
    const result = await registerUser(body, clientIp(req));
    return { payload: { success: true, data: result, metadata: meta(requestId) } };
  }
  if (action === "login") {
    const result = await loginUser(body, clientIp(req));
    return { payload: { success: true, data: result, metadata: meta(requestId) } };
  }
  if (action === "logout") {
    const session = await resolveSession();
    await logoutUser(session?.userId);
    return { payload: { success: true, data: { ok: true }, metadata: meta(requestId) } };
  }
  if (action === "wallet-challenge") {
    const parsed = WalletChallengeSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiHttpError("VALIDATION_FAILED", "A connected wallet address is required.", false);
    }
    // A signed-in caller gets a LINK challenge; an anonymous caller gets a
    // SIGN_IN challenge that can only succeed for an already-linked wallet.
    const session = await resolveSession();
    const challenge = await createWalletChallenge({
      address: parsed.data.address,
      origin: challengeOrigin(req),
      userId: session?.userId ?? null,
    });
    return { payload: { success: true, data: challenge, metadata: meta(requestId) } };
  }
  if (action === "wallet-verify") {
    const parsed = WalletVerifySchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiHttpError("VALIDATION_FAILED", "nonce, address and a base64 signature are required.", false);
    }
    const result = await verifyWalletChallenge(parsed.data);
    return {
      payload: {
        success: true,
        data: {
          address: result.address,
          linkedNow: result.linkedNow,
          signedIn: result.signedIn,
          mfaRequired: result.mfaRequired,
          mfaChallenge: result.mfaChallenge,
        },
        metadata: meta(requestId),
      },
    };
  }
  if (action === "verify") {
    const result = await verifyEmailToken(body);
    return { payload: { success: true, data: result, metadata: meta(requestId) } };
  }
  if (action === "reset") {
    const result = await resetPasswordWithToken(body);
    return { payload: { success: true, data: result, metadata: meta(requestId) } };
  }
  if (action === "request-reset") {
    const result = await requestPasswordReset(body);
    return { payload: { success: true, data: result, metadata: meta(requestId) } };
  }
  if (action === "request-verification") {
    const result = await requestVerificationEmail(body);
    return { payload: { success: true, data: result, metadata: meta(requestId) } };
  }
  if (action === "accept-terms") {
    const session = await resolveSession();
    if (!session) throw new ApiHttpError("UNAUTHENTICATED", "Authentication required.", false);
    const result = await acceptTerms(session.userId, body);
    const ctx = await requireAuth({ allowUnacceptedTerms: true });
    return {
      payload: {
        success: true,
        data: { ...result, workspaceRole: ctx.workspaceRole, activeWorkspaceId: ctx.workspaceId },
        metadata: meta(requestId),
      },
    };
  }
  if (action === "mfa-challenge") {
    // Used only after an OAuth sign-in that needs a second factor: the
    // callback delivered the challenge in an HttpOnly cookie, never in a URL.
    const jar = await cookies();
    const pending = jar.get("fs_oauth_challenge")?.value;
    if (!pending) {
      throw new ApiHttpError("NOT_FOUND", "There is no pending second-factor challenge.", false);
    }
    jar.delete("fs_oauth_challenge");
    return { payload: { success: true, data: { challenge: pending }, metadata: meta(requestId) } };
  }
  if (action === "mfa-verify") {
    const parsed = MfaVerifySchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiHttpError("VALIDATION_FAILED", "A challenge and a six-digit code or a recovery code are required.", false);
    }
    const jar = await cookies();
    const mfaWorkspace = jar.get("fs_mfa_workspace")?.value;
    const pendingInvite = jar.get("fs_pending_invite")?.value;
    const result = await verifyMfaChallenge({
      challenge: parsed.data.challenge,
      code: parsed.data.code,
      recoveryCode: parsed.data.recoveryCode,
      ip: clientIp(req),
      workspaceId: mfaWorkspace || parsed.data.workspaceId,
    });
    let inviteAccepted = false;
    let workspaceId = result.workspaceId;
    if (pendingInvite) {
      try {
        const accepted = await acceptInvitation({
          userId: result.userId,
          userEmailHash: result.userEmailHash,
          sessionId: result.sessionId,
          token: pendingInvite,
        });
        inviteAccepted = true;
        workspaceId = accepted.workspaceId;
      } catch (err) {
        console.info(JSON.stringify({ level: "info", component: "auth", message: `pending invitation acceptance failed after MFA: ${String(err)}` }));
      }
    }
    jar.delete("fs_mfa_workspace");
    jar.delete("fs_pending_invite");
    return {
      payload: {
        success: true,
        data: { userId: result.userId, workspaceId, method: result.method, inviteAccepted },
        metadata: meta(requestId),
      },
    };
  }
  return {
    payload: {
      success: false,
      error: { code: "NOT_FOUND", message: "Unknown auth action", retryable: false, requestId },
      metadata: meta(requestId),
    },
    status: 404,
  };
});

export const GET = handler(async ({ requestId }) => {
  const session = await resolveSession();
  return {
    payload: {
      success: true,
      data: { authenticated: !!session, userId: session?.userId ?? null, expiresAt: session?.expiresAt ?? null },
      metadata: meta(requestId),
    },
  };
});
