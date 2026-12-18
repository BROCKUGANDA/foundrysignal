"use client";

// Demo API shim. Every call is answered locally from fabricated data — fetch is
// never invoked, so demo mode cannot reach auth routes, the database, provider
// APIs, the job queue or any trade execution path. Mutations only change
// in-memory arrays in the current browser tab.

import { DEMO_ROLE_BY_ID, demoAccountFor } from "@/lib/demo/roles";
import {
  demoCapabilities,
  demoMarketAssets,
  demoTradingGates,
  demoVentures,
  demoMutable,
} from "@/lib/demo/data";
import { useDemo } from "@/lib/demo/store";

const id = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
const stamp = () => new Date().toISOString();

function currentAccount() {
  const roleId = useDemo.getState().roleId;
  const role = roleId ? DEMO_ROLE_BY_ID[roleId] : null;
  return demoAccountFor(role ?? DEMO_ROLE_BY_ID.VIEWER);
}

function dossierFor(slug: string) {
  const venture = demoVentures.find((v) => v.slug === slug) ?? demoVentures[0];
  return {
    venture,
    summary: `${venture.name} — demo dossier assembled from fabricated public-source snapshots. No live provider calls were made.`,
    claims: [
      {
        id: "demo-claim-1",
        statement: `${venture.name} publishes verifiable repository activity.`,
        status: "SUPPORTED",
        confidence: "SOURCE_CONFIRMED",
        citations: ["https://example.invalid/source/1"],
      },
      {
        id: "demo-claim-2",
        statement: "Deployment coverage is independently corroborated.",
        status: "UNVERIFIED",
        confidence: "SELF_ASSERTED",
        citations: [],
      },
    ],
    evidence: [
      { id: "demo-evidence-1", kind: "REPOSITORY", source: "https://example.invalid/repo", capturedAt: stamp(), grade: "SOURCE_CONFIRMED" },
      { id: "demo-evidence-2", kind: "WEBSITE", source: venture.website, capturedAt: stamp(), grade: "SELF_ASSERTED" },
    ],
    founders: [{ id: "demo-founder-1", name: "Demo Founder", role: "Co-founder", source: "https://example.invalid/bio" }],
    token: null,
    signals: [{ id: "demo-signal-1", kind: "EVIDENCE_DELTA", label: "New evidence snapshot", at: stamp() }],
  };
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
  } else if (pathname === "/api/v1/capabilities") {
    data = demoCapabilities;
  } else if (pathname === "/api/v1/providers") {
    data = { providers: [] };
  } else if (pathname === "/api/v1/alerts/events") {
    data = demoMutable.alertEvents;
  } else if (pathname === "/api/v1/alerts") {
    if (method === "POST") {
      const alert = {
        id: id("demo-alert"),
        ventureId: String(body.ventureId ?? "demo-v-helio"),
        kind: String(body.kind ?? "EVIDENCE_DELTA"),
        active: true,
        label: "Demo alert",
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
      const list = { id: id("demo-wl"), name: String(body.name ?? "New watchlist"), items: [] as DemoWatchlistItems };
      demoMutable.watchlists.push(list);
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
      const venture = demoVentures.find((v) => v.id === body.ventureId) ?? demoVentures[0];
      const item = { ventureId: venture.id, name: venture.name, slug: venture.slug };
      if (list && !list.items.some((i) => i.ventureId === item.ventureId)) list.items.push(item);
      data = item;
    }
  } else if (pathname === "/api/v1/saved-searches") {
    if (method === "POST") {
      const saved = { id: id("demo-search"), name: String(body.name ?? "Saved search"), query: String(body.query ?? "") };
      demoMutable.savedSearches.push(saved);
      data = saved;
    } else if (method === "DELETE") {
      const targetId = query.get("id");
      demoMutable.savedSearches = demoMutable.savedSearches.filter((s) => s.id !== targetId);
      data = { deleted: true };
    } else {
      data = demoMutable.savedSearches;
    }
  } else if (pathname === "/api/v1/ventures") {
    data = { items: demoVentures, total: demoVentures.length };
  } else if (/^\/api\/v1\/ventures\/[^/]+$/.test(pathname)) {
    data = dossierFor(decodeURIComponent(pathname.split("/")[4] ?? ""));
  } else if (/^\/api\/v1\/ventures\/[^/]+\/evidence$/.test(pathname)) {
    data = dossierFor(decodeURIComponent(pathname.split("/")[4] ?? "")).evidence;
  } else if (/^\/api\/v1\/ventures\/[^/]+\/refresh$/.test(pathname)) {
    data = { queued: 1 };
  } else if (/^\/api\/v1\/ventures\/[^/]+\/(founders|token)$/.test(pathname)) {
    data = { ok: true, token: null };
  } else if (/^\/api\/v1\/claims\/[^/]+\/disputes$/.test(pathname)) {
    data = { id: id("demo-dispute"), status: "OPEN", simulated: true };
  } else if (pathname === "/api/v1/research/runs" && method === "POST") {
    const ventureId = String(body.ventureId ?? demoVentures[0].id);
    const venture = demoVentures.find((v) => v.id === ventureId) ?? demoVentures[0];
    const run = {
      id: id("demo-run"),
      question: String(body.question ?? "Demo research question"),
      status: "RUNNING",
      venture: { name: venture.name, slug: venture.slug },
      report: null,
      createdAt: stamp(),
    };
    demoMutable.runs.unshift(run);
    demoMutable.sessions.unshift({
      id: id("demo-session"),
      label: venture.name,
      question: run.question,
      status: "RUNNING",
      startedAt: stamp(),
      steps: ["Collect public sources", "Grade evidence", "Cross-check claims", "Publish report"],
    });
    data = { runId: run.id };
  } else if (pathname === "/api/v1/research/runs") {
    const venture = query.get("venture");
    data = venture ? demoMutable.runs.filter((r) => r.venture.slug === venture || r.venture.name === venture) : demoMutable.runs;
  } else if (/^\/api\/v1\/research\/runs\/[^/]+$/.test(pathname)) {
    const runId = pathname.split("/")[5];
    const run = demoMutable.runs.find((r) => r.id === runId) ?? demoMutable.runs[0];
    data = {
      ...run,
      ventureId: demoVentures[0].id,
      phase: "EVIDENCE_GRADING",
      progress: 62,
      findings: [],
      evidence: [],
      logs: ["Demo session — no live provider calls."],
    };
  } else if (pathname === "/api/v1/markets" && method === "POST") {
    data = {
      inputMint: String(body.inputMint ?? "USDC"),
      outputMint: String(body.outputMint ?? "HELIO"),
      amount: Number(body.amount ?? 100),
      price: 0.42,
      route: "SIMULATED",
      quoteId: id("demo-quote"),
      simulated: true,
    };
  } else if (pathname === "/api/v1/markets") {
    data = demoMarketAssets;
  } else if (pathname === "/api/v1/trading/gates") {
    data = demoTradingGates;
  } else if (pathname === "/api/v1/admin/trading-gates") {
    data = demoTradingGates;
  } else if (pathname === "/api/v1/trading/order-intents" && method === "POST") {
    const intent = {
      id: id("demo-intent"),
      side: (body.side === "SELL" ? "SELL" : "BUY") as "BUY" | "SELL",
      inputMint: String(body.inputMint ?? "USDC"),
      outputMint: String(body.outputMint ?? "HELIO"),
      amount: Number(body.amount ?? 100),
      status: "SIMULATED",
      createdAt: stamp(),
      note: "Demo intent — never signed or broadcast.",
    };
    demoMutable.intents.unshift(intent);
    demoMutable.trades.unshift({
      id: id("demo-trade"),
      time: stamp(),
      pair: `${intent.outputMint} / ${intent.inputMint}`,
      side: intent.side as "BUY" | "SELL",
      amount: intent.amount,
      price: 0.42,
      pnl: Number((Math.random() * 40 - 12).toFixed(2)),
      venue: "SIMULATED",
    });
    data = { intent, readiness: demoTradingGates, note: "Simulated only — no order was broadcast." };
  } else if (pathname === "/api/v1/trading/order-intents") {
    data = { intents: demoMutable.intents };
  } else if (pathname === "/api/v1/billing/status") {
    data = {
      workspace: { id: "demo-workspace", name: "Demo workspace", planCode: "EXPLORER", status: "DEMO" },
      plans: [],
    };
  } else if (pathname.startsWith("/api/v1/billing/")) {
    data = { simulated: true, verified: false, ok: false };
  } else if (pathname === "/api/v1/account/mfa") {
    data = { enabled: false, enrolled: false, simulated: true };
  } else if (pathname === "/api/v1/account/sessions") {
    data = [{ id: "demo-current-session", current: true, createdAt: stamp(), label: "Demo session" }];
  } else if (pathname.startsWith("/api/v1/account/")) {
    data = { ok: true, simulated: true };
  } else if (pathname === "/api/v1/admin/users" && method === "PATCH") {
    const target = demoMutable.users.find((u) => u.id === body.id);
    if (target && typeof body.platformRole === "string") target.platformRole = body.platformRole;
    data = target ?? {};
  } else if (pathname === "/api/v1/admin/users") {
    data = demoMutable.users;
  } else if (pathname === "/api/v1/admin/overview") {
    data = {
      users: demoMutable.users.length,
      workspaces: 1,
      pendingDisputes: 0,
      integrations: { email: false, githubToken: false },
      simulated: true,
    };
  } else if (pathname.startsWith("/api/v1/admin/disputes")) {
    data = [];
  } else if (pathname.startsWith("/api/v1/invitations")) {
    data = { invitations: [], ok: true };
  } else if (pathname === "/api/v1/demo/sessions" && method === "POST") {
    const venture = demoVentures.find((v) => v.id === body.ventureId) ?? demoVentures[0];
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

// Type alias used above without importing a runtime type into the shim.
type DemoWatchlistItems = Array<{ ventureId: string; name: string; slug: string }>;
