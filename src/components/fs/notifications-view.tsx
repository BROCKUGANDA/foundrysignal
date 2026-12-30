"use client";

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Card, CardContent, EmptyState, ErrorState, LoadingState, SectionShell, toast } from "@/components/fs";
import { api } from "@/lib/client/api";
import { useApp } from "@/lib/client/store";

interface AlertEvent {
  id: string;
  kind: string;
  venture: { name: string; slug: string };
  summary: string;
  createdAt: string;
  read: boolean;
}

interface BillingNotices {
  subscription: { status: string; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; provider: string } | null;
  failedPayment: { reference: string; planCode: string; createdAt: string } | null;
}

interface InvitationRow {
  id: string;
  role: string;
  expiresAt: string;
  createdAt: string;
  workspace: { id: string; name: string; kind: string };
}


const KIND_LABEL: Record<string, string> = {
  RELEASE_PUBLISHED: "Release",
  AUTHORITY_CHANGED: "Authority",
  EVIDENCE_CONTRADICTED: "Contradiction",
  REPO_ACTIVITY: "Repo activity",
  MARKET_MOVE: "Market move",
};

export function NotificationsView() {
  const navigate = useApp((s) => s.navigate);
  const qc = useQueryClient();
  const events = useQuery({ queryKey: ["alert-events"], queryFn: () => api.get<AlertEvent[]>("/api/v1/alerts/events"), refetchInterval: 60_000 });
  const invitations = useQuery({
    queryKey: ["account-invitations"],
    queryFn: () => api.get<{ invitations: InvitationRow[] }>("/api/v1/account/invitations"),
  });
  const acceptInvite = useMutation({
    mutationFn: (id: string) => api.post(`/api/v1/account/invitations/${id}/accept`, {}),
    onSuccess: () => {
      toast.success("Invitation accepted — switching workspace");
      qc.clear();
      window.location.assign("/dashboard");
    },
    onError: (e) => toast.apiError("Invitation not accepted", e),
  });
  const declineInvite = useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/account/invitations/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["account-invitations"] });
      toast.success("Invitation declined");
    },
    onError: (e) => toast.apiError("Invitation not declined", e),
  });
  const billing = useQuery({ queryKey: ["billing", "notices"], queryFn: () => api.get<BillingNotices>("/api/v1/billing/notices") });

  const markAllRead = useMutation({
    mutationFn: () => api.patch<{ updated: number }>("/api/v1/alerts/events", { all: true }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["alert-events"] });
      void qc.invalidateQueries({ queryKey: ["alerts-unread"] });
      toast.success("Notifications marked read");
    },
    onError: (e) => toast.apiError("Notifications not updated", e),
  });
  const markRead = useMutation({
    mutationFn: (id: string) => api.patch<{ updated: number }>("/api/v1/alerts/events", { ids: [id] }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["alert-events"] });
      void qc.invalidateQueries({ queryKey: ["alerts-unread"] });
    },
    onError: (e) => toast.apiError("Notification not updated", e),
  });

  const unread = (events.data ?? []).filter((e) => !e.read);
  const sub = billing.data?.subscription;
  const billingNotices: Array<{ tone: "warning" | "info" | "danger"; text: string; action?: () => void; actionLabel?: string }> = [];
  if (sub?.status === "PAST_DUE") billingNotices.push({ tone: "danger", text: "Your subscription payment is past due. Verify or update billing to keep paid access.", action: () => navigate("settings"), actionLabel: "Open billing" });
  if (sub?.cancelAtPeriodEnd) billingNotices.push({ tone: "warning", text: `Subscription is scheduled to cancel${sub.currentPeriodEnd ? ` on ${new Date(sub.currentPeriodEnd).toLocaleDateString()}` : " at period end"}.`, action: () => navigate("settings"), actionLabel: "Review" });
  const failedPayment = billing.data?.failedPayment;
  if (failedPayment) billingNotices.push({ tone: "warning", text: `A payment attempt failed (${failedPayment.reference}).`, action: () => navigate("settings"), actionLabel: "Review" });

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="fs-brand text-xl font-bold text-ink">Notifications</h1>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">Alert events and billing notices for your workspace.</p>
        </div>
        {unread.length > 0 && (
          <Button size="sm" variant="outline" loading={markAllRead.isPending} onClick={() => markAllRead.mutate()}>
            Mark all read
          </Button>
        )}
      </header>

      {invitations.data && invitations.data.invitations.length > 0 && (
        <SectionShell title="Workspace invitations" glyph="founder" id="fs-notices-invitations">
          <ul className="flex flex-col gap-2">
            {invitations.data.invitations.map((inv) => (
              <li key={inv.id}>
                <Card>
                  <CardContent className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-ink">
                        {inv.workspace.name} <span className="fs-data text-2xs text-ink-faint">· role {inv.role.toLowerCase()}</span>
                      </div>
                      <div className="text-2xs text-ink-faint">Expires {new Date(inv.expiresAt).toLocaleDateString()}</div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" loading={acceptInvite.isPending && acceptInvite.variables === inv.id} onClick={() => acceptInvite.mutate(inv.id)}>
                        Accept
                      </Button>
                      <Button size="sm" variant="outline" loading={declineInvite.isPending && declineInvite.variables === inv.id} onClick={() => declineInvite.mutate(inv.id)}>
                        Decline
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        </SectionShell>
      )}

      {billingNotices.length > 0 && (
        <SectionShell title="Billing notices" glyph="market" id="fs-notices-billing">
          <div className="flex flex-col gap-2">
            {billingNotices.map((n, i) => (
              <Card key={i}>
                <CardContent className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Badge tone={n.tone} dot>{n.tone === "danger" ? "action needed" : "notice"}</Badge>
                    <span className="text-xs text-ink-muted">{n.text}</span>
                  </div>
                  {n.action && <Button size="sm" variant="outline" onClick={n.action}>{n.actionLabel ?? "Open"}</Button>}
                </CardContent>
              </Card>
            ))}
          </div>
        </SectionShell>
      )}

      <SectionShell title="Alert events" glyph="watchlist" id="fs-notices-alerts">
        {events.isLoading && <LoadingState rows={3} label="Loading notifications" />}
        {events.isError && <ErrorState title="Notifications unavailable" message={(events.error as Error).message} onRetry={() => events.refetch()} />}
        {events.data && events.data.length === 0 && <EmptyState glyph="watchlist" title="No notifications yet" description="Alert events from watched ventures and billing notices will appear here." />}
        {events.data && events.data.length > 0 && (
          <ul className="flex flex-col gap-2">
            {events.data.slice(0, 50).map((e) => (
              <li key={e.id}>
                <Card>
                  <CardContent className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {!e.read && <span className="size-2 rounded-full bg-[var(--fs-accent)]" aria-label="Unread" />}
                        <Badge tone="neutral" size="sm">{KIND_LABEL[e.kind] ?? e.kind}</Badge>
                        <button className="text-xs font-medium text-ink hover:text-[var(--fs-accent-fg)]" onClick={() => navigate("dossier", { slug: e.venture.slug })}>
                          {e.venture.name}
                        </button>
                      </div>
                      <p className="mt-1 text-xs text-ink-muted">{e.summary}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span className="fs-data text-2xs text-ink-faint">{new Date(e.createdAt).toLocaleString()}</span>
                      {!e.read && (
                        <Button size="sm" variant="ghost" loading={markRead.isPending && markRead.variables === e.id} onClick={() => markRead.mutate(e.id)}>
                          Mark read
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </SectionShell>
    </div>
  );
}
