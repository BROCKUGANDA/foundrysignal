"use client";

// Pure derivation for the side-by-side venture comparison table. Every cell
// comes directly from the Dossier API; unknown values render an em dash rather
// than an invented zero or score.

import type { Dossier } from "@/lib/client/api";
import { formatCompact, formatPct, formatUsd, shortHash, timeAgo } from "@/lib/fs/utils";

export const MAX_COMPARE_VENTURES = 4;
const COMPARE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;

/**
 * Parses the `/compare?slugs=a,b,c` value into a deduped, validated list of at
 * most four slugs, preserving order. Invalid or uppercase values are ignored.
 */
export function parseCompareSlugs(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const slug = part.trim();
    if (!COMPARE_SLUG_PATTERN.test(slug) || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length >= MAX_COMPARE_VENTURES) break;
  }
  return out;
}

export interface ComparisonRow {
  key: string;
  label: string;
  values: string[];
  numeric?: boolean;
}

function websiteHostname(url: string | null): string {
  if (!url) return "—";
  try {
    return new URL(url).hostname.replace(/^www\./, "") || "—";
  } catch {
    return "—";
  }
}

function tokenLabel(d: Dossier): string {
  const first = d.tokenAssets[0];
  if (!first) return "—";
  const label = first.symbol || first.name || shortHash(first.mint, 6, 4);
  return d.tokenAssets.length > 1 ? `${label} +${d.tokenAssets.length - 1}` : label;
}

export function buildVentureComparison(dossiers: Dossier[], now: number = Date.now()): ComparisonRow[] {
  const row = (
    key: string,
    label: string,
    value: (d: Dossier) => string,
    numeric = false,
  ): ComparisonRow => ({
    key,
    label,
    numeric,
    values: dossiers.map(value),
  });

  return [
    row("category", "Category", (d) => d.venture.category),
    row("ecosystem", "Ecosystem", (d) => d.venture.ecosystem),
    row("status", "Status", (d) => d.venture.status),
    row("website", "Website", (d) => websiteHostname(d.venture.website)),
    row("founders", "Founders", (d) => String(d.founders.length), true),
    row("evidence", "Evidence records", (d) => formatCompact(d.evidenceCount), true),
    row(
      "claims-supported",
      "Supported claims",
      (d) => `${d.claims.filter((c) => c.status === "SUPPORTED").length}/${d.claims.length}`,
      true,
    ),
    row(
      "claims-contradicted",
      "Contradicted claims",
      (d) => String(d.claims.filter((c) => c.status === "CONTRADICTED").length),
      true,
    ),
    row("repositories", "Repositories", (d) => String(d.repositories.length), true),
    row(
      "stars",
      "GitHub stars",
      (d) => {
        const observed = d.repositories.filter((r) => r.latest !== null);
        if (observed.length === 0) return "—";
        return formatCompact(observed.reduce((sum, r) => sum + (r.latest?.stars ?? 0), 0));
      },
      true,
    ),
    row(
      "releases",
      "Releases",
      (d) => formatCompact(d.repositories.reduce((sum, r) => sum + r.releases.length, 0)),
      true,
    ),
    row(
      "contributors",
      "Contributors",
      (d) => {
        if (d.repositories.length === 0) return "—";
        return String(new Set(d.repositories.flatMap((r) => r.contributors.map((c) => c.login))).size);
      },
      true,
    ),
    row("token", "Token", tokenLabel),
    row("price", "Latest price", (d) => formatUsd(d.marketSnapshots[0]?.priceUsd), true),
    row("liquidity", "Liquidity", (d) => formatUsd(d.marketSnapshots[0]?.liquidityUsd), true),
    row("change24h", "24h change", (d) => formatPct(d.marketSnapshots[0]?.priceChange24h), true),
    row("onchain", "Onchain observations", (d) => formatCompact(d.onchainObservations.length), true),
    row(
      "open-disputes",
      "Unresolved disputes",
      (d) => String(d.disputes.filter((x) => x.resolution !== "RESOLVED").length),
      true,
    ),
    row("research", "Your research runs", (d) => String(d.research.length), true),
    row("updated", "Last updated", (d) => timeAgo(d.venture.updatedAt, now)),
    row("registered", "Registered", (d) => timeAgo(d.venture.createdAt, now)),
  ];
}
