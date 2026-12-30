import { describe, expect, test } from "bun:test";
import { pathToSection, sectionToPath } from "@/lib/client/routes";
import { getRoleWorkspace } from "@/lib/client/role-workspace";
import { absoluteUrl } from "@/lib/client/clipboard";
import { isCommandPaletteShortcut, platformShortcutLabel } from "@/lib/client/shortcuts";
import {
  buildVentureComparison,
  parseCompareSlugs,
} from "@/lib/client/venture-compare";
import type { Dossier } from "@/lib/client/api";

const FIXED_NOW = Date.parse("2026-12-30T12:00:00.000Z");
const HOUR_AGO = new Date(FIXED_NOW - 60 * 60 * 1000).toISOString();
const DAY_AGO = new Date(FIXED_NOW - 24 * 60 * 60 * 1000).toISOString();

function makeDossier(overrides: Partial<Dossier> = {}): Dossier {
  return {
    venture: {
      id: "v1",
      slug: "venture-one",
      name: "Venture One",
      tagline: null,
      description: null,
      category: "DEFI",
      ecosystem: "SOLANA",
      status: "ACTIVE",
      website: null,
      createdAt: DAY_AGO,
      updatedAt: HOUR_AGO,
    },
    identities: [],
    founders: [],
    repositories: [],
    products: [],
    claims: [],
    tokenAssets: [],
    walletAssoc: [],
    onchainObservations: [],
    marketSnapshots: [],
    history: [],
    disputes: [],
    evidenceCount: 0,
    research: [],
    ...overrides,
  };
}

const richDossier = makeDossier({
  venture: {
    id: "v2",
    slug: "rich-venture",
    name: "Rich Venture",
    tagline: "Real activity",
    description: null,
    category: "INFRA",
    ecosystem: "EVM",
    status: "ACTIVE",
    website: "https://www.rich.example.com/path",
    createdAt: DAY_AGO,
    updatedAt: HOUR_AGO,
  },
  founders: [
    {
      linkId: "fl1",
      role: "FOUNDER",
      attribution: "SELF_ASSERTED",
      founder: { id: "f1", displayName: "Alice", bio: null, identityLinks: [], passportEvents: [] },
    },
  ],
  repositories: [
    {
      id: "r1",
      owner: "acme",
      name: "app",
      url: "https://github.com/acme/app",
      association: "FOUNDED",
      latest: {
        stars: 100,
        forks: 5,
        openIssues: 1,
        pushedAt: null,
        primaryLanguage: "TypeScript",
        description: null,
        archived: false,
        collectedAt: HOUR_AGO,
      },
      observationCount: 1,
      contributors: [
        { login: "alice", accountType: "User", repoRole: "ADMIN", contributions: 10 },
        { login: "bob", accountType: "User", repoRole: "WRITE", contributions: 4 },
      ],
      releases: [
        { tagName: "v1.0.0", name: null, publishedAt: null, prerelease: false, url: null },
        { tagName: "v1.1.0", name: null, publishedAt: null, prerelease: false, url: null },
      ],
      commits: [],
    },
    {
      id: "r2",
      owner: "acme",
      name: "sdk",
      url: "https://github.com/acme/sdk",
      association: "MAINTAINED",
      latest: {
        stars: 50,
        forks: 2,
        openIssues: 0,
        pushedAt: null,
        primaryLanguage: "Rust",
        description: null,
        archived: false,
        collectedAt: HOUR_AGO,
      },
      observationCount: 1,
      contributors: [
        { login: "bob", accountType: "User", repoRole: "ADMIN", contributions: 8 },
        { login: "carol", accountType: "User", repoRole: "WRITE", contributions: 3 },
      ],
      releases: [{ tagName: "v0.1.0", name: null, publishedAt: null, prerelease: false, url: null }],
      commits: [],
    },
  ],
  claims: [
    { id: "c1", statement: "Claim one", category: "PRODUCT", status: "SUPPORTED", origin: "SELF_ASSERTED", evidence: [] },
    { id: "c2", statement: "Claim two", category: "PRODUCT", status: "SUPPORTED", origin: "SELF_ASSERTED", evidence: [] },
    { id: "c3", statement: "Claim three", category: "PRODUCT", status: "CONTRADICTED", origin: "SELF_ASSERTED", evidence: [] },
  ],
  tokenAssets: [
    {
      id: "t1",
      mint: "So11111111111111111111111111111111111111112",
      symbol: "ABC",
      name: "Alpha Beta",
      decimals: 9,
      mintAuthority: null,
      freezeAuthority: null,
      supply: null,
      association: "VERIFIED",
    },
  ],
  marketSnapshots: [
    {
      id: "m1",
      priceUsd: 0.0123,
      liquidityUsd: 150000,
      priceChange24h: 12.5,
      provider: "jupiter",
      asOf: HOUR_AGO,
    },
  ],
  disputes: [
    { id: "d1", kind: "CORRECTION", statement: "Open issue", resolution: "OPEN", createdAt: HOUR_AGO },
    { id: "d2", kind: "CORRECTION", statement: "Closed issue", resolution: "RESOLVED", createdAt: HOUR_AGO },
  ],
  research: [
    { id: "rr1", question: "First?", status: "COMPLETED", createdAt: HOUR_AGO, report: null },
    { id: "rr2", question: "Second?", status: "COMPLETED", createdAt: HOUR_AGO, report: null },
  ],
  evidenceCount: 42,
});

describe("compare routes and parsing", () => {
  test("compare route round-trips with slugs param", () => {
    expect(sectionToPath("compare")).toBe("/compare");
    expect(sectionToPath("compare", { slugs: "alpha,beta" })).toBe("/compare?slugs=alpha%2Cbeta");
    expect(pathToSection("/compare", "?slugs=alpha%2Cbeta")).toEqual({
      section: "compare",
      params: { slugs: "alpha,beta" },
    });
    expect(pathToSection("/compare", "")?.section).toBe("compare");
  });

  test("parseCompareSlugs dedupes, validates, and caps at four", () => {
    expect(parseCompareSlugs("alpha,beta,alpha,/bad,gamma,delta,epsilon")).toEqual([
      "alpha",
      "beta",
      "gamma",
      "delta",
    ]);
    expect(parseCompareSlugs("ALPHA,alpha")).toEqual(["alpha"]);
    expect(parseCompareSlugs(undefined)).toEqual([]);
    expect(parseCompareSlugs("")).toEqual([]);
  });

  test("compare is available to every persona without granting admin", () => {
    for (const userType of [
      "VENTURE_INVESTOR",
      "FOUNDER",
      "RESEARCH_ANALYST",
      "LIMITED_PARTNER",
      "OTHER",
      "UNKNOWN",
    ]) {
      const workspace = getRoleWorkspace({ userType, platformRole: "USER", workspaceRole: "VIEWER" });
      expect(workspace.navigation).toContain("compare");
      expect(workspace.navigation).not.toContain("admin");
    }
  });
});

describe("clipboard and shortcut helpers", () => {
  test("absoluteUrl joins relative paths and preserves absolute URLs", () => {
    expect(absoluteUrl("/ventures/x", "https://app.test")).toBe("https://app.test/ventures/x");
    expect(absoluteUrl("/ventures/x", "https://app.test/")).toBe("https://app.test/ventures/x");
    expect(absoluteUrl("ventures/x", "https://app.test")).toBe("https://app.test/ventures/x");
    expect(absoluteUrl("https://other.test/x", "https://app.test")).toBe("https://other.test/x");
  });

  test("command palette shortcut requires K with Cmd/Ctrl and no other modifiers", () => {
    const base = { key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false };
    expect(isCommandPaletteShortcut({ ...base, metaKey: true })).toBe(true);
    expect(isCommandPaletteShortcut({ ...base, key: "K", ctrlKey: true })).toBe(true);
    expect(isCommandPaletteShortcut(base)).toBe(false);
    expect(isCommandPaletteShortcut({ ...base, ctrlKey: true, shiftKey: true })).toBe(false);
    expect(isCommandPaletteShortcut({ ...base, metaKey: true, altKey: true })).toBe(false);
    expect(isCommandPaletteShortcut({ ...base, metaKey: true, repeat: true })).toBe(false);
    expect(platformShortcutLabel("MacIntel")).toBe("⌘K");
    expect(platformShortcutLabel("Win32")).toBe("Ctrl K");
  });
});

describe("venture comparison rows", () => {
  test("derives every row from dossier data and renders dashes for missing values", () => {
    const minimal = makeDossier();
    const rows = buildVentureComparison([minimal, richDossier], FIXED_NOW);
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const values = (key: string) => byKey.get(key)?.values;

    expect(values("website")).toEqual(["—", "rich.example.com"]);
    expect(values("founders")).toEqual(["0", "1"]);
    expect(values("evidence")).toEqual(["0", "42"]);
    expect(values("claims-supported")).toEqual(["0/0", "2/3"]);
    expect(values("claims-contradicted")).toEqual(["0", "1"]);
    expect(values("repositories")).toEqual(["0", "2"]);
    expect(values("stars")).toEqual(["—", "150"]);
    expect(values("releases")).toEqual(["0", "3"]);
    expect(values("contributors")).toEqual(["—", "3"]);
    expect(values("token")).toEqual(["—", "ABC"]);
    expect(values("price")).toEqual(["—", "$0.0123"]);
    expect(values("liquidity")).toEqual(["—", "$150,000"]);
    expect(values("change24h")).toEqual(["—", "+12.50%"]);
    expect(values("open-disputes")).toEqual(["0", "1"]);
    expect(values("research")).toEqual(["0", "2"]);
    expect(values("updated")).toEqual(["1h ago", "1h ago"]);
    expect(values("registered")).toEqual(["1d ago", "1d ago"]);
  });

  test("multiple token assets append a count suffix", () => {
    const secondToken = {
      ...richDossier.tokenAssets[0],
      id: "t2",
      mint: "Mint2",
      symbol: "DEF",
    };
    const d = makeDossier({ tokenAssets: [richDossier.tokenAssets[0], secondToken] });
    const rows = buildVentureComparison([d], FIXED_NOW);
    expect(rows.find((r) => r.key === "token")?.values).toEqual(["ABC +1"]);
  });
});
