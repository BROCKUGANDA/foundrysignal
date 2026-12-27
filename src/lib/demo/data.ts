"use client";

// Deterministic demo datasets. Everything here is fabricated for the sandbox;
// none of it comes from — or is written to — the real database, providers or
// job queues. No wallet or order is ever broadcast.

export type DemoWatchlist = {
  id: string;
  name: string;
  items: Array<{ ventureId: string; name: string; slug: string; category: string; note: string | null; addedAt: string }>;
};

export type DemoReport = {
  id: string;
  title: string;
  validationStatus: string;
  validationIssues: string[];
  sections: Array<{ id: string; heading: string; body: string }>;
  citations: Record<string, { evidenceId: string; provider: string; collectedAt: string }>;
};

export type DemoRun = {
  id: string;
  question: string;
  status: string;
  failureReason: string | null;
  createdAt: string;
  finishedAt: string | null;
  venture: { id: string; name: string; slug: string };
  report: DemoReport | null;
};

export type DemoIntent = {
  id: string;
  kind: string;
  status: string;
  inputMint: string | null;
  outputMint: string | null;
  inAmount: string | null;
  outAmount: string | null;
  slippageBps: number | null;
  priceImpactPct: number | null;
  quoteExpiresAt: string | null;
  failureReason: string | null;
  createdAt: string;
};

export type DemoTrade = {
  id: string;
  time: string;
  pair: string;
  side: "BUY" | "SELL";
  amount: number;
  price: number;
  pnl: number;
  venue: string;
};

export type DemoSession = {
  id: string;
  label: string;
  question: string;
  status: "QUEUED" | "RUNNING" | "COMPLETE" | "FAILED";
  startedAt: string;
  steps: string[];
};

export type DemoAlert = {
  id: string;
  kind: string;
  active: boolean;
  venture: { name: string; slug: string };
  lastEvaluatedAt: string | null;
  events: Array<{ id: string; summary: string; createdAt: string; readAt: string | null }>;
};

export type DemoAlertEvent = {
  id: string;
  kind: string;
  venture: { name: string; slug: string };
  summary: string;
  createdAt: string;
  read: boolean;
};

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

export type DemoVenture = {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  category: string;
  ecosystem: string;
  status: string;
  website: string | null;
  repoCount: number;
  tokenCount: number;
  evidenceCount: number;
  claimCount: number;
  createdAt: string;
  updatedAt: string;
};

export const demoVentures: DemoVenture[] = [
  {
    id: "demo-v-helio",
    slug: "helio-grid",
    name: "Helio Grid",
    tagline: "Open energy settlement network for distributed solar",
    category: "RWA",
    ecosystem: "Solana",
    status: "ACTIVE",
    website: "https://example.invalid/helio",
    repoCount: 6,
    tokenCount: 1,
    evidenceCount: 14,
    claimCount: 9,
    createdAt: ago(60_000),
    updatedAt: ago(12),
  },
  {
    id: "demo-v-ledger",
    slug: "ledger-loom",
    name: "Ledger Loom",
    tagline: "Verifiable data pipelines for onchain accounting",
    category: "DEVTOOLS",
    ecosystem: "Solana",
    status: "ACTIVE",
    website: "https://example.invalid/ledgerloom",
    repoCount: 11,
    tokenCount: 0,
    evidenceCount: 22,
    claimCount: 12,
    createdAt: ago(40_000),
    updatedAt: ago(48),
  },
  {
    id: "demo-v-aurora",
    slug: "aurora-pay",
    name: "Aurora Pay",
    tagline: "Low-fee payment rails for merchant settlement",
    category: "PAYMENTS",
    ecosystem: "Solana",
    status: "ACTIVE",
    website: "https://example.invalid/aurora",
    repoCount: 4,
    tokenCount: 1,
    evidenceCount: 8,
    claimCount: 6,
    createdAt: ago(20_000),
    updatedAt: ago(90),
  },
];

export const demoWatchlists: DemoWatchlist[] = [
  {
    id: "demo-wl-energy",
    name: "Energy & infrastructure",
    items: [
      { ventureId: "demo-v-helio", name: "Helio Grid", slug: "helio-grid", category: "RWA", note: null, addedAt: ago(600) },
      { ventureId: "demo-v-ledger", name: "Ledger Loom", slug: "ledger-loom", category: "DEVTOOLS", note: null, addedAt: ago(590) },
    ],
  },
  {
    id: "demo-wl-payments",
    name: "Payments watch",
    items: [{ ventureId: "demo-v-aurora", name: "Aurora Pay", slug: "aurora-pay", category: "PAYMENTS", note: null, addedAt: ago(580) }],
  },
];

const demoReport = (id: string, title: string, validationStatus: string): DemoReport => ({
  id,
  title,
  validationStatus,
  validationIssues: [],
  sections: [
    {
      id: `${id}-summary`,
      heading: "Summary",
      body: "This demo report is fabricated for the sandbox. It demonstrates the report layout without contacting any provider.",
    },
    {
      id: `${id}-evidence`,
      heading: "Evidence",
      body: "Evidence grading in this demo uses deterministic sample snapshots. No live collection was performed.",
    },
  ],
  citations: {
    c1: { evidenceId: "demo-evidence-1", provider: "EXAMPLE", collectedAt: ago(60) },
  },
});

export const demoRuns: DemoRun[] = [
  {
    id: "demo-run-1",
    question: "Is Helio Grid's deployment coverage independently corroborated?",
    status: "COMPLETED",
    failureReason: null,
    createdAt: ago(45),
    finishedAt: ago(44),
    venture: { id: "demo-v-helio", name: "Helio Grid", slug: "helio-grid" },
    report: demoReport("demo-report-1", "Helio Grid — evidence review", "INDEPENDENTLY_CORROBORATED"),
  },
  {
    id: "demo-run-2",
    question: "Compare Aurora Pay settlement claims with repository activity.",
    status: "COMPLETED",
    failureReason: null,
    createdAt: ago(180),
    finishedAt: ago(179),
    venture: { id: "demo-v-aurora", name: "Aurora Pay", slug: "aurora-pay" },
    report: demoReport("demo-report-2", "Aurora Pay — claim check", "SOURCE_CONFIRMED"),
  },
];

export const demoIntents: DemoIntent[] = [
  {
    id: "demo-intent-1",
    kind: "ORDER_INTENT",
    status: "INTENT_RECORDED",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "demo-mint-helio",
    inAmount: "100000000",
    outAmount: "238000",
    slippageBps: 50,
    priceImpactPct: 0.004,
    quoteExpiresAt: ago(-5),
    failureReason: null,
    createdAt: ago(30),
  },
];

export const demoTrades: DemoTrade[] = [
  { id: "demo-trade-1", time: ago(28), pair: "HELIO / USDC", side: "BUY", amount: 250, price: 0.42, pnl: 18.4, venue: "SIMULATED" },
  { id: "demo-trade-2", time: ago(96), pair: "AUR / USDC", side: "SELL", amount: 120, price: 0.18, pnl: -6.2, venue: "SIMULATED" },
  { id: "demo-trade-3", time: ago(240), pair: "LL / USDC", side: "BUY", amount: 400, price: 1.05, pnl: 31.75, venue: "SIMULATED" },
];

export const demoSessions: DemoSession[] = [
  {
    id: "demo-session-1",
    label: "Helio Grid coverage review",
    question: "Is Helio Grid's deployment coverage independently corroborated?",
    status: "COMPLETE",
    startedAt: ago(45),
    steps: ["Collect public sources", "Grade evidence", "Cross-check claims", "Publish report"],
  },
  {
    id: "demo-session-2",
    label: "Aurora Pay claim check",
    question: "Compare Aurora Pay settlement claims with repository activity.",
    status: "COMPLETE",
    startedAt: ago(180),
    steps: ["Collect public sources", "Grade evidence", "Publish report"],
  },
];

export const demoAlerts: DemoAlert[] = [
  {
    id: "demo-alert-1",
    kind: "EVIDENCE_CONTRADICTED",
    active: true,
    venture: { name: "Helio Grid", slug: "helio-grid" },
    lastEvaluatedAt: ago(12),
    events: [{ id: "demo-event-1", summary: "Helio Grid — new evidence snapshot", createdAt: ago(12), readAt: null }],
  },
  {
    id: "demo-alert-2",
    kind: "MARKET_MOVE",
    active: true,
    venture: { name: "Aurora Pay", slug: "aurora-pay" },
    lastEvaluatedAt: ago(180),
    events: [],
  },
];

export const demoAlertEvents: DemoAlertEvent[] = [
  {
    id: "demo-event-1",
    kind: "EVIDENCE_CONTRADICTED",
    venture: { name: "Helio Grid", slug: "helio-grid" },
    summary: "Helio Grid — new evidence snapshot",
    createdAt: ago(12),
    read: false,
  },
  {
    id: "demo-event-2",
    kind: "MARKET_MOVE",
    venture: { name: "Aurora Pay", slug: "aurora-pay" },
    summary: "Aurora Pay — price move exceeded threshold",
    createdAt: ago(180),
    read: true,
  },
];

export const demoMarketAssets = [
  {
    mint: "demo-mint-helio",
    symbol: "HELIO",
    name: "Helio Grid",
    venture: { name: "Helio Grid", slug: "helio-grid" },
    association: "ISSUER_CLAIMED",
    decimals: 6,
    supply: "1000000000000",
    latestSnapshot: { priceUsd: 0.42, liquidityUsd: 182000, asOf: ago(30), provider: "DEMO" },
    live: { priceUsd: 0.42, liquidityUsd: 182000, asOf: ago(2) },
  },
  {
    mint: "demo-mint-aur",
    symbol: "AUR",
    name: "Aurora Pay",
    venture: { name: "Aurora Pay", slug: "aurora-pay" },
    association: "ISSUER_CLAIMED",
    decimals: 6,
    supply: "500000000000",
    latestSnapshot: { priceUsd: 0.18, liquidityUsd: 96000, asOf: ago(30), provider: "DEMO" },
    live: { priceUsd: 0.18, liquidityUsd: 96000, asOf: ago(2) },
  },
];

export const demoAdminUsers = [
  {
    id: "demo-u-1",
    email: "demo.owner@example.invalid",
    name: "Demo Owner",
    platformRole: "USER",
    userType: "VENTURE_INVESTOR",
    emailVerified: true,
    createdAt: ago(60_000),
    workspaces: [{ id: "demo-workspace", name: "Demo workspace", role: "OWNER" }],
  },
  {
    id: "demo-u-2",
    email: "demo.analyst@example.invalid",
    name: "Demo Analyst",
    platformRole: "USER",
    userType: "RESEARCH_ANALYST",
    emailVerified: true,
    createdAt: ago(50_000),
    workspaces: [{ id: "demo-workspace", name: "Demo workspace", role: "ANALYST" }],
  },
  {
    id: "demo-u-3",
    email: "demo.mod@example.invalid",
    name: "Demo Moderator",
    platformRole: "MODERATOR",
    userType: "RESEARCH_ANALYST",
    emailVerified: true,
    createdAt: ago(40_000),
    workspaces: [{ id: "demo-workspace", name: "Demo workspace", role: "ADMIN" }],
  },
];

export const demoCapabilities = {
  githubCollection: { available: true, level: "SIMULATED", requiredEnv: [] },
  solanaOnchain: { available: true, level: "SIMULATED_PUBLIC_RPC", requiredEnv: [] },
  marketData: { available: true, level: "SIMULATED", requiredEnv: [] },
  tradingExecution: {
    available: true,
    level: "SIMULATED",
    reason: "Demo mode — orders are simulated locally and never broadcast.",
    requiredEnv: [],
    reviewGatesComplete: true,
    killSwitchClear: true,
  },
  billing: {
    available: false,
    level: "DEMO",
    requiredEnv: [],
    provider: "PAYSTACK",
    checkoutReady: false,
    webhookReady: false,
    currency: "USD",
    reason: "Billing is disabled in demo mode.",
  },
  email: { available: false, level: "DEMO", requiredEnv: [] },
  aiResearch: { available: true, level: "SIMULATED", requiredEnv: [] },
  heliusIndexed: { available: false, level: "DEMO", requiredEnv: [] },
  oauth: { available: false, level: "DEMO", requiredEnv: [], providers: [] },
  sso: { available: false, level: "DEMO", requiredEnv: [] },
  mfa: { available: false, level: "DEMO", requiredEnv: [] },
};

export const demoTradingGates = {
  executionAllowed: true,
  blockReason: "Demo mode — simulated only.",
  conditions: { allReviewsApproved: true, killSwitchClear: true, envFlagSet: true },
  gates: [],
};

/** Demo workspace rides the Team plan so team/rooms/audit surfaces are explorable. */
export const demoEntitlements = {
  dossierAccess: "FULL",
  ventureRegistrations: 2000,
  researchRunsPerMonth: 400,
  watchlists: 100,
  alerts: true,
  reportExport: true,
  comparativeResearch: true,
  savedSearches: 200,
  priorityCollection: true,
  researchRooms: true,
  rolePermissions: true,
  auditExports: true,
  apiAccess: true,
  apiMonthlyCalls: 50_000,
  seats: 5,
  ssoScim: false,
} as const;

export const demoPlan = {
  code: "TEAM",
  name: "Team",
  monthlyPriceMicros: 299_000_000,
  enterprise: false,
  supportTier: "STANDARD" as const,
  entitlements: { ...demoEntitlements },
  subscription: null,
};

export const demoUsage = {
  ventureRegistrations: { key: "ventureRegistrations", used: 3, limit: 2000, remaining: 1997 },
  researchRunsPerMonth: { key: "researchRunsPerMonth", used: 2, limit: 400, remaining: 398 },
  watchlists: { key: "watchlists", used: 2, limit: 100, remaining: 98 },
  savedSearches: { key: "savedSearches", used: 0, limit: 200, remaining: 200 },
  seats: { key: "seats", used: 1, limit: 5, remaining: 4 },
  apiMonthlyCalls: { key: "apiMonthlyCalls", used: 0, limit: 50_000, remaining: 50_000 },
};

/** Mutable in-memory state for simulated actions. Lives only in the tab. */
export const demoMutable = {
  watchlists: demoWatchlists.map((w) => ({ ...w, items: [...w.items] })),
  runs: demoRuns.map((r) => ({ ...r })),
  intents: demoIntents.map((i) => ({ ...i })),
  trades: [...demoTrades],
  sessions: [...demoSessions],
  alerts: demoAlerts.map((a) => ({ ...a, events: [...a.events] })),
  alertEvents: demoAlertEvents.map((e) => ({ ...e })),
  savedSearches: [] as Array<{ id: string; name: string; query: Record<string, string>; createdAt: string }>,
  users: demoAdminUsers.map((u) => ({ ...u })),
};

/** Reset simulated state when entering/exiting the sandbox. */
export function resetDemoMutable(): void {
  demoMutable.watchlists = demoWatchlists.map((w) => ({ ...w, items: [...w.items] }));
  demoMutable.runs = demoRuns.map((r) => ({ ...r }));
  demoMutable.intents = demoIntents.map((i) => ({ ...i }));
  demoMutable.trades = [...demoTrades];
  demoMutable.sessions = [...demoSessions];
  demoMutable.alerts = demoAlerts.map((a) => ({ ...a, events: [...a.events] }));
  demoMutable.alertEvents = demoAlertEvents.map((e) => ({ ...e }));
  demoMutable.savedSearches = [];
  demoMutable.users = demoAdminUsers.map((u) => ({ ...u }));
}
