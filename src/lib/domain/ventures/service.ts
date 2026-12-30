// Venture registry domain service. No fabricated data — the registry grows
// only through real ingestion or admin entry.

import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { slugifyVenture } from "@/lib/domain/shared/slug";
import { recordAudit } from "@/lib/domain/shared/audit";
import { recordEvidence, getOrCreateCanonicalClaim } from "@/lib/domain/evidence/engine";
import { collectionPriorityForWorkspace, enqueue } from "@/lib/jobs/queue";
import { isValidSolanaAddress } from "@/lib/providers/solana";
import { ApiHttpError } from "@/lib/contracts/http";
import { dossierAccessLevel, getEntitlements, planLimit } from "@/lib/domain/billing/entitlements";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { z } from "zod";

export const VENTURE_CATEGORIES = ["DEFI", "INFRA", "DEVTOOLS", "PAYMENTS", "CONSUMER", "GAMING", "RWA", "OTHER"] as const;

export const CreateVentureSchema = z.object({
  name: z.string().min(2).max(120),
  tagline: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  category: z.enum(VENTURE_CATEGORIES).default("OTHER"),
  websiteUrl: z.string().url().max(500).optional().or(z.literal("")),
  githubOrgUrl: z.string().url().max(500).optional().or(z.literal("")),
  githubRepoUrl: z.string().url().max(500).optional().or(z.literal("")),
  xHandle: z.string().max(80).optional().or(z.literal("")),
  mint: z.string().max(64).optional().or(z.literal("")),
  visibility: z.enum(["PUBLIC", "WORKSPACE"]).default("PUBLIC"),
});

export function parseGithubEntity(urlStr: string): { kind: "ORG" | "REPO"; owner: string; repo?: string; orgId: string } | null {
  try {
    const u = new URL(urlStr);
    if (u.hostname !== "github.com" && u.hostname !== "www.github.com") return null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length === 0) return null;
    const owner = parts[0].replace(/^@/, "");
    if (!owner) return null;
    if (parts.length >= 2 && parts[1] && parts[1] !== "orgs" && parts[1] !== "repositories") {
      return { kind: "REPO", owner, repo: parts[1].replace(/\.git$/, ""), orgId: owner };
    }
    return { kind: "ORG", owner, orgId: owner };
  } catch {
    return null;
  }
}

export function normalizeWebsite(urlStr: string): { domain: string; url: string } | null {
  try {
    const u = new URL(urlStr.startsWith("http") ? urlStr : `https://${urlStr}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const domain = u.hostname.replace(/^www\./, "").toLowerCase();
    if (!domain.includes(".")) return null;
    if (["localhost", "127.0.0.1", "0.0.0.0", "169.254.169.254"].includes(domain)) return null;
    return { domain, url: `https://${domain}` };
  } catch {
    return null;
  }
}

export interface CreateVentureResult {
  ventureId: string;
  slug: string;
  jobs: string[];
  identities: Array<{ type: string; externalId: string }>;
  /** true when a venture with the same normalized website identity already existed */
  existing: boolean;
}

/** Attach an identity to a venture if it does not already carry it. Returns true when newly attached. */
async function attachIdentityIfMissing(
  ventureId: string,
  identityType: string,
  externalId: string,
  url: string
): Promise<boolean> {
  const clash = await db.ventureIdentity.findUnique({
    where: { ventureId_identityType_externalId: { ventureId, identityType, externalId } },
  });
  if (clash) return false;
  try {
    await db.ventureIdentity.create({
      data: { ventureId, identityType, externalId, url, confidence: "SELF_ASSERTED" },
    });
    return true;
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002") return false;
    throw err;
  }
}

function isUniqueError(err: unknown): boolean {
  return !!err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002";
}

export async function createVenture(input: unknown, actorId: string, opts?: { workspaceId?: string }): Promise<CreateVentureResult> {
  const parsed = CreateVentureSchema.parse(input);
  const name = parsed.name.trim();
  const collectionPriority = opts?.workspaceId ? await collectionPriorityForWorkspace(opts.workspaceId) : 0;
  if (parsed.visibility === "WORKSPACE") {
    if (!opts?.workspaceId) {
      throw new ApiHttpError("VALIDATION_FAILED", "Workspace-private ventures require an active workspace.", false);
    }
    const entitlements = await getEntitlements(opts.workspaceId);
    if (dossierAccessLevel(entitlements) !== "FULL") {
      throw new ApiHttpError("PAYMENT_REQUIRED", "Workspace-private dossiers require Full dossier access. Upgrade your plan.", false, {
        feature: "dossierAccess",
      });
    }
  }

  const website = parsed.websiteUrl ? normalizeWebsite(parsed.websiteUrl) : null;
  if (parsed.websiteUrl && !website) {
    throw new ApiHttpError("BAD_REQUEST", "Website URL could not be normalized.", false);
  }
  const ghOrg = parsed.githubOrgUrl ? parseGithubEntity(parsed.githubOrgUrl) : null;
  const ghRepo = parsed.githubRepoUrl ? parseGithubEntity(parsed.githubRepoUrl) : null;
  if (parsed.githubOrgUrl && (!ghOrg || ghOrg.kind !== "ORG")) {
    throw new ApiHttpError("BAD_REQUEST", "GitHub organization URL must be https://github.com/<org>.", false);
  }
  if (parsed.githubRepoUrl && (!ghRepo || ghRepo.kind !== "REPO")) {
    throw new ApiHttpError("BAD_REQUEST", "GitHub repository URL must be https://github.com/<owner>/<repo>.", false);
  }
  if (parsed.mint && !isValidSolanaAddress(parsed.mint)) {
    throw new ApiHttpError("BAD_REQUEST", "Token mint is not a valid Solana address.", false);
  }

  const bucket = Math.floor(Date.now() / 300_000);
  const matchExisting = async (canonical: {
    id: string;
    slug: string;
    visibility: string;
    workspaceId: string | null;
  }): Promise<CreateVentureResult> => {
    if (canonical.visibility !== "PUBLIC" && canonical.workspaceId !== opts?.workspaceId) {
      throw new ApiHttpError("CONFLICT", "That website is already registered to another workspace.", false);
    }
    const attached: Array<{ type: string; externalId: string }> = [];
    if (await attachIdentityIfMissing(canonical.id, "WEBSITE", website!.domain, website!.url)) {
      attached.push({ type: "WEBSITE", externalId: website!.domain });
    }
    if (ghOrg && (await attachIdentityIfMissing(canonical.id, "GITHUB_ORG", ghOrg.owner, `https://github.com/${ghOrg.owner}`))) {
      attached.push({ type: "GITHUB_ORG", externalId: ghOrg.owner });
    }
    if (ghRepo && (await attachIdentityIfMissing(canonical.id, "GITHUB_REPO", `${ghRepo.owner}/${ghRepo.repo}`, `https://github.com/${ghRepo.owner}/${ghRepo.repo}`))) {
      attached.push({ type: "GITHUB_REPO", externalId: `${ghRepo.owner}/${ghRepo.repo}` });
    }
    if (parsed.xHandle) {
      const handle = parsed.xHandle.replace(/^@/, "");
      if (handle && (await attachIdentityIfMissing(canonical.id, "X", handle, `https://x.com/${handle}`))) {
        attached.push({ type: "X", externalId: handle });
      }
    }

    let mintNewlyAssociated = false;
    if (parsed.mint) {
      const existingMint = await db.tokenAsset.findUnique({ where: { mint: parsed.mint }, select: { ventureId: true } });
      if (existingMint && existingMint.ventureId !== canonical.id) {
        throw new ApiHttpError("CONFLICT", "That token mint is already associated with another venture.", false);
      }
      if (!existingMint) {
        await db.tokenAsset.create({
          data: { ventureId: canonical.id, mint: parsed.mint, association: "CLAIMED" },
        });
        mintNewlyAssociated = true;
      }
    }

    const jobs: string[] = [];
    if (attached.some((i) => i.type === "WEBSITE")) {
      jobs.push(
        await enqueue({
          kind: "collect_website",
          priority: collectionPriority,
          idempotencyKey: `collect_website:${canonical.id}:${website!.domain}:${bucket}`,
          payload: { ventureId: canonical.id, url: website!.url },
        })
      );
    }
    if (attached.some((i) => i.type === "GITHUB_REPO") && ghRepo) {
      jobs.push(
        await enqueue({
          kind: "collect_github_repo",
          priority: collectionPriority,
          idempotencyKey: `collect_gh_repo:${canonical.id}:${ghRepo.owner}/${ghRepo.repo}:${bucket}`,
          payload: { ventureId: canonical.id, owner: ghRepo.owner, repo: ghRepo.repo },
        })
      );
    } else if (attached.some((i) => i.type === "GITHUB_ORG") && ghOrg) {
      jobs.push(
        await enqueue({
          kind: "collect_github_org",
          priority: collectionPriority,
          idempotencyKey: `collect_gh_org:${canonical.id}:${ghOrg.owner}:${bucket}`,
          payload: { ventureId: canonical.id, org: ghOrg.owner, maxRepos: 3 },
        })
      );
    }
    if (mintNewlyAssociated && parsed.mint) {
      jobs.push(
        await enqueue({
          kind: "collect_solana_mint",
          priority: collectionPriority,
          idempotencyKey: `collect_sol_mint:${canonical.id}:${parsed.mint}:${bucket}`,
          payload: { ventureId: canonical.id, mint: parsed.mint },
        }),
        await enqueue({
          kind: "collect_market_snapshot",
          priority: collectionPriority,
          idempotencyKey: `market_snap:${canonical.id}:${parsed.mint}:${bucket}`,
          payload: { ventureId: canonical.id, mint: parsed.mint },
        })
      );
    }

    if (attached.length > 0) {
      await db.ventureHistoryEvent.create({
        data: {
          ventureId: canonical.id,
          kind: "IDENTITY_LINKED",
          summary: `Re-submission attached identity links: ${attached.map((i) => i.type).join(", ")}`,
        },
      });
    }
    await recordAudit({
      actorId,
      workspaceId: opts?.workspaceId ?? null,
      action: "VENTURE_DEDUP_MATCH",
      targetType: "VENTURE",
      targetId: canonical.id,
      summary: `Re-submission matched existing venture ${canonical.slug}${attached.length ? ` (attached ${attached.length} identity link(s))` : ""}`,
    });
    return { ventureId: canonical.id, slug: canonical.slug, jobs, identities: attached, existing: true };
  };

  // Venture-level identity dedup (registry integrity): a normalized website
  // maps to exactly one venture. A re-submission attaches missing identities
  // to the canonical dossier and enqueues collectors only for what is new.
  if (website) {
    const canonical = await db.venture.findUnique({ where: { websiteKey: website.domain } });
    if (canonical) return matchExisting(canonical);
  }

  if (parsed.mint) {
    const existingMint = await db.tokenAsset.findUnique({ where: { mint: parsed.mint }, select: { ventureId: true } });
    if (existingMint) {
      throw new ApiHttpError("CONFLICT", "That token mint is already associated with another venture.", false);
    }
  }

  // Plan quota: ventureRegistrations caps new workspace registrations. Members
  // share the workspace cap; dedup re-submissions never consume quota. The
  // count+create runs under the workspace row lock so concurrent requests
  // cannot overshoot the limit.
  type VentureClient = Pick<Prisma.TransactionClient, "venture">;
  const createRow = async (tx: VentureClient) => {
    const base = slugifyVenture(name);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const slug = attempt === 0 ? base : `${base}-${Date.now().toString(36).slice(-4)}${attempt}`;
      try {
        return await tx.venture.create({
          data: {
            name,
            slug,
            tagline: parsed.tagline?.trim() || null,
            description: parsed.description?.trim() || null,
            category: parsed.category,
            website: website?.url ?? null,
            websiteKey: website?.domain ?? null,
            createdById: actorId,
            workspaceId: opts?.workspaceId ?? null,
            visibility: parsed.visibility,
            source: "USER_SUBMITTED",
          },
        });
      } catch (err) {
        if (isUniqueError(err) && attempt < 3) continue;
        throw err;
      }
    }
    throw new ApiHttpError("CONFLICT", "Could not allocate a unique venture slug; retry.", true);
  };

  const workspaceId = opts?.workspaceId;
  let venture;
  try {
    venture = workspaceId
      ? await withWorkspaceLock(workspaceId, async (tx) => {
          const entitlements = await getEntitlements(workspaceId);
          const limit = planLimit(entitlements, "ventureRegistrations");
          if (limit !== -1) {
            const used = await tx.venture.count({ where: { workspaceId } });
            if (used >= limit) {
              throw new ApiHttpError(
                "PAYMENT_REQUIRED",
                `Venture registration limit reached: your plan includes ${limit} venture(s). Upgrade your plan to register more.`,
                false,
                { limit, used },
              );
            }
          }
          return createRow(tx);
        })
      : await createRow(db);
  } catch (err) {
    if (isUniqueError(err) && website) {
      const canonical = await db.venture.findUnique({ where: { websiteKey: website.domain } });
      if (canonical) return matchExisting(canonical);
    }
    throw err;
  }
  const slug = venture.slug;

  const identities: Array<{ type: string; externalId: string }> = [];
  let createdTokenAssetId: string | null = null;
  let claim: { id: string };
  try {
    if (website) {
      await db.ventureIdentity.create({
        data: { ventureId: venture.id, identityType: "WEBSITE", externalId: website.domain, url: website.url, confidence: "SELF_ASSERTED" },
      });
      identities.push({ type: "WEBSITE", externalId: website.domain });
    }
    if (ghOrg) {
      await db.ventureIdentity.create({
        data: { ventureId: venture.id, identityType: "GITHUB_ORG", externalId: ghOrg.owner, url: `https://github.com/${ghOrg.owner}`, confidence: "SELF_ASSERTED" },
      });
      identities.push({ type: "GITHUB_ORG", externalId: ghOrg.owner });
    }
    if (ghRepo) {
      await db.ventureIdentity.create({
        data: { ventureId: venture.id, identityType: "GITHUB_REPO", externalId: `${ghRepo.owner}/${ghRepo.repo}`, url: `https://github.com/${ghRepo.owner}/${ghRepo.repo}`, confidence: "SELF_ASSERTED" },
      });
      identities.push({ type: "GITHUB_REPO", externalId: `${ghRepo.owner}/${ghRepo.repo}` });
    }
    if (parsed.xHandle) {
      await db.ventureIdentity.create({
        data: { ventureId: venture.id, identityType: "X", externalId: parsed.xHandle.replace(/^@/, ""), url: `https://x.com/${parsed.xHandle.replace(/^@/, "")}`, confidence: "SELF_ASSERTED" },
      });
      identities.push({ type: "X", externalId: parsed.xHandle.replace(/^@/, "") });
    }

    const claimResult = await getOrCreateCanonicalClaim({
      ventureId: venture.id,
      subjectType: "VENTURE",
      subjectId: venture.id,
      statement: `${name} operates the website ${website?.url ?? parsed.websiteUrl ?? "not provided"}`,
      category: "IDENTITY",
      origin: "SELF_ASSERTED",
    });
    claim = { id: claimResult.id };

    if (parsed.mint) {
      const tokenAsset = await db.tokenAsset.create({
        data: { ventureId: venture.id, mint: parsed.mint, association: "CLAIMED" },
      });
      createdTokenAssetId = tokenAsset.id;
    }

    await db.ventureHistoryEvent.create({
      data: { ventureId: venture.id, kind: "CREATED", summary: `Venture registered by researcher intake (${identities.length} identity links queued for collection)` },
    });

    await recordEvidence({
      ventureId: venture.id,
      entityType: "VENTURE",
      entityId: venture.id,
      provider: "USER_SUBMITTED",
      sourceType: "INTAKE",
      title: "Researcher intake submission",
      payload: { name, category: parsed.category, website: website?.url, githubOrg: ghOrg?.owner, githubRepo: ghRepo ? `${ghRepo.owner}/${ghRepo.repo}` : null, x: parsed.xHandle, mint: parsed.mint },
      claimId: claim.id,
      relation: "SUPPORTS",
    });
  } catch (err) {
    if (createdTokenAssetId) {
      await db.tokenAsset.deleteMany({ where: { id: createdTokenAssetId } }).catch(() => undefined);
    }
    await db.venture.delete({ where: { id: venture.id } }).catch(() => undefined);
    if (isUniqueError(err) && parsed.mint) {
      throw new ApiHttpError("CONFLICT", "That token mint is already associated with another venture.", false);
    }
    throw err;
  }

  const jobs: string[] = [];
  if (website) {
    jobs.push(
      await enqueue({
        kind: "collect_website",
        priority: collectionPriority,
        idempotencyKey: `collect_website:${venture.id}:${website.domain}:${bucket}`,
        payload: { ventureId: venture.id, url: website.url, claimId: claim.id },
      })
    );
  }
  if (ghRepo) {
    jobs.push(
      await enqueue({
        kind: "collect_github_repo",
        priority: collectionPriority,
        idempotencyKey: `collect_gh_repo:${venture.id}:${ghRepo.owner}/${ghRepo.repo}:${bucket}`,
        payload: { ventureId: venture.id, owner: ghRepo.owner, repo: ghRepo.repo },
      })
    );
  } else if (ghOrg) {
    jobs.push(
      await enqueue({
        kind: "collect_github_org",
        priority: collectionPriority,
        idempotencyKey: `collect_gh_org:${venture.id}:${ghOrg.owner}:${bucket}`,
        payload: { ventureId: venture.id, org: ghOrg.owner, maxRepos: 3 },
      })
    );
  }
  if (parsed.mint) {
    jobs.push(
      await enqueue({
        kind: "collect_solana_mint",
        priority: collectionPriority,
        idempotencyKey: `collect_sol_mint:${venture.id}:${parsed.mint}:${bucket}`,
        payload: { ventureId: venture.id, mint: parsed.mint },
      }),
      await enqueue({
        kind: "collect_market_snapshot",
        priority: collectionPriority,
        idempotencyKey: `market_snap:${venture.id}:${parsed.mint}:${bucket}`,
        payload: { ventureId: venture.id, mint: parsed.mint },
      })
    );
  }

  await recordAudit({ actorId, workspaceId: opts?.workspaceId ?? null, action: "VENTURE_CREATE", targetType: "VENTURE", targetId: venture.id, summary: `Registered venture ${name}` });

  return { ventureId: venture.id, slug, jobs, identities, existing: false };
}

export interface ListVenturesParams {
  q?: string;
  category?: string;
  status?: string;
  ecosystem?: string;
  hasToken?: boolean;
  hasRepo?: boolean;
  sort?: "RECENT" | "NAME" | "ACTIVITY";
  cursor?: number;
  limit?: number;
}

export async function listVentures(params: ListVenturesParams, viewer?: { workspaceId: string } | null) {
  const limit = Math.min(Math.max(params.limit ?? 24, 1), 60);
  const offset = params.cursor ?? 0;

  const where: Record<string, unknown> = viewer?.workspaceId
    ? { OR: [{ visibility: "PUBLIC" }, { visibility: "WORKSPACE", workspaceId: viewer.workspaceId }] }
    : { visibility: "PUBLIC" };
  if (params.category && params.category !== "ALL") where.category = params.category;
  if (params.status && params.status !== "ALL") where.status = params.status;
  if (params.ecosystem && params.ecosystem !== "ALL") where.ecosystem = params.ecosystem;
  if (params.q) {
    where.OR = [
      { name: { contains: params.q } },
      { tagline: { contains: params.q } },
      { description: { contains: params.q } },
    ];
  }
  if (params.hasRepo) where.repositories = { some: {} };
  if (params.hasToken) where.tokenAssets = { some: {} };

  const orderBy =
    params.sort === "NAME" ? { name: "asc" as const } :
    params.sort === "ACTIVITY" ? { updatedAt: "desc" as const } :
    { createdAt: "desc" as const };

  const [ventures, total] = await Promise.all([
    db.venture.findMany({
      where,
      orderBy,
      skip: offset,
      take: limit + 1,
      include: {
        _count: { select: { repositories: true, tokenAssets: true, evidence: true, claims: true } },
        identities: { where: { identityType: "WEBSITE" }, take: 1 },
      },
    }),
    db.venture.count({ where }),
  ]);

  const hasMore = ventures.length > limit;
  const page = ventures.slice(0, limit).map((v) => ({
    id: v.id,
    slug: v.slug,
    name: v.name,
    tagline: v.tagline,
    category: v.category,
    ecosystem: v.ecosystem,
    status: v.status,
    website: v.website,
    repoCount: v._count.repositories,
    tokenCount: v._count.tokenAssets,
    evidenceCount: v._count.evidence,
    claimCount: v._count.claims,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  }));

  return { items: page, total, nextCursor: hasMore ? offset + limit : undefined };
}

export async function getVentureBySlug(slug: string) {
  return db.venture.findUnique({
    where: { slug },
    include: {
      identities: true,
      founderLinks: { include: { founder: true } },
      repositories: { include: { observations: { orderBy: { collectedAt: "desc" }, take: 1 }, contributors: { orderBy: [{ collectedAt: "desc" }, { contributions: "desc" }] , take: 12 }, releases: { orderBy: { publishedAt: "desc" }, take: 10 }, commitSamples: { orderBy: { committedAt: "desc" }, take: 15 } } },
      products: true,
      tokenAssets: true,
      walletAssoc: true,
      claims: { include: { evidenceLinks: { include: { evidence: true } } } },
      onchainObs: { orderBy: { observationTime: "desc" }, take: 20 },
      marketSnapshots: { orderBy: { asOf: "desc" }, take: 30 },
      historyEvents: { orderBy: { observedAt: "desc" }, take: 50 },
      disputes: true,
    },
  });
}

export async function getVentureEvidence(ventureId: string) {
  return db.evidenceSource.findMany({
    where: { ventureId },
    orderBy: { collectedAt: "desc" },
    take: 100,
    include: { snapshots: { orderBy: { fetchedAt: "desc" }, take: 1 } },
  });
}
