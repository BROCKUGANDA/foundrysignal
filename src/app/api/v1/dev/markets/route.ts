import { apiHandler, ok, ApiHttpError } from "@/lib/contracts/http";
import { hasScope } from "@/lib/api/auth";
import { db } from "@/lib/db";
import { resolveVentureAccess } from "@/lib/domain/ventures/access";

/**
 * Developer API: token market snapshots from the registry (newest per mint),
 * plus the venture each token is associated with. Read-only, scope
 * `read:markets`. No live provider fan-out here: this endpoint returns the
 * persisted observations so responses are deterministic and quota-friendly.
 */
export const GET = apiHandler(async ({ requestId, api }) => {
  if (!hasScope(api.scopes, "read:markets")) {
    throw new ApiHttpError("FORBIDDEN", "API key lacks the read:markets scope.", false);
  }
  const allTokens = await db.tokenAsset.findMany({
    orderBy: { mint: "asc" },
    include: {
      venture: { select: { id: true, name: true, slug: true, visibility: true, workspaceId: true } },
      marketSnapshots: { orderBy: { asOf: "desc" }, take: 1 },
    },
  });
  const tokens: typeof allTokens = [];
  for (const token of allTokens) {
    if ((await resolveVentureAccess({ workspaceId: api.workspaceId }, token.venture)) !== "NONE") {
      tokens.push(token);
      if (tokens.length >= 200) break;
    }
  }
  return {
    payload: ok(
      tokens.map((t) => ({
        mint: t.mint,
        symbol: t.symbol,
        name: t.name,
        decimals: t.decimals,
        supply: t.supply,
        venture: { name: t.venture.name, slug: t.venture.slug },
        association: t.association,
        latestSnapshot: t.marketSnapshots[0]
          ? {
              priceUsd: t.marketSnapshots[0].priceUsd,
              liquidityUsd: t.marketSnapshots[0].liquidityUsd,
              priceChange24h: t.marketSnapshots[0].priceChange24h,
              provider: t.marketSnapshots[0].provider,
              asOf: t.marketSnapshots[0].asOf.toISOString(),
            }
          : null,
      })),
      requestId
    ),
  };
});
