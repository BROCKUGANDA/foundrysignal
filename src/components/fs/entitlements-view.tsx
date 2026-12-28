"use client";

// Entitlements module — current effective plan, trial status, live usage and
// the full plan-by-entitlement matrix. Values are rendered from the same plan
// entitlements used by /pricing and server-side enforcement.

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge, Button, Card, CardContent, ErrorState, LoadingState, SectionShell, cn } from "@/components/fs";
import { api } from "@/lib/client/api";
import { useApp } from "@/lib/client/store";
import { USAGE_LABELS, useEntitlements, usageText, type UsageMetric } from "@/lib/client/entitlements";
import { ENTITLEMENT_CATALOG, formatEntitlementValue } from "@/lib/domain/billing/entitlement-catalog";
import type { PlanView } from "@/lib/domain/billing/plans";

interface PricingResponse {
  plans: PlanView[];
  purchasingAvailable: boolean;
  checkoutProvider: string;
  note: string;
}

function planPrice(plan: PlanView): string {
  if (plan.enterprise || plan.monthlyPriceMicros < 0) return "Custom";
  if (plan.monthlyPriceMicros === 0) return "$0";
  return `$${Math.round(plan.monthlyPriceMicros / 1_000_000)}/mo`;
}

export function EntitlementsView() {
  const navigate = useApp((s) => s.navigate);
  const current = useEntitlements();
  const pricing = useQuery({
    queryKey: ["pricing"],
    queryFn: () => api.get<PricingResponse>("/api/v1/pricing"),
    staleTime: 60_000,
  });

  const plans = React.useMemo(
    () => [...(pricing.data?.plans ?? [])].sort((a, b) => a.sort - b.sort),
    [pricing.data?.plans],
  );
  const plan = current.data?.plan;
  const isTrial = plan?.subscription?.status === "TRIALING" && plan.subscription.provider !== "paystack";
  const usage = current.data?.usage ?? {};
  const usageMetrics: UsageMetric[] = Object.values(usage).filter((metric): metric is UsageMetric => !!metric);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <header>
        <h1 className="fs-brand text-xl font-bold text-ink">Entitlements</h1>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          Your effective plan, live usage and the capabilities enforced by the API.
        </p>
      </header>

      {current.isLoading && <LoadingState rows={2} label="Loading entitlements" />}
      {current.isError && (
        <ErrorState
          title="Entitlements unavailable"
          message={current.error instanceof Error ? current.error.message : "Entitlements could not be loaded."}
          onRetry={() => current.refetch()}
        />
      )}

      {plan && (
        <SectionShell title="Current plan" glyph="attestation" id="fs-entitlements-current">
          <Card>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-ink">{plan.name}</span>
                    {plan.subscription?.status === "TRIALING" && <Badge tone="warning" dot>trial</Badge>}
                    {plan.subscription?.status === "ACTIVE" && <Badge tone="success" dot>active</Badge>}
                  </div>
                  <div className="fs-data mt-1 text-2xs text-ink-faint">
                    {plan.monthlyPriceMicros > 0
                      ? `$${Math.round(plan.monthlyPriceMicros / 1_000_000)}/mo`
                      : plan.enterprise
                        ? "Custom pricing"
                        : "Free"}
                  </div>
                  {plan.subscription?.status === "TRIALING" && plan.subscription.currentPeriodEnd ? (
                    <p className="mt-2 text-xs text-ink-muted">
                      Researcher trial ends {new Date(plan.subscription.currentPeriodEnd).toLocaleString()}.
                    </p>
                  ) : plan.subscription?.currentPeriodEnd ? (
                    <p className="mt-2 text-xs text-ink-muted">
                      Current period ends {new Date(plan.subscription.currentPeriodEnd).toLocaleString()}
                      {plan.subscription.cancelAtPeriodEnd ? " · cancels at period end" : ""}.
                    </p>
                  ) : null}
                </div>
                <Button size="sm" variant="outline" onClick={() => navigate("settings")}>
                  Manage plan
                </Button>
              </div>

              {usageMetrics.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {usageMetrics.map((metric) => (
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
              )}
            </CardContent>
          </Card>
        </SectionShell>
      )}

      <SectionShell title="Plan matrix" glyph="market" id="fs-entitlements-matrix">
        {pricing.isLoading && <LoadingState rows={4} label="Loading plan matrix" />}
        {pricing.isError && (
          <ErrorState
            title="Plan catalog unavailable"
            message={pricing.error instanceof Error ? pricing.error.message : "The plan catalog could not be loaded."}
            onRetry={() => pricing.refetch()}
          />
        )}
        {plans.length > 0 && (
          <Card>
            <CardContent className="flex flex-col gap-3">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                  <caption className="fs-sr-only">
                    Plan entitlements. Values come from the same plan entitlements used by pricing and server enforcement.
                  </caption>
                  <thead>
                    <tr className="border-b border-[var(--fs-border)]">
                      <th scope="col" className="py-2 pr-3 fs-label align-bottom">Capability</th>
                      {plans.map((item) => {
                        const isCurrent = plan?.code === item.code;
                        return (
                          <th
                            key={item.code}
                            scope="col"
                            className={cn(
                              "px-2 py-2 align-bottom",
                              isCurrent && "bg-surface-2",
                            )}
                          >
                            <div className="text-xs font-semibold text-ink">{item.name}</div>
                            <div className="fs-data mt-0.5 text-2xs font-normal text-ink-faint">{planPrice(item)}</div>
                            <div className="mt-1.5">
                              {isCurrent && !isTrial ? (
                                <Badge tone="info" size="sm">current</Badge>
                              ) : item.enterprise ? (
                                <Button size="sm" variant="outline" asChild>
                                  <a href="/contact">Contact</a>
                                </Button>
                              ) : item.monthlyPriceMicros > 0 ? (
                                <Button size="sm" variant="outline" onClick={() => navigate("settings", { checkout: item.code })}>
                                  {isCurrent && isTrial ? "Subscribe" : "Choose"}
                                </Button>
                              ) : (
                                <Button size="sm" variant="ghost" onClick={() => navigate("settings")}>
                                  View
                                </Button>
                              )}
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {ENTITLEMENT_CATALOG.map((row) => (
                      <tr key={row.key} className="border-b border-[var(--fs-border)] last:border-b-0">
                        <th scope="row" className="py-2 pr-3 font-normal">
                          <div className="text-xs font-medium text-ink">{row.label}</div>
                          <div className="mt-0.5 text-2xs leading-snug text-ink-faint">{row.description}</div>
                        </th>
                        {plans.map((item) => (
                          <td
                            key={item.code}
                            className={cn(
                              "px-2 py-2 fs-data text-2xs text-ink-secondary",
                              plan?.code === item.code && "bg-surface-2 text-ink",
                            )}
                          >
                            {formatEntitlementValue(row.key, item.entitlements[row.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-2xs leading-relaxed text-ink-faint">
                Values come from the same plan entitlements used by pricing and server enforcement.
              </p>
            </CardContent>
          </Card>
        )}
      </SectionShell>
    </div>
  );
}
