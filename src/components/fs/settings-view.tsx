"use client";

// Settings — account, workspace, capability registry (honest env-gated
// states), provider health, appearance, account deletion.

import React, { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CopyButton,
  Dialog,
  DialogContent,
  DialogFooter,
  ErrorState,
  Field,
  Icon,
  Input,
  LoadingState,
  MotionToggle,
  SectionShell,
  Select,
  ThemeMenuItems,
  cn,
  toast,
  type BadgeTone,
} from "@/components/fs";
import { api, type AccountState, type Capabilities } from "@/lib/client/api";
import { WalletLinkCard } from "@/components/fs/wallet-auth";
import { PracticeTransactionsCard } from "@/components/fs/practice";
import { AttestationsCard } from "@/components/fs/attestations";
import { DeveloperSettings } from "@/components/fs/developer-settings";
import { USER_TYPES, USER_TYPE_LABELS } from "@/lib/contracts/api";
import { useApp } from "@/lib/client/store";
import { planFeatureBullets } from "@/lib/domain/billing/plan-copy";
import { hasEntitlement, useEntitlements, USAGE_LABELS, usageText, type UsageMetric } from "@/lib/client/entitlements";

interface CapEntry {
  available: boolean;
  level: string;
  requiredEnv: string[];
  reason?: string;
}

interface SessionRow {
  id: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  activeWorkspaceId: string | null;
  current: boolean;
}

interface ProviderRow {
  name: string;
  health: string;
  configured: boolean;
  note: string;
  rateLimit: { limit: number | null; remaining: number | null; resetAt: string | null };
}

interface CheckoutPlan {
  code: string;
  name: string;
  monthlyPriceMicros: number;
  currency: string;
  enterprise: boolean;
  supportTier: "STANDARD" | "DEDICATED";
  entitlements: Record<string, unknown>;
}

interface BillingStatus {
  workspace: {
    provider: string;
    configured: boolean;
    checkoutReady: boolean;
    webhookReady: boolean;
    currency: string;
    note: string;
    missingEnv?: string[];
    unconfiguredPlans?: string[];
    subscription: {
      status: string;
      provider: string;
      cancelAtPeriodEnd: boolean;
      currentPeriodEnd: string | null;
      plan: { code: string; name: string } | null;
    } | null;
    plan: {
      code: string;
      name: string;
      monthlyPriceMicros: number;
      enterprise: boolean;
      supportTier: "STANDARD" | "DEDICATED";
      entitlements: Record<string, unknown>;
    };
    entitlements: Record<string, unknown>;
    usage: Record<string, UsageMetric>;
  };
  plans: CheckoutPlan[];
}

interface VerificationResult {
  status: string;
  reference: string;
  planCode: string | null;
  paidAt: string | null;
  note: string;
}

interface BillingPaymentRow {
  id: string;
  reference: string;
  planCode: string;
  amountSubunit: number;
  amountDisplay: string;
  currency: string;
  status: string;
  provider: string;
  channel: string | null;
  receiptNumber: string | null;
  paidAt: string | null;
  refundedAt: string | null;
  refundedAmountSubunit?: number;
  createdAt: string;
}

interface TeamMember {
  membershipId: string;
  userId: string;
  name: string | null;
  email: string;
  role: string;
  createdAt: string;
}

interface TeamInvitation {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  createdAt: string;
}

interface TeamPayload {
  seats: { planCode: string; limit: number; members: number; pendingInvitations: number; used: number; available: number | null };
  members: TeamMember[];
  invitations: TeamInvitation[];
}

const PROVIDER_TONE: Record<string, BadgeTone> = {
  HEALTHY: "success",
  RATE_LIMITED: "warning",
  DEGRADED: "warning",
};

const PERSONA_OPTIONS = USER_TYPES.map((value) => ({ value, label: USER_TYPE_LABELS[value] }));

function capabilityStateLabel(entry: CapEntry): string {
  return `${entry.level}${entry.available ? "" : " — unavailable"}`;
}

function CapRow({ capKey, entry }: { capKey: string; entry: CapEntry }) {
  return (
    <li className="flex items-start justify-between gap-3 border-b border-[var(--fs-border)] py-2 last:border-b-0">
      <div className="min-w-0">
        <div className="fs-data text-xs font-medium text-ink">{capKey}</div>
        {entry.reason ? <p className="text-2xs leading-relaxed text-ink-muted">{entry.reason}</p> : null}
        {!entry.available && entry.requiredEnv.length > 0 ? (
          <p className="fs-data text-2xs text-ink-faint">requires env: {entry.requiredEnv.join(", ")}</p>
        ) : null}
      </div>
      <Badge tone={entry.available ? "success" : "warning"} dot>
        <Icon name={entry.available ? "check" : "close"} size={10} />
        {capabilityStateLabel(entry)}
      </Badge>
    </li>
  );
}

function priceDisplay(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

/**
 * Billing — Paystack hosted checkout. Entitlements are granted only after
 * server-side Paystack verification or a signature-verified webhook.
 */
function BillingSection({
  canPurchase,
  requestedPlan,
}: {
  canPurchase: boolean;
  requestedPlan: string | null;
}) {
  const qc = useQueryClient();
  const searchParams = useSearchParams();
  const routeParams = useApp((s) => s.params);
  const returnReference =
    routeParams.billing === "return"
      ? routeParams.reference ?? null
      : searchParams?.get("billing") === "return"
        ? searchParams.get("reference")
        : null;
  const billing = useQuery({ queryKey: ["billing", "status"], queryFn: () => api.get<BillingStatus>("/api/v1/billing/status") });
  const history = useQuery({
    queryKey: ["billing", "history"],
    queryFn: () => api.get<{ payments: BillingPaymentRow[]; checkouts: Array<{ id: string; reference: string; planCode: string; amountDisplay: string; currency: string; status: string; failureReason: string | null; createdAt: string }> }>("/api/v1/billing/history"),
    enabled: !!billing.data,
  });
  const [verification, setVerification] = React.useState<VerificationResult | null>(null);
  const [pollAttempts, setPollAttempts] = React.useState(0);
  const [pollingStopped, setPollingStopped] = React.useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = React.useState(false);
  const autoCheckout = React.useRef<string | null>(null);
  const autoVerify = React.useRef<string | null>(null);

  const startCheckout = useMutation({
    mutationFn: (planCode: string) =>
      api.post<{ authorizationUrl: string; reference: string }>("/api/v1/billing/checkout", { planCode }),
    onSuccess: (data) => {
      window.location.assign(data.authorizationUrl);
    },
    onError: (e) => toast.apiError("Checkout not started", e),
  });

  const verify = useMutation({
    mutationFn: (reference: string) => api.post<VerificationResult>("/api/v1/billing/verify", { reference }),
    onSuccess: (data) => {
      setVerification(data);
      void qc.invalidateQueries({ queryKey: ["billing"] });
      void qc.invalidateQueries({ queryKey: ["entitlements"] });
      void qc.invalidateQueries({ queryKey: ["account"] });
      void qc.invalidateQueries({ queryKey: ["billing", "history"] });
      if (data.status === "SUCCEEDED") toast.success("Payment confirmed — subscription active");
      else if (data.status === "FAILED" || data.status === "ABANDONED") toast.error(data.note);
    },
    onError: (e) => toast.apiError("Verification failed", e),
  });

  const manage = useMutation({
    mutationFn: () => api.post<{ url: string }>("/api/v1/billing/manage", {}),
    onSuccess: (data) => window.location.assign(data.url),
    onError: (e) => toast.apiError("Billing management not opened", e),
  });

  const subscriptionAction = useMutation({
    mutationFn: (action: "cancel" | "resume") => api.post<{ action: string; note: string }>("/api/v1/billing/subscription", { action }),
    onSuccess: (data) => {
      setCancelDialogOpen(false);
      void qc.invalidateQueries({ queryKey: ["billing"] });
      void qc.invalidateQueries({ queryKey: ["entitlements"] });
      void qc.invalidateQueries({ queryKey: ["billing", "history"] });
      toast.success(data.note);
    },
    onError: (e) => toast.apiError("Subscription not updated", e),
  });

  // Deep link from /pricing (?checkout=<planCode>): workspace ADMINs go straight
  // into the Paystack checkout flow. Paid plans only; Explorer is free.
  React.useEffect(() => {
    if (!requestedPlan || !canPurchase || !billing.data) return;
    const plan = billing.data.plans.find((p) => p.code === requestedPlan);
    if (!plan || plan.monthlyPriceMicros <= 0) return;
    if (autoCheckout.current === requestedPlan) return;
    const subscription = billing.data.workspace.subscription;
    if (
      subscription?.provider === "paystack" &&
      subscription.status === "ACTIVE" &&
      billing.data.workspace.plan.code === requestedPlan
    ) {
      // Already on this active Paystack plan: never start another checkout.
      autoCheckout.current = requestedPlan;
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        if (url.searchParams.has("checkout")) {
          url.searchParams.delete("checkout");
          window.history.replaceState({}, "", url.toString());
        }
      }
      return;
    }
    if (!billing.data.workspace.configured) return;
    autoCheckout.current = requestedPlan;
    startCheckout.mutate(plan.code);
  }, [requestedPlan, canPurchase, billing.data, startCheckout]);

  // Paystack redirects back with ?billing=return&reference=...
  React.useEffect(() => {
    if (!returnReference || !canPurchase || !billing.data) return;
    if (autoVerify.current === returnReference) return;
    autoVerify.current = returnReference;
    verify.mutate(returnReference);
  }, [returnReference, canPurchase, billing.data, verify]);

  // Reset polling state whenever a different return reference is shown.
  React.useEffect(() => {
    setVerification(null);
    setPollAttempts(0);
    setPollingStopped(false);
  }, [returnReference]);

  // Poll only after an explicit PENDING response; stop on terminal/error states.
  React.useEffect(() => {
    if (!returnReference || !canPurchase) return;
    if (!verification || verification.status !== "PENDING") return;
    if (verify.isError || pollingStopped) return;
    if (pollAttempts >= 100) {
      setPollingStopped(true);
      return;
    }
    const id = window.setInterval(() => {
      if (verify.isPending) return;
      setPollAttempts((n) => n + 1);
      verify.mutate(returnReference);
    }, 3000);
    return () => window.clearInterval(id);
  }, [returnReference, canPurchase, verification, verify, verify.isError, verify.isPending, pollAttempts, pollingStopped]);

  return (
    <SectionShell title="Billing" glyph="market" id="fs-billing">
      {billing.isLoading && <LoadingState rows={2} label="Billing loading" />}
      {billing.isError && (
        /requires ADMIN/i.test((billing.error as Error).message) ? (
          <Card>
            <CardContent>
              <p className="text-xs leading-relaxed text-ink-muted">
                Billing details are visible to workspace admins and owners. Ask one of them to review plans and checkout.
              </p>
            </CardContent>
          </Card>
        ) : (
          <ErrorState title="Billing unavailable" message={(billing.error as Error).message} onRetry={() => billing.refetch()} />
        )
      )}
      {billing.data && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={billing.data.workspace.configured ? "success" : "warning"} dot>
              <Icon name={billing.data.workspace.configured ? "check" : "close"} size={10} />
              PAYSTACK {billing.data.workspace.configured ? "configured" : "not configured"}
            </Badge>
            <Badge tone="info" dot>
              Effective plan: {billing.data.workspace.plan.name}
            </Badge>
            {billing.data.workspace.subscription && (
              <Badge tone={billing.data.workspace.subscription.status === "ACTIVE" ? "success" : "warning"} dot>
                {billing.data.workspace.subscription.plan?.name ?? "plan"} · {billing.data.workspace.subscription.status}
                {billing.data.workspace.subscription.cancelAtPeriodEnd ? " · cancels at period end" : ""}
              </Badge>
            )}
          </div>

          {!billing.data.workspace.configured && (
            <div className="rounded-lg border border-dashed border-[var(--fs-border-strong)] bg-surface-2 p-3">
              <div className="fs-data text-2xs font-semibold text-[var(--fs-warning-fg)]">
                Configuration required — checkout is unavailable
              </div>
              <p className="mt-1.5 text-2xs leading-relaxed text-ink-muted">{billing.data.workspace.note}</p>
              {billing.data.workspace.missingEnv && billing.data.workspace.missingEnv.length > 0 && (
                <ul className="fs-data mt-2 flex flex-col gap-1 text-2xs text-ink-faint">
                  {billing.data.workspace.missingEnv.map((env) => (
                    <li key={env}>· {env}</li>
                  ))}
                </ul>
              )}
              {billing.data.workspace.unconfiguredPlans && billing.data.workspace.unconfiguredPlans.length > 0 && (
                <p className="fs-data mt-2 text-2xs text-ink-faint">
                  Unconfigured plans: {billing.data.workspace.unconfiguredPlans.join(", ")} · run `bun run billing:paystack:setup`
                </p>
              )}
            </div>
          )}

          {requestedPlan && !canPurchase && (
            <p className="rounded-md border border-[var(--fs-border)] bg-surface-2 px-3 py-2 text-2xs leading-relaxed text-ink-muted">
              Checkout was requested for <span className="fs-data">{requestedPlan}</span>. Only workspace admins and owners can complete a purchase.
            </p>
          )}

          {verification && (
            <div
              className={cn(
                "rounded-md border px-3 py-2 text-2xs leading-relaxed",
                verification.status === "SUCCEEDED"
                  ? "border-[var(--fs-success-border)] bg-[var(--fs-success-bg)] text-[var(--fs-success-fg)]"
                  : verification.status === "PENDING"
                    ? "border-[var(--fs-border)] bg-surface-2 text-ink-muted"
                    : "border-[var(--fs-danger-border)] bg-[var(--fs-danger-bg)] text-[var(--fs-danger-fg)]"
              )}
            >
              <div className="font-medium">{verification.status} · {verification.reference}</div>
              <div className="mt-0.5">{verification.note}</div>
              {verification.status === "PENDING" && pollingStopped && (
                <div className="mt-1 text-ink-muted">
                  Still pending after several checks. Paystack will notify us when it completes; refresh this page later.
                </div>
              )}
            </div>
          )}
          {verify.isError && !verification && returnReference && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--fs-danger-border)] bg-[var(--fs-danger-bg)] px-3 py-2 text-2xs leading-relaxed text-[var(--fs-danger-fg)]">
              <span>Verification failed: {verify.error instanceof Error ? verify.error.message : "try again"}</span>
              <Button size="sm" variant="outline" loading={verify.isPending} onClick={() => verify.mutate(returnReference)}>
                Retry verification
              </Button>
            </div>
          )}

          <Card>
            <CardContent className="flex flex-col gap-3">
              {(() => {
                const sub = billing.data.workspace.subscription;
                const latestFailed = history.data?.payments.find((p) => p.status === "FAILED");
                const pastDue = sub?.status === "PAST_DUE";
                const canCancel = canPurchase && sub?.provider === "paystack" && ["ACTIVE", "TRIALING"].includes(sub.status) && !sub.cancelAtPeriodEnd;
                const canResume = canPurchase && sub?.provider === "paystack" && ["ACTIVE", "TRIALING"].includes(sub.status) && sub.cancelAtPeriodEnd;
                const periodEnded = !!sub?.currentPeriodEnd && new Date(sub.currentPeriodEnd).getTime() < Date.now();
                return (
                  <>
                    {(pastDue || latestFailed) && (
                      <div className="rounded-md border border-[var(--fs-warning-border)] bg-[var(--fs-warning-bg)] px-3 py-2 text-2xs leading-relaxed text-[var(--fs-warning-fg)]">
                        {pastDue ? "Payment is past due. Update your payment method or verify the latest charge to keep access." : `Latest payment failed${latestFailed?.reference ? ` (${latestFailed.reference})` : ""}.`}
                      </div>
                    )}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="fs-label">Current plan</div>
                        <div className="mt-0.5 text-sm font-medium text-ink">
                          {billing.data.workspace.plan.name}
                          {billing.data.workspace.plan.monthlyPriceMicros > 0
                            ? ` · ${priceDisplay(billing.data.workspace.plan.monthlyPriceMicros)} ${billing.data.workspace.currency}/mo`
                            : billing.data.workspace.plan.enterprise ? " · Custom" : " · Free"}
                        </div>
                        {sub?.currentPeriodEnd && (
                          <div className="fs-data mt-1 text-2xs text-ink-faint">
                            Current period ends {new Date(sub.currentPeriodEnd).toLocaleDateString()}
                            {sub.cancelAtPeriodEnd ? " · cancels at period end" : ""}
                          </div>
                        )}
                        {sub?.status && <div className="fs-data mt-1 text-2xs text-ink-faint">Status: {sub.status}</div>}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {canPurchase && sub?.provider === "paystack" && ["ACTIVE", "PAST_DUE"].includes(sub.status) && (
                          <Button size="sm" variant="outline" loading={manage.isPending} loadingLabel="Opening" onClick={() => manage.mutate()}>
                            Manage subscription
                          </Button>
                        )}
                        {canResume && (
                          <Button size="sm" variant="outline" loading={subscriptionAction.isPending && subscriptionAction.variables === "resume"} disabled={periodEnded} onClick={() => subscriptionAction.mutate("resume")}>
                            Resume subscription
                          </Button>
                        )}
                        {canCancel && (
                          <Button size="sm" variant="outline" onClick={() => setCancelDialogOpen(true)}>
                            Cancel at period end
                          </Button>
                        )}
                      </div>
                    </div>
                    <Dialog open={cancelDialogOpen} onOpenChange={setCancelDialogOpen}>
                      <DialogContent title="Cancel at period end?" description={`Your plan stays active until ${sub?.currentPeriodEnd ? new Date(sub.currentPeriodEnd).toLocaleDateString() : "the current period ends"}. You can resubscribe later.`}>
                        <DialogFooter>
                          <Button size="sm" variant="ghost" onClick={() => setCancelDialogOpen(false)}>Keep plan</Button>
                          <Button size="sm" variant="destructive" loading={subscriptionAction.isPending && subscriptionAction.variables === "cancel"} onClick={() => subscriptionAction.mutate("cancel")}>
                            Cancel at period end
                          </Button>
                        </DialogFooter>
                      </DialogContent>
                    </Dialog>
                  </>
                );
              })()}

              <div className="grid gap-2 sm:grid-cols-2">
                {Object.values(billing.data.workspace.usage).map((metric) => (
                  <div key={metric.key} className="rounded-md border border-[var(--fs-border)] bg-surface-2 px-3 py-2">
                    <div className="flex items-center justify-between gap-2 text-2xs">
                      <span className="text-ink-muted">{USAGE_LABELS[metric.key] ?? metric.key}</span>
                      <span className="fs-data text-ink">{usageText(metric)}</span>
                    </div>
                    {metric.limit > 0 && (
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--fs-border)]" aria-hidden="true">
                        <div
                          className="h-full rounded-full bg-[var(--fs-accent)]"
                          style={{ width: `${Math.min(100, Math.round((metric.used / metric.limit) * 100))}%` }}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {billing.data.workspace.configured && (
            <div className="flex flex-col gap-2">
              {(() => {
                const subscription = billing.data.workspace.subscription;
                const isTrial = subscription?.status === "TRIALING" && subscription.provider !== "paystack";
                return billing.data.plans.map((plan) => {
                  const samePlan = billing.data.workspace.plan.code === plan.code;
                  const activePaystackSame =
                    samePlan && subscription?.provider === "paystack" && subscription.status === "ACTIVE";
                  const paidPaystack = subscription?.provider === "paystack" && ["ACTIVE", "PAST_DUE"].includes(subscription.status);
                  const actionLabel = activePaystackSame
                    ? "Current plan"
                    : samePlan && isTrial
                      ? `Subscribe to ${plan.name}`
                      : samePlan && subscription && subscription.provider !== "paystack"
                        ? "Move to Paystack"
                        : samePlan
                          ? "Restart plan"
                          : paidPaystack
                            ? `Switch to ${plan.name}`
                            : "Choose plan";
                  return (
                <div
                  key={plan.code}
                  className={cn(
                    "flex flex-col gap-2 rounded-md border bg-surface-2 px-3 py-2.5",
                    requestedPlan === plan.code ? "border-[var(--fs-accent)] ring-1 ring-[var(--fs-accent)]" : "border-[var(--fs-border)]",
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-ink">{plan.name}</div>
                      <div className="fs-data text-2xs text-ink-faint">
                        {priceDisplay(plan.monthlyPriceMicros)} {plan.currency} / month
                        {samePlan ? (isTrial ? " · trial" : " · current") : ""}
                      </div>
                    </div>
                    {canPurchase ? (
                      <Button
                        size="sm"
                        variant={activePaystackSame ? "outline" : "primary"}
                        disabled={activePaystackSame}
                        onClick={() => startCheckout.mutate(plan.code)}
                        loading={startCheckout.isPending && startCheckout.variables === plan.code}
                        loadingLabel="Opening Paystack"
                      >
                        {actionLabel}
                      </Button>
                    ) : (
                      <span className="fs-data text-2xs text-ink-faint">admin only</span>
                    )}
                  </div>
                  <ul className="grid gap-1 text-2xs text-ink-muted sm:grid-cols-2">
                    {planFeatureBullets(plan).map((feature) => (
                      <li key={feature} className="flex items-start gap-1.5">
                        <span aria-hidden="true" className="mt-1.5 size-1 shrink-0 rounded-full bg-[var(--fs-accent)]" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                </div>
                  );
                });
              })()}
              {!canPurchase && (
                <p className="text-2xs leading-relaxed text-ink-faint">
                  Purchases are restricted to workspace admins and owners.
                </p>
              )}
            </div>
          )}

          {canPurchase && history.data && (history.data.payments.length > 0 || history.data.checkouts.length > 0) && (
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Billing history</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {history.data.payments.length > 0 && (
                  <div>
                    <div className="fs-label mb-2">Payments</div>
                    <ul className="flex flex-col divide-y divide-[var(--fs-border)]">
                      {history.data.payments.map((p) => (
                        <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-2xs">
                          <div className="min-w-0">
                            <div className="text-ink">{p.planCode} · {p.amountDisplay} {p.currency}</div>
                            <div className="fs-data text-ink-faint">
                              {p.reference} · {p.provider}{p.channel ? ` · ${p.channel}` : ""}
                              {p.receiptNumber ? ` · receipt ${p.receiptNumber}` : ""}
                            </div>
                            {(p.refundedAmountSubunit ?? 0) > 0 && (
                              <div className="fs-data text-ink-faint">
                                Refunded {(p.refundedAmountSubunit! / 100).toFixed(2)} {p.currency}
                                {p.refundedAt ? ` on ${new Date(p.refundedAt).toLocaleDateString()}` : ""}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={p.status === "SUCCEEDED" ? "success" : p.status === "REFUNDED" || p.status === "PARTIALLY_REFUNDED" ? "warning" : p.status === "FAILED" ? "danger" : "neutral"}>{p.status}</Badge>
                            <span className="fs-data text-ink-faint">{p.paidAt ? new Date(p.paidAt).toLocaleDateString() : "—"}</span>
                            <a
                              href={`/api/v1/billing/payments/${p.id}/receipt`}
                              target="_blank"
                              rel="noreferrer"
                              className="fs-data text-2xs text-[var(--fs-accent-fg)] underline underline-offset-2"
                            >
                              Receipt
                            </a>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {history.data.checkouts.length > 0 && (
                  <div>
                    <div className="fs-label mb-2">Checkout attempts</div>
                    <ul className="flex flex-col divide-y divide-[var(--fs-border)]">
                      {history.data.checkouts.map((c) => (
                        <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-2xs">
                          <div className="min-w-0">
                            <div className="text-ink">{c.planCode} · {c.amountDisplay} {c.currency}</div>
                            <div className="fs-data text-ink-faint">{c.reference}{c.failureReason ? ` · ${c.failureReason}` : ""}</div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={c.status === "SUCCEEDED" ? "success" : c.status === "PENDING" ? "warning" : "neutral"}>{c.status}</Badge>
                            <span className="fs-data text-ink-faint">{new Date(c.createdAt).toLocaleDateString()}</span>
                            {c.status === "PENDING" && (
                              <Button
                                size="sm"
                                variant="outline"
                                loading={verify.isPending && verify.variables === c.reference}
                                onClick={() => verify.mutate(c.reference)}
                              >
                                Verify
                              </Button>
                            )}
                            {(c.status === "FAILED" || c.status === "ABANDONED") && (
                              <Button
                                size="sm"
                                variant="outline"
                                loading={startCheckout.isPending && startCheckout.variables === c.planCode}
                                onClick={() => startCheckout.mutate(c.planCode)}
                              >
                                Retry
                              </Button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <p className="text-2xs leading-relaxed text-ink-faint">
            Paystack hosts checkout and stores your payment method. Entitlements change only after server-side verification or a
            signature-verified Paystack webhook — never from client input. Paid research services additionally require the legal
            review gates before commercial activation.
          </p>
        </div>
      )}
    </SectionShell>
  );
}

function WorkspaceSection({
  account,
  onAccountRefresh,
}: {
  account: AccountState;
  onAccountRefresh: (a: AccountState) => void;
}) {
  const qc = useQueryClient();
  const current = account.workspaces.find((w) => w.id === account.activeWorkspaceId) ?? account.workspaces[0];
  const [name, setName] = useState(current?.name ?? "");
  const [newName, setNewName] = useState("");
  const canRename = account.workspaceRole === "OWNER" || account.workspaceRole === "ADMIN";

  const rename = useMutation({
    mutationFn: () => api.patch<{ workspace: { id: string; name: string } }>(`/api/v1/workspaces/${account.activeWorkspaceId}`, { name: name.trim() }),
    onSuccess: (data) => {
      onAccountRefresh({
        ...account,
        workspaces: account.workspaces.map((w) => (w.id === data.workspace.id ? { ...w, name: data.workspace.name } : w)),
      });
      void qc.invalidateQueries({ queryKey: ["account"] });
      toast.success("Workspace renamed");
    },
    onError: (e) => toast.apiError("Workspace not renamed", e),
  });

  const create = useMutation({
    mutationFn: () => api.post<{ workspace: { id: string; name: string } }>("/api/v1/workspaces", { name: newName.trim() }),
    onSuccess: (data) => {
      toast.success(`Workspace "${data.workspace.name}" created`);
      qc.clear();
      window.location.assign("/settings");
    },
    onError: (e) => toast.apiError("Workspace not created", e),
  });

  React.useEffect(() => {
    setName(current?.name ?? "");
  }, [current?.id, current?.name]);

  return (
    <SectionShell title="Workspace" glyph="founder" id="fs-workspace">
      <div className="flex flex-col gap-3">
        <Card>
          <CardHeader><CardTitle className="text-sm">Current workspace</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="fs-data text-2xs text-ink-faint">
              {current?.kind?.toLowerCase() ?? "personal"} · your role {account.workspaceRole}
            </div>
            {canRename ? (
              <div className="flex flex-wrap items-end gap-2">
                <Field id="fs-workspace-name" label="Workspace name" className="min-w-56 flex-1">
                  {(props) => <Input {...props} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />}
                </Field>
                <Button
                  size="sm"
                  disabled={name.trim().length < 2 || name.trim() === current?.name}
                  loading={rename.isPending}
                  onClick={() => rename.mutate()}
                >
                  Save name
                </Button>
              </div>
            ) : (
              <p className="text-xs text-ink-muted">Only workspace OWNER or ADMIN can rename this workspace.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Create a workspace</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-2">
            <p className="text-2xs leading-relaxed text-ink-muted">
              Start a separate TEAM workspace. It begins on Explorer; choose a plan in Billing to unlock team features.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <Field id="fs-new-workspace-name" label="New workspace name" className="min-w-56 flex-1">
                {(props) => <Input {...props} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Diligence team" maxLength={120} />}
              </Field>
              <Button
                size="sm"
                disabled={newName.trim().length < 2}
                loading={create.isPending}
                loadingLabel="Creating"
                onClick={() => create.mutate()}
              >
                Create workspace
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </SectionShell>
  );
}

function TeamSection({ account, canManage }: { account: AccountState; canManage: boolean }) {
  const qc = useQueryClient();
  const team = useQuery({
    queryKey: ["workspace-team", account.activeWorkspaceId],
    queryFn: () => api.get<TeamPayload>(`/api/v1/workspaces/${account.activeWorkspaceId}/team`),
    enabled: canManage,
  });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("ANALYST");
  const [lastInvite, setLastInvite] = useState<{ acceptUrl: string; delivered: boolean; email: string } | null>(null);
  const [pendingRemove, setPendingRemove] = useState<TeamMember | null>(null);

  const invite = useMutation({
    mutationFn: (input: { email: string; role: string }) =>
      api.post<{ invitationId: string; acceptUrl: string; delivered: boolean; devLink: boolean; expiresAt: string }>(
        `/api/v1/workspaces/${account.activeWorkspaceId}/invitations`,
        { email: input.email.trim(), role: input.role },
      ),
    onSuccess: (data, input) => {
      setEmail("");
      setLastInvite({ acceptUrl: data.acceptUrl, delivered: data.delivered, email: input.email.trim() });
      void qc.invalidateQueries({ queryKey: ["workspace-team"] });
      void qc.invalidateQueries({ queryKey: ["entitlements"] });
      if (data.delivered) toast.success("Invitation sent");
      else toast.warning("Invitation saved — share the link manually", { description: "Email delivery is not configured or failed." });
    },
    onError: (e) => toast.apiError("Invitation not sent", e),
  });

  const removeMember = useMutation({
    mutationFn: (member: TeamMember) =>
      api.del(`/api/v1/workspaces/${account.activeWorkspaceId}/memberships/${member.membershipId}`),
    onSuccess: (data, member) => {
      setPendingRemove(null);
      void qc.invalidateQueries({ queryKey: ["workspace-team"] });
      void qc.invalidateQueries({ queryKey: ["entitlements"] });
      if (member.userId === account.userId) {
        toast.success("You left the workspace");
        window.location.assign("/settings");
      } else {
        toast.success(`${member.email} removed`);
      }
    },
    onError: (e) => toast.apiError("Member not removed", e),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/invitations/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["workspace-team"] });
      void qc.invalidateQueries({ queryKey: ["entitlements"] });
    },
    onError: (e) => toast.apiError("Invitation not revoked", e),
  });
  const changeRole = useMutation({
    mutationFn: (input: { memberId: string; role: string }) =>
      api.patch(`/api/v1/workspaces/${account.activeWorkspaceId}/memberships/${input.memberId}`, { role: input.role }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["workspace-team"] });
      toast.success("Role updated");
    },
    onError: (e) => toast.apiError("Role not updated", e),
  });

  if (!canManage) return null;
  const paymentRequired = team.error instanceof Error && "status" in team.error && team.error.status === 402;

  return (
    <SectionShell title="Team & seats" glyph="founder" id="fs-team">
      {team.isLoading && <LoadingState rows={2} label="Team loading" />}
      {team.isError && (
        paymentRequired ? (
          <Card>
            <CardContent>
              <p className="text-xs leading-relaxed text-ink-muted">
                Team management is a Team/Enterprise feature. Upgrade to invite members, assign roles and manage seats.
              </p>
            </CardContent>
          </Card>
        ) : (
          <ErrorState title="Team unavailable" message={(team.error as Error).message} onRetry={() => team.refetch()} />
        )
      )}
      {team.data && (
        <div className="flex flex-col gap-3">
          <Card>
            <CardContent className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="fs-label">Seats</div>
                <span className="fs-data text-2xs text-ink-muted">
                  {team.data.seats.used} / {team.data.seats.limit === -1 ? "Unlimited" : team.data.seats.limit} used
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[var(--fs-border)]" aria-hidden="true">
                <div
                  className="h-full rounded-full bg-[var(--fs-accent)]"
                  style={{ width: team.data.seats.limit === -1 ? "100%" : `${Math.min(100, Math.round((team.data.seats.used / Math.max(1, team.data.seats.limit)) * 100))}%` }}
                />
              </div>
              <div className="fs-data text-2xs text-ink-faint">
                {team.data.seats.members} member(s) · {team.data.seats.pendingInvitations} pending invitation(s)
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-sm">Members</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-2">
              {team.data.members.map((m) => (
                <div key={m.membershipId} className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--fs-border)] pb-2 last:border-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="text-xs text-ink">{m.name ?? m.email}</div>
                    <div className="fs-data text-2xs text-ink-faint">{m.email}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      size="sm"
                      aria-label={`Role for ${m.email}`}
                      value={m.role}
                      disabled={account.workspaceRole !== "OWNER" && !["ANALYST", "VIEWER"].includes(m.role)}
                      options={(() => {
                        const roles = account.workspaceRole === "OWNER" ? ["OWNER", "ADMIN", "ANALYST", "VIEWER"] : ["ANALYST", "VIEWER"];
                        const withCurrent = roles.includes(m.role) ? roles : [...roles, m.role];
                        return withCurrent.map((r) => ({ value: r, label: r }));
                      })()}
                      onValueChange={(next) => changeRole.mutate({ memberId: m.membershipId, role: next })}
                    />
                    <Button size="sm" variant="ghost" onClick={() => setPendingRemove(m)}>
                      {m.userId === account.userId ? "Leave" : "Remove"}
                    </Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-sm">Invite a member</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-2">
              <div className="flex flex-wrap items-end gap-2">
                <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@example.com" type="email" aria-label="Invite email" className="max-w-xs" />
                <Select
                  size="sm"
                  aria-label="Invite role"
                  value={role}
                  onValueChange={setRole}
                  options={(account.workspaceRole === "OWNER" ? ["ADMIN", "ANALYST", "VIEWER"] : ["ANALYST", "VIEWER"]).map((r) => ({ value: r, label: r }))}
                />
                <Button size="sm" disabled={!email.trim() || invite.isPending} loading={invite.isPending} onClick={() => invite.mutate({ email, role })}>
                  Send invite
                </Button>
              </div>
              {lastInvite && !lastInvite.delivered && lastInvite.acceptUrl && (
                <div className="rounded-md border border-[var(--fs-border)] bg-surface-2 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-2xs text-ink-muted">
                      Email delivery is unavailable. Share this invitation link with {lastInvite.email}:
                    </span>
                    <CopyButton value={lastInvite.acceptUrl} label="Copy invitation link" successMessage="Invitation link copied" size="sm" variant="outline" showLabel />
                  </div>
                  <code className="fs-data mt-2 block break-all text-2xs text-ink-secondary">{lastInvite.acceptUrl}</code>
                </div>
              )}
              {team.data.invitations.length > 0 && (
                <ul className="flex flex-col gap-1">
                  {team.data.invitations.map((i) => (
                    <li key={i.id} className="flex items-center justify-between gap-2 text-2xs text-ink-muted">
                      <span>{i.email} · {i.role} · expires {new Date(i.expiresAt).toLocaleDateString()}</span>
                      <div className="flex items-center gap-1">
                        <Button size="sm" variant="ghost" disabled={invite.isPending} onClick={() => invite.mutate({ email: i.email, role: i.role })}>Resend</Button>
                        <Button size="sm" variant="ghost" onClick={() => revoke.mutate(i.id)}>Revoke</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      )}
      <Dialog
        open={!!pendingRemove}
        onOpenChange={(open) => {
          if (!open && !removeMember.isPending) setPendingRemove(null);
        }}
      >
        <DialogContent
          title={pendingRemove?.userId === account.userId ? "Leave workspace?" : "Remove member?"}
          description={
            pendingRemove?.userId === account.userId
              ? "You will lose access to this workspace. Your role cannot be restored without a new invitation."
              : `Remove ${pendingRemove?.email ?? "this member"} from the workspace? They lose access immediately.`
          }
          busy={removeMember.isPending}
        >
          <DialogFooter className="-mx-5 -mb-4 mt-4">
            <Button size="sm" variant="outline" disabled={removeMember.isPending} onClick={() => setPendingRemove(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="destructive"
              loading={removeMember.isPending}
              loadingLabel={pendingRemove?.userId === account.userId ? "Leaving" : "Removing"}
              onClick={() => pendingRemove && removeMember.mutate(pendingRemove)}
            >
              {pendingRemove?.userId === account.userId ? "Leave workspace" : "Remove member"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionShell>
  );
}

function AuditExportSection({ account, canManage }: { account: AccountState; canManage: boolean }) {
  const entitlements = useEntitlements();
  if (!canManage) return null;
  const allowed = hasEntitlement(entitlements.data?.entitlements, "auditExports");
  return (
    <SectionShell title="Audit export" glyph="attestation" id="fs-audit-export">
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm text-ink">Workspace audit trail</div>
            <p className="mt-1 text-2xs leading-relaxed text-ink-muted">
              Download the workspace-scoped audit log as CSV for compliance and incident review.
            </p>
          </div>
          {allowed ? (
            <a
              href={`/api/v1/workspaces/${account.activeWorkspaceId}/audit/export?format=csv`}
              download
              className="fs-press rounded-md border border-[var(--fs-border)] px-2.5 py-1 text-2xs text-ink-secondary transition-colors duration-fast hover:border-[var(--fs-border-strong)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fs-focus-ring)]"
            >
              Export CSV
            </a>
          ) : (
            <Badge tone="warning">Team plan required</Badge>
          )}
        </CardContent>
      </Card>
    </SectionShell>
  );
}

interface MfaStatus {
  configured: boolean;
  enabled: boolean;
  enrollmentPending: boolean;
  enrolledAt: string | null;
  recoveryCodesRemaining: number;
  algorithm: string | null;
  digits: number | null;
  stepSeconds: number | null;
}

interface MfaEnrollment {
  secret: string;
  uri: string;
  qrSvg: string;
  digits: number;
  stepSeconds: number;
  algorithm: string;
}

async function copyText(value: string, label: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${label} copied`);
  } catch {
    toast.error("Clipboard unavailable — select and copy the text manually.");
  }
}

/** TOTP enrollment/management. Configured state is server-reported: when the
 * key is absent we show the honest not-configured state rather than a fake
 * authenticator flow. The secret is displayed only while enrollment is pending. */
function MfaCard() {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ["account-mfa"],
    queryFn: () => api.get<MfaStatus>("/api/v1/account/mfa"),
  });
  const [phase, setPhase] = React.useState<"idle" | "enrolling" | "codes">("idle");
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [regenCode, setRegenCode] = React.useState("");
  const [disableCode, setDisableCode] = React.useState("");
  const [recoveryCode, setRecoveryCode] = React.useState("");
  const [enrollment, setEnrollment] = React.useState<MfaEnrollment | null>(null);
  const [issuedCodes, setIssuedCodes] = React.useState<string[] | null>(null);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["account-mfa"] });
    qc.invalidateQueries({ queryKey: ["account-sessions"] });
  };
  const resetLocal = () => {
    setPhase("idle");
    setEnrollment(null);
    setIssuedCodes(null);
    setPassword("");
    setCode("");
    setRegenCode("");
    setDisableCode("");
    setRecoveryCode("");
  };

  const enroll = useMutation({
    mutationFn: () => api.post<MfaEnrollment>("/api/v1/account/mfa/enroll", { password }),
    onSuccess: (data) => {
      setEnrollment(data);
      setPassword("");
      setCode("");
      setPhase("enrolling");
    },
    onError: (e) => toast.apiError("Enrollment could not start", e),
  });
  const confirm = useMutation({
    mutationFn: () => api.post<{ enabled: boolean; recoveryCodes: string[] }>("/api/v1/account/mfa/confirm", { code }),
    onSuccess: (data) => {
      setIssuedCodes(data.recoveryCodes);
      setCode("");
      setPhase("codes");
      refresh();
      toast.success("Two-factor authentication enabled");
    },
    onError: (e) => toast.apiError("Code not accepted", e),
  });
  const regenerate = useMutation({
    mutationFn: () => api.post<{ recoveryCodes: string[] }>("/api/v1/account/mfa/recovery", { code: regenCode }),
    onSuccess: (data) => {
      setIssuedCodes(data.recoveryCodes);
      setRegenCode("");
      setPhase("codes");
      refresh();
      toast.success("New recovery codes generated");
    },
    onError: (e) => toast.apiError("Recovery codes not regenerated", e),
  });
  const disable = useMutation({
    mutationFn: () => api.post<{ disabled: boolean }>("/api/v1/account/mfa/disable",
      recoveryCode.trim() ? { recoveryCode: recoveryCode.trim() } : { code: disableCode }),
    onSuccess: () => {
      resetLocal();
      refresh();
      toast.success("Two-factor authentication disabled");
    },
    onError: (e) => toast.apiError("Two-factor authentication not disabled", e),
  });

  const codeField = (id: string, value: string, onChange: (next: string) => void) => (
    <Field id={id} label="Authentication code" hint="Six digits from your authenticator app." required>
      {(props) => (
        <Input
          {...props}
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={8}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 8))}
          autoComplete="one-time-code"
          placeholder="000000"
        />
      )}
    </Field>
  );

  return (
    <Card className="mt-3">
      <CardHeader>
        <CardTitle className="text-sm">Two-factor authentication</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {status.isLoading && <LoadingState rows={2} label="MFA status loading" />}
        {status.isError && (
          <ErrorState
            title="MFA status unavailable"
            message={status.error instanceof Error ? status.error.message : "Could not load MFA status."}
            onRetry={() => status.refetch()}
          />
        )}

        {status.data && !status.data.configured && (
          <p className="text-xs leading-relaxed text-ink-muted">
            Two-factor authentication is not available for this account.
          </p>
        )}

        {status.data?.configured && status.data.enabled && phase !== "codes" && (
          <>
            <div className="flex items-center gap-2">
              <Badge tone="success" size="sm" dot>Enabled</Badge>
              <span className="text-2xs text-ink-faint">
                {status.data.algorithm} · {status.data.digits} digits · {status.data.stepSeconds}s · since{" "}
                {status.data.enrolledAt ? new Date(status.data.enrolledAt).toLocaleDateString() : "unknown"}
              </span>
            </div>
            <p className="text-2xs text-ink-muted">
              {status.data.recoveryCodesRemaining} unused single-use recovery code
              {status.data.recoveryCodesRemaining === 1 ? "" : "s"} remaining.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <p className="fs-label">Replace recovery codes</p>
                {codeField("fs-mfa-regen-code", regenCode, setRegenCode)}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={regenCode.length < 6 || regenerate.isPending}
                  loading={regenerate.isPending}
                  onClick={() => regenerate.mutate()}
                >
                  Regenerate codes
                </Button>
              </div>
              <div className="flex flex-col gap-2">
                <p className="fs-label">Turn off two-factor</p>
                {codeField("fs-mfa-disable-code", disableCode, setDisableCode)}
                <Field id="fs-mfa-disable-recovery" label="Or use a recovery code">
                  {(props) => (
                    <Input
                      {...props}
                      value={recoveryCode}
                      onChange={(e) => setRecoveryCode(e.target.value)}
                      placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"
                    />
                  )}
                </Field>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={(disableCode.length < 6 && recoveryCode.trim().length < 8) || disable.isPending}
                  loading={disable.isPending}
                  onClick={() => disable.mutate()}
                >
                  Disable two-factor
                </Button>
              </div>
            </div>
          </>
        )}

        {status.data?.configured && status.data.enrollmentPending && phase === "idle" && (
          <p className="text-xs text-ink-muted">
            An enrollment was started but never confirmed, so it is inactive. Restart it below to generate a fresh secret.
          </p>
        )}

        {status.data?.configured && !status.data.enabled && phase === "idle" && (
          <>
            <p className="text-xs leading-relaxed text-ink-muted">
              Add a time-based code to your sign-in. You will need your current password to start, then a code from your
              authenticator to activate it. Store the recovery codes somewhere safe — they are shown once.
            </p>
            <Field id="fs-mfa-password" label="Current password" required>
              {(props) => (
                <Input {...props} type="password" value={password}
                  onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
              )}
            </Field>
            <div>
              <Button size="sm" disabled={password.length === 0 || enroll.isPending}
                loading={enroll.isPending} loadingLabel="Preparing" onClick={() => enroll.mutate()}>
                Start enrollment
              </Button>
            </div>
          </>
        )}

        {phase === "enrolling" && enrollment && (
          <div className="flex flex-col gap-3">
            <p className="text-xs text-ink">
              1. Scan this QR with your authenticator, or enter the secret manually. It has not been activated yet.
            </p>
            <img
              src={`data:image/svg+xml;utf8,${encodeURIComponent(enrollment.qrSvg)}`}
              alt="Authenticator enrollment QR code"
              className="size-[220px]"
            />
            <div className="flex items-center gap-2">
              <code className="fs-data break-all rounded border border-[var(--fs-border)] bg-surface-2 p-2 text-xs text-ink">
                {enrollment.secret}
              </code>
              <Button size="sm" variant="outline" onClick={() => copyText(enrollment.secret, "Secret")}>Copy</Button>
            </div>
            <p className="text-xs text-ink">2. Enter the code it shows to activate two-factor authentication.</p>
            {codeField("fs-mfa-confirm-code", code, setCode)}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={code.length < 6 || confirm.isPending}
                loading={confirm.isPending} loadingLabel="Verifying" onClick={() => confirm.mutate()}>
                Verify and enable
              </Button>
              <Button size="sm" variant="ghost" onClick={resetLocal}>Cancel</Button>
            </div>
          </div>
        )}

        {phase === "codes" && issuedCodes && (
          <div className="flex flex-col gap-3">
            <p className="text-xs text-ink">
              Two-factor authentication is active. Save these recovery codes now — each works once and they are shown only
              this once. They are stored as hashes and cannot be retrieved later.
            </p>
            <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {issuedCodes.map((c) => (
                <li key={c} className="fs-data rounded border border-[var(--fs-border)] bg-surface-2 p-2 text-xs text-ink">
                  {c}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => copyText(issuedCodes.join("\n"), "Recovery codes")}>
                Copy all
              </Button>
              <Button size="sm" onClick={resetLocal}>Done</Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Security — password change (verifies current password, revokes other
 * sessions) and the caller's active session list with revoke. Device metadata
 * is not captured by this deployment's Session model, so sessions are listed
 * by creation/activity time rather than a fabricated device string. */
function SecuritySection() {
  const qc = useQueryClient();
  const [currentPassword, setCurrentPassword] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");

  const sessions = useQuery({
    queryKey: ["account-sessions"],
    queryFn: () => api.get<SessionRow[]>("/api/v1/account/sessions"),
  });

  const changePassword = useMutation({
    mutationFn: () =>
      api.post<{ ok: boolean; otherSessionsRevoked: number }>("/api/v1/account/password", {
        currentPassword,
        newPassword,
      }),
    onSuccess: (data) => {
      toast.success(
        data.otherSessionsRevoked > 0
          ? `Password updated — ${data.otherSessionsRevoked} other session${data.otherSessionsRevoked === 1 ? "" : "s"} revoked.`
          : "Password updated.",
      );
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      qc.invalidateQueries({ queryKey: ["account-sessions"] });
    },
    onError: (e) => toast.apiError("Password not changed", e),
  });

  const revokeSession = useMutation({
    mutationFn: (sessionId: string) =>
      api.post<{ revoked: boolean; current: boolean }>("/api/v1/account/sessions/revoke", { sessionId }),
    onSuccess: (data) => {
      if (data.current) {
        toast.success("Current session revoked — you are signed out.");
        window.location.assign("/");
        return;
      }
      toast.success("Session revoked.");
      qc.invalidateQueries({ queryKey: ["account-sessions"] });
    },
    onError: (e) => toast.apiError("Session not revoked", e),
  });

  const mismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canSubmit = currentPassword.length > 0 && newPassword.length >= 10 && newPassword === confirmPassword;

  return (
    <SectionShell title="Security" glyph="attestation" id="fs-security">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Change password</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Field id="fs-current-password" label="Current password" required>
            {(props) => (
              <Input
                {...props}
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
              />
            )}
          </Field>
          <Field id="fs-new-password" label="New password" hint="Minimum 10 characters." required>
            {(props) => (
              <Input
                {...props}
                type="password"
                minLength={10}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
              />
            )}
          </Field>
          <Field
            id="fs-confirm-new-password"
            label="Confirm new password"
            required
            error={mismatch ? "The two passwords do not match." : undefined}
          >
            {(props) => (
              <Input
                {...props}
                type="password"
                minLength={10}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
              />
            )}
          </Field>
          <div>
            <Button
              size="sm"
              disabled={!canSubmit}
              loading={changePassword.isPending}
              loadingLabel="Updating"
              disabledReason={
                !canSubmit
                  ? currentPassword.length === 0
                    ? "Enter your current password"
                    : newPassword.length < 10
                      ? "New password must be at least 10 characters"
                      : "Passwords must match"
                  : undefined
              }
              onClick={() => changePassword.mutate()}
            >
              Update password
            </Button>
          </div>
        </CardContent>
      </Card>

      <MfaCard />

      <Card className="mt-3">
        <CardHeader>
          <CardTitle className="text-sm">Active sessions</CardTitle>
        </CardHeader>
        <CardContent>
          {sessions.isLoading && <LoadingState rows={2} label="Sessions loading" />}
          {sessions.isError && (
            <ErrorState
              title="Sessions unavailable"
              message={sessions.error instanceof Error ? sessions.error.message : "Could not load sessions."}
              onRetry={() => sessions.refetch()}
            />
          )}
          {sessions.data && (
            <>
              <ul className="flex flex-col divide-y divide-[var(--fs-border)]">
                {sessions.data.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="fs-data text-xs text-ink">Session {s.id.slice(0, 8)}…</span>
                        {s.current && (
                          <Badge tone="info" size="sm" dot>
                            this device
                          </Badge>
                        )}
                      </div>
                      <p className="fs-data mt-0.5 text-2xs text-ink-faint">
                        created {new Date(s.createdAt).toLocaleString()} · last active{" "}
                        {new Date(s.lastActiveAt).toLocaleString()} · expires {new Date(s.expiresAt).toLocaleDateString()}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={revokeSession.isPending}
                      onClick={() => revokeSession.mutate(s.id)}
                    >
                      <Icon name="trash" size={12} />
                      {s.current ? "Revoke (sign out)" : "Revoke"}
                    </Button>
                  </li>
                ))}
                {sessions.data.length === 0 && (
                  <li className="py-4 text-center text-2xs text-ink-muted">No active sessions — sign in again.</li>
                )}
              </ul>
              <p className="mt-2 text-2xs leading-relaxed text-ink-faint">
                Sessions are identified by their creation and last-activity times. Changing your password revokes
                every other session automatically.
              </p>
            </>
          )}
        </CardContent>
      </Card>

      <WalletLinkCard />
    </SectionShell>
  );
}

export function SettingsView({
  account,
  onAccountRefresh,
}: {
  account: AccountState;
  onAccountRefresh: (a: AccountState) => void;
}) {
  const navigate = useApp((s) => s.navigate);
  const qc = useQueryClient();
  // Platform configuration surfaces (capability registry, provider health) are
  // administrator-only. Billing is visible to every authenticated user; purchase
  // controls render only for workspace ADMIN+ (enforced server-side too).
  const isPlatformAdmin = account.platformRole === "PLATFORM_ADMIN" || account.platformRole === "MODERATOR";
  const canPurchase = account.workspaceRole === "OWNER" || account.workspaceRole === "ADMIN";
  // /settings?checkout=<planCode> deep link from the pricing page.
  const searchParams = useSearchParams();
  const routeParams = useApp((s) => s.params);
  const checkoutParam = (routeParams.checkout ?? searchParams?.get("checkout"))?.toUpperCase() ?? null;

  const caps = useQuery({ queryKey: ["capabilities"], queryFn: () => api.get<Capabilities>("/api/v1/capabilities"), enabled: isPlatformAdmin });
  const providers = useQuery({ queryKey: ["providers"], queryFn: () => api.get<{ providers: ProviderRow[] }>("/api/v1/providers"), enabled: isPlatformAdmin });
  const [deleteOpen, setDeleteOpen] = useState(false);

  const [name, setName] = useState(account.name ?? "");
  const [userType, setUserType] = useState<string>(account.userType ?? "VENTURE_INVESTOR");
  const profileDirty =
    name !== (account.name ?? "") || userType !== (account.userType ?? "VENTURE_INVESTOR");

  const saveProfile = useMutation({
    mutationFn: () => api.patch<AccountState>("/api/v1/account", { name: name || undefined, userType }),
    onSuccess: (data) => {
      onAccountRefresh(data);
      toast.success("Profile updated");
    },
    onError: (e) => toast.apiError("Profile not updated", e),
  });

  const resendVerification = useMutation({
    mutationFn: () => api.post("/api/v1/auth/request-verification", { email: account.email }),
    onSuccess: () => toast.success("If this address still needs verifying, a fresh link is on its way."),
    onError: (e) => toast.apiError("Verification email not sent", e),
  });

  const exportAccount = useMutation({
    mutationFn: () => api.get<Record<string, unknown>>("/api/v1/account/export"),
    onSuccess: (data) => {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `foundrysignal-account-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success("Account data downloaded");
    },
    onError: (e) => toast.apiError("Export failed", e),
  });

  const deleteAccount = useMutation({
    mutationFn: () => api.del("/api/v1/account"),
    onSuccess: () => {
      toast.success("Account deleted. Sessions revoked.");
      qc.clear();
      navigate("home");
    },
    onError: (e) => toast.apiError("Account not deleted", e),
  });

  const capEntries: Array<[string, CapEntry]> = caps.data
    ? [
        ["githubCollection", caps.data.githubCollection],
        ["solanaOnchain", caps.data.solanaOnchain],
        ["marketData", caps.data.marketData],
        ["tradingExecution", caps.data.tradingExecution],
        ["billing", caps.data.billing],
        ["email", caps.data.email],
        ["aiResearch", caps.data.aiResearch],
        ["heliusIndexed", caps.data.heliusIndexed],
        ["oauth", caps.data.oauth],
        ["mfa", caps.data.mfa],
      ]
    : [];

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <header>
        <h1 className="fs-brand text-xl font-bold text-ink">Settings</h1>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          Account, workspace, appearance and security settings.
        </p>
      </header>

      <SectionShell title="Account" id="fs-account">
        <Card>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            {[
              { label: "Email", value: account.email, mono: false },
              { label: "Account type", value: USER_TYPE_LABELS[account.userType as keyof typeof USER_TYPE_LABELS] ?? account.userType, mono: false },
              { label: "Platform role", value: account.platformRole, mono: true },
              { label: "Workspace role", value: account.workspaceRole, mono: true },
            ].map((row) => (
              <div key={row.label}>
                <div className="fs-data text-2xs text-ink-faint">{row.label}</div>
                <div className={cn("text-sm text-ink", row.mono && "fs-data")}>{row.value}</div>
              </div>
            ))}
            <div>
              <div className="fs-data text-2xs text-ink-faint">Email verification</div>
              <div className="mt-0.5">
                {account.emailVerified ? (
                  <Badge tone="success" dot>
                    verified
                  </Badge>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="warning" dot>
                      unverified
                    </Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      loading={resendVerification.isPending}
                      onClick={() => resendVerification.mutate()}
                    >
                      Resend link
                    </Button>
                  </div>
                )}
              </div>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--fs-border)] pt-3 sm:col-span-2">
              <div>
                <div className="fs-data text-2xs text-ink-faint">Your data</div>
                <p className="text-2xs text-ink-muted">
                  Download a JSON copy of your account data. Credentials are never included.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                loading={exportAccount.isPending}
                onClick={() => exportAccount.mutate()}
              >
                Download my data
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="mt-3">
          <CardHeader>
            <CardTitle className="text-sm">Profile</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Field id="fs-settings-name" label="Display name">
              {(props) => (
                <Input {...props} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
              )}
            </Field>
            <Field
              id="fs-settings-user-type"
              label="Account type"
              hint="Registration persona — tailors onboarding; it does not change your platform or workspace role."
            >
              {(props) => (
                <Select {...props} options={PERSONA_OPTIONS} value={userType} onValueChange={setUserType} />
              )}
            </Field>
            <div>
              <Button
                size="sm"
                disabled={!profileDirty}
                loading={saveProfile.isPending}
                loadingLabel="Saving"
                onClick={() => saveProfile.mutate()}
              >
                Save profile
              </Button>
            </div>
          </CardContent>
        </Card>
      </SectionShell>

      <WorkspaceSection account={account} onAccountRefresh={onAccountRefresh} />

      <SecuritySection />
 
      <BillingSection canPurchase={canPurchase} requestedPlan={checkoutParam} />
      <TeamSection account={account} canManage={canPurchase} />
      <AuditExportSection account={account} canManage={canPurchase} />

      <SectionShell title="Practice transactions" glyph="onchain" id="fs-practice">
        <PracticeTransactionsCard />
      </SectionShell>

      <SectionShell title="Onchain attestations" glyph="attestation" id="fs-attestations">
        <AttestationsCard />
      </SectionShell>

      <SectionShell title="Appearance & motion" id="fs-appearance">
        <Card>
          <CardContent className="grid gap-5 sm:grid-cols-2">
            <ThemeMenuItems />
            <MotionToggle />
          </CardContent>
        </Card>
      </SectionShell>

      {isPlatformAdmin ? (
        <SectionShell title="Capability registry" glyph="attestation" id="fs-capabilities">
        <p className="-mt-1 text-xs text-ink-muted">Configuration-gated features, stated with their exact environment requirements.</p>
        {caps.isLoading && <LoadingState rows={4} label="Capabilities loading" />}
        {caps.isError && <ErrorState title="Capabilities unavailable" message={(caps.error as Error).message} onRetry={() => caps.refetch()} />}
        {caps.data && (
          <Card>
            <CardContent>
              <ul className="flex flex-col">
                {capEntries.map(([key, entry]) => (
                  <CapRow key={key} capKey={key} entry={entry} />
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
      </SectionShell>
      ) : null}

      {isPlatformAdmin ? (
        <SectionShell title="Provider health" glyph="development" id="fs-providers">
        {providers.isLoading && <LoadingState rows={3} label="Providers loading" />}
        {providers.isError && (
          <ErrorState title="Provider health unavailable" message={(providers.error as Error).message} onRetry={() => providers.refetch()} />
        )}
        {providers.data && (
          <ul className="flex flex-col gap-2.5">
            {providers.data.providers.map((p) => (
              <li key={p.name} className="flex items-start justify-between gap-3 rounded-md border border-[var(--fs-border)] bg-surface-2 p-3">
                <div className="min-w-0">
                  <div className="fs-data text-xs font-semibold text-ink">{p.name}</div>
                  <p className="mt-1 text-2xs leading-relaxed text-ink-muted">{p.note}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <Badge tone={PROVIDER_TONE[p.health] ?? "neutral"} dot>
                    {p.health}
                  </Badge>
                  {p.rateLimit.remaining !== null && (
                    <span className="fs-data text-2xs text-ink-faint">
                      {p.rateLimit.remaining}/{p.rateLimit.limit ?? "?"} req remaining
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionShell>
      ) : null}

      <DeveloperSettings canManage={canPurchase} />

      <SectionShell title="Legal & support" glyph="attestation" id="fs-legal">
        <Card>
          <CardContent className="flex flex-col gap-2">
            <p className="text-xs leading-relaxed text-ink-muted">Product terms, privacy, security, and contact information.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => navigate("legal-terms")}>Terms</Button>
              <Button size="sm" variant="outline" onClick={() => navigate("privacy")}>Privacy</Button>
              <Button size="sm" variant="outline" onClick={() => navigate("security")}>Security</Button>
              <Button size="sm" variant="outline" onClick={() => navigate("contact")}>Contact</Button>
            </div>
          </CardContent>
        </Card>
      </SectionShell>

      <SectionShell title="Danger zone" glyph="risk" id="fs-danger">
        <Card className="border-[var(--fs-danger-border)]">
          <CardHeader>
            <CardTitle className="text-sm text-[var(--fs-danger-fg)]">Delete account</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-xs leading-relaxed text-ink-muted">
              Deleting your account soft-deletes it, revokes all sessions immediately and requests workspace data cleanup per the
              documented retention policy.
            </p>
            <div>
              <Button variant="destructive" size="sm" onClick={() => setDeleteOpen(true)}>
                <Icon name="trash" size={13} />
                Delete account
              </Button>
            </div>
          </CardContent>
        </Card>
      </SectionShell>

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent
          title="Delete account?"
          description="This action cannot be undone from the interface. Your sessions are revoked immediately. Workspace-owned research objects follow the retention policy documented in DATA_METHODOLOGY."
          busy={deleteAccount.isPending}
        >
          <DialogFooter className="-mx-5 -mb-4 mt-4">
            <Button variant="outline" size="sm" onClick={() => setDeleteOpen(false)} disabled={deleteAccount.isPending}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => deleteAccount.mutate()}
              loading={deleteAccount.isPending}
              loadingLabel="Deleting account"
            >
              Delete permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
