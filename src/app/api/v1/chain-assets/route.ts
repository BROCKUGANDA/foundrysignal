import { createHash } from "node:crypto";
import { z } from "zod";
import { ApiHttpError, handler, ok } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { canonicalizeChainAddress, getChainConfig } from "@/lib/chains/registry";
import { assertVentureVisible, findVisibleVenture } from "@/lib/domain/ventures/access";
import { collectionPriorityForWorkspace, enqueue } from "@/lib/jobs/queue";
import { rateLimit } from "@/lib/rate-limit";

const AddChainAssetSchema = z.object({
  ventureSlug: z.string().min(1).max(160),
  chainReference: z.string().min(1).max(64),
  address: z.string().min(32).max(64),
});

function parsePayload(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

/** Lists evidence-backed chain assets associated with a public venture dossier. */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const ventureSlug = req.nextUrl.searchParams.get("ventureSlug");
  const parsedSlug = z.string().min(1).max(160).safeParse(ventureSlug);
  if (!parsedSlug.success) throw new ApiHttpError("VALIDATION_FAILED", "A ventureSlug is required.", false);

  const visible = await findVisibleVenture(ctx, parsedSlug.data);
  if (!visible) throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
  const venture = visible.venture;

  const associations = await db.ventureChainAsset.findMany({
    where: { ventureId: venture.id, endedAt: null },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      chainAsset: {
        include: { observations: { orderBy: { observedAt: "desc" }, take: 1 } },
      },
      associationEvidence: { select: { id: true, provider: true, sourceType: true, title: true, contentHash: true, collectedAt: true, verification: true } },
    },
  });

  return {
    payload: ok({
      items: associations.map((association) => {
        const latest = association.chainAsset.observations[0] ?? null;
        return {
          associationId: association.id,
          associationStatus: association.associationStatus,
          associationCreatedAt: association.createdAt,
          associationEvidence: association.associationEvidence,
          asset: {
            id: association.chainAsset.id,
            namespace: association.chainAsset.namespace,
            chainReference: association.chainAsset.chainReference,
            canonicalAddress: association.chainAsset.canonicalAddress,
            standard: association.chainAsset.standard,
            identityStatus: association.chainAsset.identityStatus,
          },
          latestObservation: latest ? {
            id: latest.id,
            kind: latest.kind,
            provider: latest.provider,
            sourceIdentifier: latest.sourceIdentifier,
            collectedAt: latest.collectedAt,
            observedAt: latest.observedAt,
            slot: latest.slot?.toString() ?? null,
            blockNumber: latest.blockNumber?.toString() ?? null,
            blockHash: latest.blockHash,
            payload: parsePayload(latest.payloadJson),
            providerLimitations: latest.providerLimitations ? parsePayload(latest.providerLimitations) : [],
          } : null,
        };
      }),
    }, requestId),
  };
});

/** Adds an explicit, chain-qualified venture association and queues source collection. */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const body = await req.json().catch(() => ({}));
  const parsed = AddChainAssetSchema.safeParse(body);
  if (!parsed.success) throw new ApiHttpError("VALIDATION_FAILED", "Invalid chain asset association request.", false);

  const chain = getChainConfig(parsed.data.chainReference);
  if (!chain) throw new ApiHttpError("VALIDATION_FAILED", "Unsupported chain reference.", false);
  let canonicalAddress: string;
  try {
    canonicalAddress = canonicalizeChainAddress(chain.reference, parsed.data.address);
  } catch {
    throw new ApiHttpError("VALIDATION_FAILED", "Address is not valid for the selected chain.", false);
  }

  const quota = await rateLimit({ key: `chain-asset-association:${ctx.userId}`, limit: 6, windowMs: 60_000 });
  if (!quota.allowed) throw new ApiHttpError("RATE_LIMITED", "Too many chain asset associations. Try again shortly.", true);

  const venture = await db.venture.findUnique({
    where: { slug: parsed.data.ventureSlug },
    select: { id: true, slug: true, name: true, visibility: true, workspaceId: true },
  });
  if (!venture) throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
  await assertVentureVisible(ctx, venture);

  const createAssociation = () => db.$transaction(async (tx) => {
    const chainAsset = await tx.chainAsset.upsert({
      where: {
        namespace_chainReference_canonicalAddress: {
          namespace: chain.namespace,
          chainReference: chain.reference,
          canonicalAddress,
        },
      },
      update: {},
      create: {
        namespace: chain.namespace,
        chainReference: chain.reference,
        canonicalAddress,
        standard: chain.namespace === "solana" ? "SPL_TOKEN_OR_TOKEN_2022" : "ERC20_INTERFACE",
        identityStatus: "QUALIFIED",
      },
    });
    const activeKey = `${venture.id}:${chainAsset.id}`;
    const existing = await tx.ventureChainAsset.findUnique({ where: { activeKey } });
    if (existing) return { venture, chainAsset, association: existing, created: false };

    const evidencePayload = {
      ventureSlug: venture.slug,
      chainReference: chain.reference,
      canonicalAddress,
      association: "CLAIMED",
      submittedBy: ctx.userId,
    };
    const payloadJson = JSON.stringify(evidencePayload);
    const contentHash = createHash("sha256").update(payloadJson).digest("hex");
    const evidence = await tx.evidenceSource.create({
      data: {
        ventureId: venture.id,
        entityType: "TOKEN",
        entityId: chainAsset.id,
        provider: "USER_SUBMITTED",
        sourceType: "CHAIN_ASSET_ASSOCIATION",
        title: `User-submitted ${chain.reference} asset association for ${venture.name}`,
        contentHash,
        collectorVersion: "fs-chain-assets-1",
        transformationVersion: "1",
        observationTime: new Date(),
        verification: "SELF_ASSERTED",
        explanation: "A workspace analyst associated this chain-qualified asset with the venture; chain metadata does not independently confirm the relationship.",
      },
    });
    await tx.evidenceSnapshot.create({
      data: { sourceId: evidence.id, payload: payloadJson, contentHash, sizeBytes: Buffer.byteLength(payloadJson) },
    });
    const association = await tx.ventureChainAsset.create({
      data: {
        ventureId: venture.id,
        chainAssetId: chainAsset.id,
        associationStatus: "CLAIMED",
        associationEvidenceId: evidence.id,
        activeKey,
      },
    });
    await tx.auditEvent.create({
      data: {
        actorId: ctx.userId,
        workspaceId: ctx.workspaceId,
        action: "CHAIN_ASSET_ASSOCIATED",
        targetType: "VentureChainAsset",
        targetId: association.id,
        summary: `Associated ${chain.reference} asset ${canonicalAddress} with venture ${venture.slug}`,
        metadata: JSON.stringify({ chainAssetId: chainAsset.id, associationEvidenceId: evidence.id }),
      },
    });
    return { venture, chainAsset, association, created: true };
  });

  let result: Awaited<ReturnType<typeof createAssociation>>;
  try {
    result = await createAssociation();
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? (error as { code?: string }).code : null;
    if (code !== "P2002") throw error;
    const chainAsset = await db.chainAsset.findUnique({
      where: {
        namespace_chainReference_canonicalAddress: {
          namespace: chain.namespace,
          chainReference: chain.reference,
          canonicalAddress,
        },
      },
    });
    if (!chainAsset) throw error;
    const association = await db.ventureChainAsset.findUnique({ where: { activeKey: `${venture.id}:${chainAsset.id}` } });
    if (!association) throw error;
    result = { venture, chainAsset, association, created: false };
  }

  let collectionJobId: string | null = null;
  const freshSince = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const freshObservation = await db.chainAssetObservation.findFirst({
    where: { chainAssetId: result.chainAsset.id, collectedAt: { gte: freshSince } },
    select: { id: true },
  });
  if (!freshObservation) {
    try {
      const collectionPriority = await collectionPriorityForWorkspace(ctx.workspaceId);
      collectionJobId = await enqueue({
        kind: "collect_chain_asset",
        priority: collectionPriority,
        idempotencyKey: `collect-chain-asset:${result.chainAsset.id}:${Math.floor(Date.now() / 60_000)}`,
        payload: { chainAssetId: result.chainAsset.id },
        maxAttempts: 3,
        timeoutMs: 45_000,
      });
    } catch {
      // The association is durable; the operator can requeue collection from the job console.
    }
  }

  return {
    payload: ok({
      assetId: result.chainAsset.id,
      associationId: result.association.id,
      created: result.created,
      identityStatus: result.chainAsset.identityStatus,
      collectionJobId,
      collectionState: freshObservation ? "FRESH" : collectionJobId ? "QUEUED" : "QUEUE_UNAVAILABLE",
    }, requestId),
    status: result.created ? 201 : 200,
  };
});