"use client";

// Demo API shim. Every call is answered locally from fabricated data — fetch is
// never invoked, so demo mode cannot reach auth routes, the database, provider
// APIs, the job queue or any trade execution path. Mutations only change
// in-memory arrays in the current browser tab.

import { DEMO_ROLE_BY_ID, demoAccountFor } from "@/lib/demo/roles";
import {
  demoCapabilities,
  demoEntitlements,
  demoMarketAssets,
  demoPlan,
  demoUsage,
  demoTradingGates,
  demoVentures,
  demoMutable,
} from "@/lib/demo/data";
import { useDemo } from "@/lib/demo/store";

const id = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
const stamp = () => new Date().toISOString();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function currentAccount() {
  const roleId = useDemo.getState().roleId;
  const role = roleId ? DEMO_ROLE_BY_ID[roleId] : null;
  return demoAccountFor(role ?? DEMO_ROLE_BY_ID.VIEWER);
}

function ventureBySlugOrId(value: string) {
  return demoVentures.find((v) => v.slug === value || v.id === value) ?? demoVentures[0];
}

function dossierFor(slug: string) {
  const venture = ventureBySlugOrId(slug);
  const tokenAssets = venture.tokenCount > 0
    ? [
        {
          id: `demo-token-${venture.id}`,
          mint: venture.id === "demo-v-aurora" ? "demo-mint-aur" : "demo-mint-helio",
          symbol: venture.id === "demo-v-aurora" ? "AUR" : "HELIO",
          name: venture.name,
          decimals: 6,
          mintAuthority: null,
          freezeAuthority: null,
          supply: "1000000000000",
          association: "ISSUER_CLAIMED",
        },
      ]
    : [];
  const marketSnapshots = tokenAssets.length
    ? [
        {
          id: `demo-snap-${venture.id}`,
          priceUsd: venture.id === "demo-v-aurora" ? 0.18 : 0.42,
          liquidityUsd: venture.id === "demo-v-aurora" ? 96000 : 182000,
          priceChange24h: venture.id === "demo-v-aurora" ? -1.3 : 4.8,
          provider: "DEMO",
          asOf: ago(30),
        },
      ]
    : [];
  return {
    venture: {
      ...venture,
      description: `${venture.name} — demo dossier assembled from fabricated public-source snapshots. No live provider calls were made.`,
    },
    identities: [
      { id: "demo-id-1", identityType: "WEBSITE", externalId: venture.website, url: venture.website, confidence: "SELF_ASSERTED" },
    ],
    founders: [
      {
        linkId: "demo-link-1",
        role: "Co-founder",
        attribution: "SELF_ASSERTED",
        founder: {
          id: "demo-founder-1",
          displayName: "Demo Founder",
          bio: "Fabricated founder profile for the sandbox.",
          identityLinks: [],
          passportEvents: [],
        },
      },
    ],
    repositories: [
      {
        id: `demo-repo-${venture.id}`,
        owner: "demo-org",
        name: venture.slug,
        url: `https://example.invalid/${venture.slug}`,
        association: "SELF_ASSERTED",
        latest: {
          stars: 128,
          forks: 12,
          openIssues: 3,
          pushedAt: ago(60),
          primaryLanguage: "TypeScript",
          description: venture.tagline,
          archived: false,
          collectedAt: ago(60),
        },
        observationCount: 4,
        contributors: [],
        releases: [],
        commits: [],
      },
    ],
    products: [],
    claims: [
      {
        id: "demo-claim-1",
        statement: `${venture.name} publishes verifiable repository activity.`,
        category: "PRODUCT",
        status: "SUPPORTED",
        origin: "SELF_ASSERTED",
        evidence: [
          {
            id: "demo-evidence-1",
            relation: "SUPPORTS",
            provider: "EXAMPLE",
            sourceType: "REPOSITORY",
            url: `https://example.invalid/${venture.slug}`,
            verification: "SOURCE_CONFIRMED",
            collectedAt: ago(60),
          },
        ],
      },
      {
        id: "demo-claim-2",
        statement: "Deployment coverage is independently corroborated.",
        category: "PRODUCT",
        status: "UNVERIFIED",
        origin: "SELF_ASSERTED",
        evidence: [],
      },
    ],
    tokenAssets,
    walletAssoc: [],
    onchainObservations: [],
    marketSnapshots,
    history: [{ kind: "REGISTERED", summary: "Venture registered in the demo sandbox.", observedAt: ago(1000) }],
    disputes: [
      {
        id: "demo-dispute-1",
        kind: "CLAIM_CORRECTION",
        statement: "Demo dispute: a fabricated correction awaiting moderator review.",
        resolution: "OPEN",
        createdAt: ago(300),
      },
    ],
    evidenceCount: venture.evidenceCount,
    research: [],
  };
}

function evidenceFor(slug: string) {
  const venture = ventureBySlugOrId(slug);
  return [
    {
      id: "demo-evidence-1",
      provider: "EXAMPLE",
      sourceType: "REPOSITORY",
      url: `https://example.invalid/${venture.slug}`,
      title: `${venture.name} repository snapshot`,
      verification: "SOURCE_CONFIRMED",
      collectedAt: ago(60),
      observationTime: ago(60),
      contentHash: "a".repeat(64),
      collectorVersion: "demo-1",
      transformationVersion: "demo-1",
      snapshotSize: 2048,
      payload: { demo: true },
    },
    {
      id: "demo-evidence-2",
      provider: "EXAMPLE",
      sourceType: "WEBSITE",
      url: venture.website,
      title: `${venture.name} website`,
      verification: "SELF_ASSERTED",
      collectedAt: ago(90),
      observationTime: ago(90),
      contentHash: "b".repeat(64),
      collectorVersion: "demo-1",
      transformationVersion: "demo-1",
      snapshotSize: 1024,
      payload: { demo: true },
    },
  ];
}

interface DemoRoom {
  id: string;
  name: string;
  description: string | null;
  myRole: string;
  createdAt: string;
  members: Array<{ userId: string; name: string | null; email: string; role: string }>;
  collection: Array<{ venture: { id: string; name: string; slug: string }; addedAt: string }>;
  messages: Array<{ id: string; body: string; author: string; createdAt: string }>;
  assignments: Array<{ id: string; title: string; status: string; assigneeId: string | null; resolutionNote: string | null }>;
}

const demoRooms: DemoRoom[] = [
  {
    id: "demo-room-1",
    name: "Helio Grid diligence",
    description: "Demo research room for the sandbox.",
    myRole: "OWNER",
    createdAt: ago(500),
    members: [{ userId: "demo-user", name: "Demo Owner", email: "demo.owner@example.invalid", role: "OWNER" }],
    collection: [{ venture: { id: "demo-v-helio", name: "Helio Grid", slug: "helio-grid" }, addedAt: ago(400) }],
    messages: [],
    assignments: [
      { id: "demo-assign-1", title: "Verify deployment claims", status: "CHANGES_REQUESTED", assigneeId: "demo-user", resolutionNote: "Add an independent source." },
    ],
  },
];

function roomSummary(room: DemoRoom) {
  return {
    id: room.id,
    name: room.name,
    description: room.description,
    myRole: room.myRole,
    counts: { members: room.members.length, collection: room.collection.length, messages: room.messages.length, assignments: room.assignments.length },
    createdAt: room.createdAt,
  };
}

function reportById(reportId: string) {
  for (const run of demoMutable.runs) {
    if (run.report?.id === reportId) return run.report;
  }
  return null;
}

export async function demoRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const url = path.startsWith("/") ? path : `/${path}`;
  const [pathname, search = ""] = url.split("?");
  const query = new URLSearchParams(search);
  const method = init?.method ?? "GET";
  let body: Record<string, unknown> = {};
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>;
    } catch {
      body = {};
    }
  }

  let data: unknown;

  if (pathname === "/api/v1/auth/session") {
    data = { authenticated: true, userId: "demo-user", expiresAt: null };
  } else if (pathname === "/api/v1/account" && method === "GET") {
    data = currentAccount();
  } else if (pathname === "/api/v1/account" && method === "PATCH") {
    data = currentAccount();
  } else if (pathname === "/api/v1/account" && method === "DELETE") {
    data = { deleted: true };
  } else if (pathname === "/api/v1/account/mfa") {
    data = { configured: false, enabled: false, enrollmentPending: false, enrolledAt: null, recoveryCodesRemaining: 0, algorithm: null, digits: null, stepSeconds: null };
  } else if (pathname === "/api/v1/account/sessions") {
    data = [
      {
        id: "demo-current-session",
        createdAt: ago(30),
        lastActiveAt: stamp(),
        expiresAt: ago(-60 * 24),
        activeWorkspaceId: "demo-workspace",
        current: true,
      },
    ];
  } else if (pathname === "/api/v1/account/wallets") {
    data = { wallets: [] };
  } else if (pathname === "/api/v1/account/export") {
    data = { demo: true, account: currentAccount(), exportedAt: stamp() };
  } else if (pathname === "/api/v1/entitlements") {
    data = { plan: demoPlan, entitlements: demoEntitlements, usage: demoUsage };
  } else if (pathname === "/api/v1/capabilities") {
    data = demoCapabilities;
  } else if (pathname === "/api/v1/providers") {
    data = { providers: [] };
  } else if (pathname === "/api/v1/alerts/events") {
    data = demoMutable.alertEvents;
  } else if (pathname === "/api/v1/alerts") {
    if (method === "POST") {
      const venture = ventureBySlugOrId(String(body.ventureId ?? "demo-v-helio"));
      const alert = {
        id: id("demo-alert"),
        kind: String(body.kind ?? "EVIDENCE_CONTRADICTED"),
        active: true,
        venture: { name: venture.name, slug: venture.slug },
        lastEvaluatedAt: null,
        events: [] as Array<{ id: string; summary: string; createdAt: string; readAt: string | null }>,
      };
      demoMutable.alerts.push(alert);
      data = alert;
    } else if (method === "PATCH") {
      const target = demoMutable.alerts.find((a) => a.id === body.id);
      if (target) target.active = Boolean(body.active);
      data = target ?? {};
    } else if (method === "DELETE") {
      const targetId = query.get("id");
      demoMutable.alerts = demoMutable.alerts.filter((a) => a.id !== targetId);
      data = { deleted: true };
    } else {
      data = demoMutable.alerts;
    }
  } else if (pathname === "/api/v1/watchlists") {
    if (method === "POST") {
      const list = { id: id("demo-wl"), name: String(body.name ?? "New watchlist"), items: [] as DemoRoom["collection"] };
      demoMutable.watchlists.push(list as unknown as (typeof demoMutable.watchlists)[number]);
      data = list;
    } else {
      data = demoMutable.watchlists;
    }
  } else if (/^\/api\/v1\/watchlists\/[^/]+\/items$/.test(pathname)) {
    const listId = pathname.split("/")[4];
    const list = demoMutable.watchlists.find((w) => w.id === listId);
    if (method === "DELETE") {
      const ventureId = query.get("ventureId");
      if (list) list.items = list.items.filter((item) => item.ventureId !== ventureId);
      data = { deleted: true };
    } else {
      const venture = ventureBySlugOrId(String(body.ventureId ?? "demo-v-helio"));
      const item = { ventureId: venture.id, name: venture.name, slug: venture.slug, category: venture.category, note: null, addedAt: stamp() };
      if (list && !list.items.some((i) => i.ventureId === item.ventureId)) list.items.push(item);
      data = item;
    }
  } else if (pathname === "/api/v1/saved-searches") {
    if (method === "POST") {
      const queryValue = body.query && typeof body.query === "object" ? (body.query as Record<string, string>) : {};
      const saved = { id: id("demo-search"), name: String(body.name ?? "Saved search"), query: queryValue, createdAt: stamp() };
      demoMutable.savedSearches.push(saved);
      data = saved;
    } else if (method === "DELETE") {
      const targetId = query.get("id");
      demoMutable.savedSearches = demoMutable.savedSearches.filter((s) => s.id !== targetId);
      data = { deleted: true };
    } else {
      data = demoMutable.savedSearches;
    }
  } else if (pathname === "/api/v1/ventures" && method === "GET") {
    const q = (query.get("q") ?? "").toLowerCase();
    const category = query.get("category");
    const hasRepo = query.get("hasRepo") === "true";
    const hasToken = query.get("hasToken") === "true";
    const items = demoVentures.filter((v) =>
      (!q || `${v.name} ${v.tagline}`.toLowerCase().includes(q)) &&
      (!category || category === "ALL" || v.category === category) &&
      (!hasRepo || v.repoCount > 0) &&
      (!hasToken || v.tokenCount > 0),
    );
    data = { items, total: items.length };
  } else if (pathname === "/api/v1/ventures" && method === "POST") {
    const name = String(body.name ?? "Demo venture").trim() || "Demo venture";
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "demo-venture";
    const existing = demoVentures.find((v) => v.slug === slug);
    if (!existing) {
      demoVentures.push({
        id: id("demo-v"),
        slug,
        name,
        tagline: String(body.tagline ?? ""),
        category: String(body.category ?? "OTHER"),
        ecosystem: "Solana",
        status: "ACTIVE",
        website: typeof body.websiteUrl === "string" && body.websiteUrl ? body.websiteUrl : null,
        repoCount: 0,
        tokenCount: 0,
        evidenceCount: 0,
        claimCount: 0,
        createdAt: stamp(),
        updatedAt: stamp(),
      });
    }
    data = { ventureId: existing?.id ?? id("demo-v"), slug, jobs: ["WEBSITE", "GITHUB"], existing: Boolean(existing) };
  } else if (/^\/api\/v1\/ventures\/[^/]+\/evidence$/.test(pathname)) {
    data = evidenceFor(decodeURIComponent(pathname.split("/")[4] ?? ""));
  } else if (/^\/api\/v1\/ventures\/[^/]+\/refresh$/.test(pathname)) {
    data = { queued: 1 };
  } else if (/^\/api\/v1\/ventures\/[^/]+\/token$/.test(pathname)) {
    data = { queued: 1 };
  } else if (/^\/api\/v1\/ventures\/[^/]+\/(founders|products|disputes)$/.test(pathname)) {
    data = { ok: true };
  } else if (/^\/api\/v1\/ventures\/[^/]+$/.test(pathname)) {
    data = dossierFor(decodeURIComponent(pathname.split("/")[4] ?? ""));
  } else if (pathname === "/api/v1/chain-assets") {
    data = { items: [] };
  } else if (/^\/api\/v1\/claims\/[^/]+\/disputes$/.test(pathname)) {
    data = { id: id("demo-dispute"), status: "OPEN", simulated: true };
  } else if (pathname === "/api/v1/research/runs" && method === "POST") {
    const venture = ventureBySlugOrId(String(body.ventureId ?? demoVentures[0].id));
    const run = {
      id: id("demo-run"),
      question: String(body.question ?? "Demo research question"),
      status: "QUEUED",
      failureReason: null,
      createdAt: stamp(),
      finishedAt: null,
      venture: { id: venture.id, name: venture.name, slug: venture.slug },
      report: null,
    };
    demoMutable.runs.unshift(run as unknown as (typeof demoMutable.runs)[number]);
    data = { runId: run.id, status: run.status };
  } else if (pathname === "/api/v1/research/runs") {
    const venture = query.get("venture");
    data = venture
      ? demoMutable.runs.filter((r) => r.venture.id === venture || r.venture.slug === venture)
      : demoMutable.runs;
  } else if (/^\/api\/v1\/research\/runs\/[^/]+$/.test(pathname)) {
    const runId = pathname.split("/")[5];
    const run = demoMutable.runs.find((r) => r.id === runId) ?? demoMutable.runs[0];
    data = {
      ...run,
      ventureId: run.venture.id,
      failureReason: run.failureReason ?? null,
      finishedAt: run.finishedAt ?? null,
      report: run.report ?? null,
    };
  } else if (/^\/api\/v1\/reports\/[^/]+\/diff$/.test(pathname)) {
    const compareId = pathname.split("/")[4];
    const against = query.get("against") ?? "";
    const base = reportById(against);
    const compare = reportById(compareId);
    data = {
      base: base ? { id: base.id, title: base.title, createdAt: ago(60) } : { id: against, title: "Earlier report", createdAt: ago(60) },
      compare: compare ? { id: compare.id, title: compare.title, createdAt: ago(10) } : { id: compareId, title: "Current report", createdAt: ago(10) },
      sections: [{ heading: "Summary", status: "CHANGED", before: base?.sections[0]?.body ?? null, after: compare?.sections[0]?.body ?? null }],
      citations: { added: [], removed: [], kept: ["c1"] },
      summary: { added: 0, removed: 0, changed: 1, unchanged: 1 },
    };
  } else if (/^\/api\/v1\/reports\/[^/]+\/export$/.test(pathname)) {
    throw new Error("Demo report export is handled locally by the UI.");
  } else if (pathname === "/api/v1/markets" && method === "POST") {
    data = {
      recordId: id("demo-quote"),
      outAmount: "238000",
      slippageBps: Number(body.slippageBps ?? 50),
      priceImpactPct: 0.004,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      execution: { allowed: true, code: "DEMO", note: "Demo quote — nothing is broadcast." },
    };
  } else if (pathname === "/api/v1/markets") {
    data = demoMarketAssets;
  } else if (pathname === "/api/v1/trading/gates" || pathname === "/api/v1/admin/trading-gates") {
    data = demoTradingGates;
  } else if (pathname === "/api/v1/trading/order-intents" && method === "POST") {
    const intent = {
      id: id("demo-intent"),
      kind: "ORDER_INTENT",
      status: "INTENT_RECORDED",
      inputMint: String(body.inputMint ?? "So11111111111111111111111111111111111111112"),
      outputMint: String(body.outputMint ?? "demo-mint-helio"),
      inAmount: String(body.amount ?? "100000000"),
      outAmount: "238000",
      slippageBps: Number(body.slippageBps ?? 50),
      priceImpactPct: 0.004,
      quoteExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      failureReason: null,
      createdAt: stamp(),
    };
    demoMutable.intents.unshift(intent);
    data = { intent, readiness: demoTradingGates, note: "Demo intent — never signed or broadcast." };
  } else if (pathname === "/api/v1/trading/order-intents") {
    data = { items: demoMutable.intents, readiness: demoTradingGates };
  } else if (pathname === "/api/v1/billing/status") {
    data = {
      workspace: {
        provider: "PAYSTACK",
        configured: false,
        checkoutReady: false,
        webhookReady: false,
        currency: "USD",
        note: "Billing is disabled in the demo sandbox. No payment can be taken.",
        missingEnv: ["PAYSTACK_SECRET_KEY", "PAYSTACK_WEBHOOK_SECRET"],
        unconfiguredPlans: [],
        subscription: null,
        plan: demoPlan,
        entitlements: demoEntitlements,
        usage: demoUsage,
      },
      plans: [
        {
          code: demoPlan.code,
          name: demoPlan.name,
          monthlyPriceMicros: demoPlan.monthlyPriceMicros,
          currency: "USD",
          enterprise: false,
          supportTier: "STANDARD",
          entitlements: demoEntitlements,
        },
      ],
    };
  } else if (pathname === "/api/v1/billing/payments") {
    data = { payments: [] };
  } else if (pathname === "/api/v1/billing/verify") {
    data = { status: "PENDING", reference: String(body.reference ?? ""), planCode: null, paidAt: null, note: "Billing is disabled in demo mode." };
  } else if (pathname.startsWith("/api/v1/billing/")) {
    data = { status: "PENDING", reference: id("demo-ref"), planCode: null, paidAt: null, note: "Billing is disabled in demo mode." };
  } else if (pathname === "/api/v1/workspaces/demo-workspace/team") {
    const account = currentAccount();
    data = {
      seats: { planCode: "TEAM", limit: 5, members: 1, pendingInvitations: 0, used: 1, available: 4 },
      members: [{ membershipId: "demo-membership-1", userId: "demo-user", name: account.name, email: account.email, role: account.workspaceRole, createdAt: ago(1000) }],
      invitations: [],
    };
  } else if (/^\/api\/v1\/workspaces\/demo-workspace\/invitations$/.test(pathname) && method === "POST") {
    data = { id: id("demo-invite"), email: String(body.email ?? ""), role: String(body.role ?? "ANALYST"), expiresAt: ago(-60 * 24 * 7), createdAt: stamp() };
  } else if (/^\/api\/v1\/workspaces\/demo-workspace\/memberships\//.test(pathname) && method === "PATCH") {
    data = { id: pathname.split("/").pop(), role: String(body.role ?? "ANALYST") };
  } else if (pathname === "/api/v1/rooms" && method === "GET") {
    data = demoRooms.map(roomSummary);
  } else if (pathname === "/api/v1/rooms" && method === "POST") {
    const room: DemoRoom = {
      id: id("demo-room"),
      name: String(body.name ?? "New room"),
      description: null,
      myRole: "OWNER",
      createdAt: stamp(),
      members: [{ userId: "demo-user", name: currentAccount().name, email: currentAccount().email, role: "OWNER" }],
      collection: [],
      messages: [],
      assignments: [],
    };
    demoRooms.push(room);
    data = { id: room.id };
  } else if (/^\/api\/v1\/rooms\/[^/]+$/.test(pathname)) {
    const roomId = pathname.split("/")[4];
    const room = demoRooms.find((r) => r.id === roomId) ?? demoRooms[0];
    data = room;
  } else if (/^\/api\/v1\/rooms\/[^/]+\/activity$/.test(pathname)) {
    const roomId = pathname.split("/")[4];
    const room = demoRooms.find((r) => r.id === roomId);
    if (method === "DELETE") {
      const ventureId = query.get("ventureId");
      if (room) room.collection = room.collection.filter((c) => c.venture.id !== ventureId);
      data = { removed: ventureId };
    } else if (body.kind === "VENTURE") {
      const venture = ventureBySlugOrId(String(body.ventureId ?? "demo-v-helio"));
      if (room && !room.collection.some((c) => c.venture.id === venture.id)) {
        room.collection.push({ venture: { id: venture.id, name: venture.name, slug: venture.slug }, addedAt: stamp() });
      }
      data = { id: id("demo-rc"), ventureId: venture.id };
    } else {
      const message = { id: id("demo-msg"), body: String(body.body ?? ""), author: currentAccount().name ?? "Demo", createdAt: stamp() };
      if (room) room.messages.push(message);
      data = { id: message.id, createdAt: message.createdAt };
    }
  } else if (/^\/api\/v1\/rooms\/[^/]+\/members$/.test(pathname)) {
    data = { id: id("demo-rm"), role: String(body.role ?? "MEMBER") };
  } else if (/^\/api\/v1\/rooms\/[^/]+\/assignments$/.test(pathname)) {
    const roomId = pathname.split("/")[4];
    const room = demoRooms.find((r) => r.id === roomId);
    if (method === "PATCH" && room) {
      const target = room.assignments.find((a) => a.id === body.id);
      if (target && typeof body.status === "string") target.status = body.status;
      data = target ?? {};
    } else {
      const assignment = { id: id("demo-assign"), title: String(body.title ?? "Assignment"), status: "OPEN", assigneeId: null, resolutionNote: null };
      if (room) room.assignments.push(assignment);
      data = assignment;
    }
  } else if (pathname === "/api/v1/practice/transfers") {
    data = { transfers: [], networks: ["devnet", "testnet"], maxLamports: "50000000" };
  } else if (pathname === "/api/v1/onchain/attestations") {
    data = {
      attestations: [],
      config: { configured: false, network: "devnet", programId: null, rpcHost: "demo.invalid", missingEnv: ["ATTESTATION_PROGRAM_ID"] },
      kinds: ["REPORT", "EVIDENCE", "SCORECARD", "OTHER"],
    };
  } else if (pathname === "/api/v1/admin/users" && method === "PATCH") {
    const target = demoMutable.users.find((u) => u.id === body.id);
    if (target && typeof body.platformRole === "string") target.platformRole = body.platformRole;
    data = target ?? {};
  } else if (pathname === "/api/v1/admin/users") {
    data = demoMutable.users;
  } else if (pathname === "/api/v1/admin/overview") {
    data = {
      queue: [
        { status: "QUEUED", count: 0 },
        { status: "RUNNING", count: 0 },
        { status: "COMPLETED", count: 4 },
        { status: "FAILED", count: 0 },
      ],
      deadLetters: [],
      recentJobs: [],
      auditLog: [],
      stats: { users: demoMutable.users.length, ventures: demoVentures.length, evidence: 44, contradictedClaims: 0, researchFailures: 0 },
      breakers: { github: { state: "CLOSED", failures: 0 }, jupiter: { state: "CLOSED", failures: 0 } },
      integrations: {
        githubToken: { configured: true, requiredEnv: [], note: "Demo mode uses synthetic repository data." },
        billing: { provider: "PAYSTACK", configured: false, checkoutReady: false, webhookReady: false, missingEnv: ["PAYSTACK_SECRET_KEY"], configuredPlans: [], unconfiguredPlans: [], currency: "USD" },
        tradingExecutionEnv: { configured: false, note: "Demo trading is simulated locally." },
        email: { available: false, level: "DEMO", requiredEnv: [], from: null },
      },
    };
  } else if (pathname === "/api/v1/admin/billing") {
    data = {
      status: { provider: "PAYSTACK", configured: false, checkoutReady: false, webhookReady: false, missingEnv: ["PAYSTACK_SECRET_KEY"], configuredPlans: [], unconfiguredPlans: [], currency: "USD" },
      activeSubscriptions: 0,
      pastDue: 0,
      canceledLast30d: 0,
      mrrMicros: 0,
      revenueLast30dMicros: 0,
      paymentsLast30d: 0,
      webhookFailures: 0,
    };
  } else if (pathname.startsWith("/api/v1/admin/issuer") || pathname.startsWith("/api/v1/admin/disputes")) {
    data = [];
  } else if (pathname.startsWith("/api/v1/invitations")) {
    data = { ok: true };
  } else if (pathname === "/api/v1/demo/sessions" && method === "POST") {
    const venture = ventureBySlugOrId(String(body.ventureId ?? "demo-v-helio"));
    const session = {
      id: id("demo-session"),
      label: venture.name,
      question: String(body.question ?? "Demo research question"),
      status: "RUNNING" as const,
      startedAt: stamp(),
      steps: ["Collect public sources", "Grade evidence", "Cross-check claims", "Publish report"],
    };
    demoMutable.sessions.unshift(session);
    data = session;
  } else if (pathname === "/api/v1/demo/sessions") {
    data = demoMutable.sessions;
  } else if (pathname === "/api/v1/demo/trades") {
    data = demoMutable.trades;
  } else if (pathname === "/api/v1/auth/logout") {
    data = { ok: true };
  } else if (method === "POST" || method === "PATCH" || method === "DELETE") {
    data = { ok: true, simulated: true };
  } else {
    data = [] as unknown[];
  }

  return data as T;
}
