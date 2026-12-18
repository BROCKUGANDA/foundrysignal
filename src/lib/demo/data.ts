"use client";

// Deterministic demo datasets. Everything here is fabricated for the sandbox;
// none of it comes from — or is written to — the real database, providers or
// job queues. No wallet or order is ever broadcast.

export type DemoWatchlist = {
  id: string;
  name: string;
  items: Array<{ ventureId: string; name: string; slug: string }>;
};

export type DemoRun = {
  id: string;
  question: string;
  status: string;
  venture: { name: string; slug: string };
  report: { title: string; validationStatus: string } | null;
  createdAt: string;
};

export type DemoIntent = {
  id: string;
  side: "BUY" | "SELL";
  inputMint: string;
  outputMint: string;
  amount: number;
  status: string;
  createdAt: string;
  note: string;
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

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

export const demoVentures = [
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
      { ventureId: "demo-v-helio", name: "Helio Grid", slug: "helio-grid" },
      { ventureId: "demo-v-ledger", name: "Ledger Loom", slug: "ledger-loom" },
    ],
  },
  {
    id: "demo-wl-payments",
    name: "Payments watch",
    items: [{ ventureId: "demo-v-aurora", name: "Aurora Pay", slug: "aurora-pay" }],
  },
];

const demoReport = (id: string, title: string, validationStatus: string) => ({
  id,
  title,
  validationStatus,
  validationIssues: [] as string[],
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
    "c1": { evidenceId: "demo-evidence-1", provider: "EXAMPLE", collectedAt: ago(60) },
  } as Record<string, { evidenceId: string; provider: string; collectedAt: string }>,
});

export const demoRuns: DemoRun[] = [
  {
    id: "demo-run-1",
    question: "Is Helio Grid's deployment coverage independently corroborated?",
    status: "COMPLETED",
    venture: { name: "Helio Grid", slug: "helio-grid" },
    report: demoReport("demo-report-1", "Helio Grid — evidence review", "INDEPENDENTLY_CORROBORATED"),
    createdAt: ago(45),
  },
  {
    id: "demo-run-2",
    question: "Compare Aurora Pay settlement claims with repository activity.",
    status: "COMPLETED",
    venture: { name: "Aurora Pay", slug: "aurora-pay" },
    report: demoReport("demo-report-2", "Aurora Pay — claim check", "SOURCE_CONFIRMED"),
    createdAt: ago(180),
  },
];

export const demoIntents: DemoIntent[] = [
  {
    id: "demo-intent-1",
    side: "BUY",
    inputMint: "USDC",
    outputMint: "HELIO",
    amount: 250,
    status: "SIMULATED",
    createdAt: ago(30),
    note: "Demo intent — never signed or broadcast.",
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

export const demoAlerts = [
  { id: "demo-alert-1", ventureId: "demo-v-helio", kind: "EVIDENCE_DELTA", active: true, label: "Helio Grid — new evidence" },
  { id: "demo-alert-2", ventureId: "demo-v-aurora", kind: "CLAIM_STATUS", active: true, label: "Aurora Pay — claim status changed" },
];

export const demoAlertEvents = [
  { id: "demo-event-1", read: false, label: "Helio Grid — new evidence", createdAt: ago(12) },
  { id: "demo-event-2", read: true, label: "Aurora Pay — claim status changed", createdAt: ago(180) },
];

export const demoMarketAssets = [
  { id: "demo-m-helio", name: "Helio Grid", symbol: "HELIO", mint: "demo-mint-helio", priceUsd: 0.42, change24h: 4.8, volume24h: 182000 },
  { id: "demo-m-aur", name: "Aurora Pay", symbol: "AUR", mint: "demo-mint-aur", priceUsd: 0.18, change24h: -1.3, volume24h: 96000 },
  { id: "demo-m-ll", name: "Ledger Loom", symbol: "LL", mint: "demo-mint-ll", priceUsd: 1.05, change24h: 2.1, volume24h: 245000 },
];

export const demoAdminUsers = [
  { id: "demo-u-1", email: "demo.owner@example.invalid", name: "Demo Owner", platformRole: "USER", status: "ACTIVE" },
  { id: "demo-u-2", email: "demo.analyst@example.invalid", name: "Demo Analyst", platformRole: "USER", status: "ACTIVE" },
  { id: "demo-u-3", email: "demo.mod@example.invalid", name: "Demo Moderator", platformRole: "MODERATOR", status: "ACTIVE" },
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
  billing: { available: false, level: "DEMO", requiredEnv: [], reason: "Billing is disabled in demo mode." },
  email: { available: false, level: "DEMO", requiredEnv: [], reason: "No email is sent in demo mode." },
  aiResearch: { available: true, level: "SIMULATED", requiredEnv: [] },
  heliusIndexed: { available: false, level: "DEMO", requiredEnv: [] },
  oauth: { available: false, level: "DEMO", requiredEnv: [] },
  mfa: { available: false, level: "DEMO", requiredEnv: [] },
};

export const demoTradingGates = {
  executionAllowed: true,
  blockReason: "Demo mode — simulated only.",
  conditions: { allReviewsApproved: true, killSwitchClear: true, envFlagSet: true },
  gates: [],
};

/** Mutable in-memory state for simulated actions. Lives only in the tab. */
export const demoMutable = {
  watchlists: demoWatchlists.map((w) => ({ ...w, items: [...w.items] })),
  runs: [...demoRuns],
  intents: [...demoIntents],
  trades: [...demoTrades],
  sessions: [...demoSessions],
  alerts: demoAlerts.map((a) => ({ ...a })),
  alertEvents: demoAlertEvents.map((e) => ({ ...e })),
  savedSearches: [] as Array<{ id: string; name: string; query: string }>,
  users: demoAdminUsers.map((u) => ({ ...u })),
};

/** Reset simulated state when entering/exiting the sandbox. */
export function resetDemoMutable(): void {
  demoMutable.watchlists = demoWatchlists.map((w) => ({ ...w, items: [...w.items] }));
  demoMutable.runs = [...demoRuns];
  demoMutable.intents = [...demoIntents];
  demoMutable.trades = [...demoTrades];
  demoMutable.sessions = [...demoSessions];
  demoMutable.alerts = demoAlerts.map((a) => ({ ...a }));
  demoMutable.alertEvents = demoAlertEvents.map((e) => ({ ...e }));
  demoMutable.savedSearches = [];
  demoMutable.users = demoAdminUsers.map((u) => ({ ...u }));
}
