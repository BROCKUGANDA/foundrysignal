"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, ErrorState, LoadingState } from "@/components/fs";
import { api, type AccountState } from "@/lib/client/api";
import { getRoleWorkspace } from "@/lib/client/role-workspace";
import { titleForSection } from "@/lib/client/routes";
import { useApp } from "@/lib/client/store";

type Watchlist = { id: string; name: string; items: Array<{ ventureId: string; name: string; slug: string }> };
type Run = { id: string; question: string; status: string; venture: { name: string; slug: string }; report: { title: string; validationStatus: string } | null };
type AlertEvent = { id: string; kind: string; summary: string; createdAt: string; read: boolean; venture: { name: string; slug: string } };

/** New accounts get the getting-started checklist for their first 14 days. */
export const NEW_USER_ONBOARDING_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
export function isNewUser(account: Pick<AccountState, "createdAt">, now: number = Date.now()): boolean {
  if (!account.createdAt) return false;
  const created = Date.parse(account.createdAt);
  if (!Number.isFinite(created)) return false;
  return now - created <= NEW_USER_ONBOARDING_WINDOW_MS;
}

export function RoleDashboard({ account }: { account: AccountState }) {
  const navigate = useApp((s) => s.navigate);
  const workspace = getRoleWorkspace(account);
  const active = account.workspaces.find((w) => w.id === account.activeWorkspaceId);
  const lists = useQuery({
    queryKey: ["watchlists"],
    queryFn: () => api.get<Watchlist[]>("/api/v1/watchlists"),
  });
  const runs = useQuery({
    queryKey: ["research-runs", "dashboard", account.activeWorkspaceId],
    queryFn: () => api.get<Run[]>("/api/v1/research/runs"),
  });
  const events = useQuery({
    queryKey: ["alert-events"],
    queryFn: () => api.get<AlertEvent[]>("/api/v1/alerts/events"),
  });
  const [dismissed, setDismissed] = React.useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return window.localStorage.getItem(`fs_onboarding_dismissed:${account.userId}`) === "1";
  });

  const checklist = [
    { id: "watchlist", label: "Create a watchlist", done: (lists.data?.length ?? 0) > 0, action: () => navigate("watchlists") },
    { id: "research", label: "Run a research report", done: (runs.data?.length ?? 0) > 0, action: () => navigate("research") },
    { id: "discover", label: "Explore venture dossiers", done: (lists.data?.some((l) => l.items.length > 0) ?? false) || (runs.data?.length ?? 0) > 0, action: () => navigate("discover") },
    { id: "billing", label: "Review plan and entitlements", done: false, action: () => navigate("entitlements") },
  ];
  const doneCount = checklist.filter((s) => s.done).length;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <header className="space-y-3">
        <p className="text-sm text-ink-muted">{active?.name ?? "Active workspace"} · {account.workspaceRole}</p>
        <h1 className="text-3xl font-semibold">{workspace.title}</h1>
        <p className="max-w-3xl text-ink-muted">{workspace.description}</p>
        <p className="text-sm text-ink-muted">Your profile personalizes this page; permissions come from workspace membership. Plan limits and server checks still apply.</p>
      </header>

      {!dismissed && isNewUser(account) && (
        <Card>
          <CardHeader>
            <CardTitle>Getting started</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-ink-muted">{doneCount}/{checklist.length} steps complete. Use this workspace to move from discovery to evidence-backed research.</p>
            <ul className="space-y-2">
              {checklist.map((step) => (
                <li key={step.id} className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm">
                    <span className={step.done ? "text-[var(--fs-success-fg)]" : "text-ink-faint"} aria-hidden="true">{step.done ? "✓" : "○"}</span>
                    <span className={step.done ? "text-ink-muted line-through" : "text-ink"}>{step.label}</span>
                  </div>
                  {!step.done && <Button variant="secondary" size="sm" onClick={step.action}>Open</Button>}
                </li>
              ))}
            </ul>
            <Button variant="ghost" size="sm" onClick={() => { window.localStorage.setItem(`fs_onboarding_dismissed:${account.userId}`, "1"); setDismissed(true); }}>Dismiss</Button>
          </CardContent>
        </Card>
      )}

      <nav aria-label="Workspace priorities" className="flex flex-wrap gap-2">
        {workspace.priorities.map((section) => (
          <Button key={section} variant="secondary" onClick={() => navigate(section)}>{titleForSection(section)}</Button>
        ))}
      </nav>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Tracked ventures</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {lists.isPending ? <LoadingState rows={2} label="Loading workspace watchlists" /> : lists.isError ? (
              <ErrorState title="Watchlists unavailable" message="Workspace watchlists could not be loaded." onRetry={() => lists.refetch()} />
            ) : (
              <>
                <p>{lists.data.length} watchlists · {new Set(lists.data.flatMap((list) => list.items.map((item) => item.ventureId))).size} unique tracked ventures</p>
                {lists.data.length === 0 && <p className="text-ink-muted">No ventures tracked in this workspace yet. Start with Discover.</p>}
                {lists.data.slice(0, 3).map((list) => (
                  <div key={list.id} className="space-y-1">
                    <h2 className="font-medium">{list.name}</h2>
                    {list.items.slice(0, 3).map((item) => (
                      <Button key={item.ventureId} variant="secondary" onClick={() => navigate("dossier", { slug: item.slug })}>{item.name}</Button>
                    ))}
                  </div>
                ))}
              </>
            )}
            <Button variant="secondary" onClick={() => navigate("watchlists")}>Read watchlists</Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Recent workspace research</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {runs.isPending ? <LoadingState rows={2} label="Loading workspace research" /> : runs.isError ? (
              <ErrorState title="Research unavailable" message="Recent workspace research could not be loaded." onRetry={() => runs.refetch()} />
            ) : runs.data.length === 0 ? <p className="text-ink-muted">No research runs in this workspace yet. Explore a venture to begin a review.</p> : (
              <>
                <p className="text-sm text-ink-muted">Showing {Math.min(5, runs.data.length)} of the latest {runs.data.length} runs (up to 30 returned).</p>
                {runs.data.slice(0, 5).map((run) => (
                  <div key={run.id} className="space-y-1">
                    <p className="text-sm text-ink-muted">{run.venture.name} · {run.status}</p>
                    <Button variant="secondary" onClick={() => navigate("research", { venture: run.venture.slug, run: run.id })}>{run.report?.title ?? run.question}</Button>
                    {run.report && <Badge>{run.report.validationStatus}</Badge>}
                  </div>
                ))}
              </>
            )}
            <Button variant="secondary" onClick={() => navigate("research")}>Open research</Button>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Recent activity</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {events.isPending ? <LoadingState rows={2} label="Loading activity" /> : events.isError ? (
            <ErrorState title="Activity unavailable" message="Recent activity could not be loaded." onRetry={() => events.refetch()} />
          ) : (events.data?.length ?? 0) === 0 ? (
            <p className="text-ink-muted">No recent alert activity yet. Add ventures to watchlists to start monitoring.</p>
          ) : (
            <ul className="space-y-2">
              {events.data.slice(0, 6).map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <button className="text-left text-ink hover:text-[var(--fs-accent-fg)]" onClick={() => navigate("dossier", { slug: e.venture.slug })}>
                    <span className="font-medium">{e.venture.name}</span>
                    <span className="text-ink-muted"> — {e.summary}</span>
                  </button>
                  <span className="fs-data text-2xs text-ink-faint">{new Date(e.createdAt).toLocaleDateString()}</span>
                </li>
              ))}
            </ul>
          )}
          <Button variant="secondary" onClick={() => navigate("notifications")}>Open notifications</Button>
        </CardContent>
      </Card>

      <section aria-label="Authorized workspace actions" className="flex flex-wrap gap-3">
        {workspace.canEditWorkspace && <Button variant="secondary" onClick={() => navigate("watchlists")}>Manage watchlists and alerts</Button>}
        {workspace.canManageWorkspace && <Button variant="secondary" onClick={() => navigate("settings")}>Manage workspace and members</Button>}
        {workspace.canModerate && <Button variant="secondary" onClick={() => navigate("admin")}>Open administration</Button>}
        {!workspace.canEditWorkspace && <p className="text-sm text-ink-muted">Watchlist and alert changes require an analyst, admin, or owner workspace role. Research remains readable.</p>}
      </section>

    </div>
  );
}