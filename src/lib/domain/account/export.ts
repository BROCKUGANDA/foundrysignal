/**
 * Account data export (portability).
 *
 * Returns only data the caller owns, and deliberately omits every credential:
 * password hash, session token hashes, MFA secret/recovery codes and API key
 * hashes are never included. BigInt columns are rendered as strings so the
 * result is plain JSON.
 */

import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";

export const ACCOUNT_EXPORT_VERSION = 1;

export async function exportAccountData(userId: string) {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user) throw new ApiHttpError("NOT_FOUND", "Account not found.", false);

  const [memberships, sessions, wallets, mfa, practice, attestations, researchRuns, transactions, apiKeys, auditEvents] =
    await Promise.all([
      db.membership.findMany({ where: { userId }, include: { workspace: true }, orderBy: { createdAt: "asc" } }),
      db.session.findMany({
        where: { userId },
        select: { id: true, activeWsId: true, expiresAt: true, lastSeenAt: true, revokedAt: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
      db.walletAccount.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      db.mfaCredential.findUnique({
        where: { userId },
        select: { enabled: true, enrolledAt: true, createdAt: true },
      }),
      db.practiceTransaction.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      db.onchainAttestation.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      db.researchRun.findMany({
        where: { userId },
        select: { id: true, workspaceId: true, ventureId: true, question: true, status: true, createdAt: true, finishedAt: true },
        orderBy: { createdAt: "asc" },
      }),
      db.transactionRecord.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      db.apiKey.findMany({
        where: { userId },
        select: { id: true, name: true, prefix: true, scopes: true, lastUsedAt: true, revokedAt: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
      db.auditEvent.findMany({
        where: { actorId: userId },
        select: { action: true, targetType: true, targetId: true, summary: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
    ]);

  return {
    formatVersion: ACCOUNT_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    note: "Your own account data. Credentials (password hash, session tokens, MFA secret, recovery codes, API key hashes) are deliberately excluded.",
    account: {
      id: user.id,
      email: user.email,
      name: user.name,
      platformRole: user.platformRole,
      userType: user.userType,
      status: user.status,
      emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
      termsAcceptedAt: user.termsAcceptedAt?.toISOString() ?? null,
      termsVersion: user.termsVersion,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
      deletedAt: user.deletedAt?.toISOString() ?? null,
    },
    memberships: memberships.map((membership) => ({
      workspaceId: membership.workspaceId,
      workspaceName: membership.workspace.name,
      workspaceKind: membership.workspace.kind,
      role: membership.role,
      joinedAt: membership.createdAt.toISOString(),
    })),
    sessions: sessions.map((session) => ({
      id: session.id,
      activeWorkspaceId: session.activeWsId,
      createdAt: session.createdAt.toISOString(),
      lastSeenAt: session.lastSeenAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      revokedAt: session.revokedAt?.toISOString() ?? null,
    })),
    wallets: wallets.map((wallet) => ({
      address: wallet.address,
      label: wallet.label,
      createdAt: wallet.createdAt.toISOString(),
      lastUsedAt: wallet.lastUsedAt?.toISOString() ?? null,
    })),
    mfa: mfa
      ? { enabled: mfa.enabled, enrolledAt: mfa.enrolledAt?.toISOString() ?? null, createdAt: mfa.createdAt.toISOString() }
      : { enabled: false, enrolledAt: null, createdAt: null },
    practiceTransactions: practice.map((row) => ({
      id: row.id,
      network: row.network,
      wallet: row.wallet,
      destination: row.destination,
      lamports: row.lamports.toString(),
      status: row.status,
      signature: row.signature,
      error: row.error,
      createdAt: row.createdAt.toISOString(),
    })),
    attestations: attestations.map((row) => ({
      id: row.id,
      chain: row.chain,
      network: row.network,
      programId: row.programId,
      wallet: row.wallet,
      digest: row.digest,
      kind: row.kind,
      uriHash: row.uriHash,
      attestationAddress: row.attestationAddress,
      signature: row.signature,
      status: row.status,
      error: row.error,
      createdAt: row.createdAt.toISOString(),
    })),
    researchRuns: researchRuns.map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      ventureId: row.ventureId,
      question: row.question,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      finishedAt: row.finishedAt?.toISOString() ?? null,
    })),
    transactions: transactions.map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      inputMint: row.inputMint,
      outputMint: row.outputMint,
      inAmount: row.inAmount,
      outAmount: row.outAmount,
      slippageBps: row.slippageBps,
      signature: row.signature,
      failureReason: row.failureReason,
      createdAt: row.createdAt.toISOString(),
    })),
    apiKeys: apiKeys.map((row) => ({
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scopes: row.scopes,
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
    auditEvents: auditEvents.map((row) => ({
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      summary: row.summary,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
