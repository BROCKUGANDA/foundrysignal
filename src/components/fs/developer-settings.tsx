"use client";

// Developer settings: API keys (create once, revoke later) and outbound
// webhook endpoints (register, test, disable). The plaintext key and the
// signing secret are shown exactly once after creation and never re-fetched.

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Card, CardContent, Dialog, DialogContent, DialogFooter, ErrorState, Input, LoadingState, SectionShell, toast } from "@/components/fs";
import { api } from "@/lib/client/api";
import { useEntitlements, hasPaidIntegrationAccess } from "@/lib/client/entitlements";
import { useApp } from "@/lib/client/store";

interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  usedLast30d: number;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface ApiUsageReport {
  windowDays: number;
  since: string;
  totalCalls: number;
  limit: number;
  remaining: number | null;
  keys: Array<{
    keyId: string;
    name: string;
    prefix: string;
    totalCalls: number;
    byStatusClass: Record<string, number>;
    topEndpoints: Array<{ endpoint: string; calls: number }>;
  }>;
}

interface WebhookRow {
  id: string;
  url: string;
  description: string | null;
  eventKinds: string[];
  active: boolean;
  disabledAt?: string | null;
  failureCount: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  createdAt: string;
  recentDeliveries: Array<{ id: string; eventKind: string; status: string; attempts: number; responseStatus: number | null; lastError?: string | null; nextAttemptAt?: string; createdAt: string }>;
}

const SCOPES = ["read:ventures", "read:markets", "read:networks", "read:research"] as const;
const EVENT_KINDS = ["venture.created", "venture.updated", "token.associated", "repository.release", "report.published", "alert.triggered"] as const;

const shortDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "never");

export function DeveloperSettings({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const navigate = useApp((s) => s.navigate);
  const entitlements = useEntitlements();
  const integrationAccess = entitlements.data ? hasPaidIntegrationAccess(entitlements.data.entitlements) : false;
  const locked = entitlements.data ? !integrationAccess : false;
  const [usageDays, setUsageDays] = useState("30");
  const keys = useQuery({ queryKey: ["api-keys"], queryFn: () => api.get<ApiKeyRow[]>("/api/v1/dev/keys"), enabled: integrationAccess });
  const usage = useQuery({ queryKey: ["api-usage", usageDays], queryFn: () => api.get<ApiUsageReport>(`/api/v1/dev/usage?days=${usageDays}`), enabled: integrationAccess });
  const hooks = useQuery({ queryKey: ["webhook-endpoints"], queryFn: () => api.get<WebhookRow[]>("/api/v1/webhooks"), enabled: integrationAccess });

  const [keyName, setKeyName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["read:ventures"]);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [hookUrl, setHookUrl] = useState("");
  const [hookKinds, setHookKinds] = useState<string[]>([]);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  const createKey = useMutation({
    mutationFn: () => api.post<{ plaintext: string }>("/api/v1/dev/keys", { name: keyName, scopes }),
    onSuccess: (data) => {
      setRevealedKey(data.plaintext);
      setKeyName("");
      void qc.invalidateQueries({ queryKey: ["api-keys"] });
      void qc.invalidateQueries({ queryKey: ["api-usage"] });
    },
    onError: (e) => toast.apiError("API key not created", e),
  });

  const revokeKey = useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/dev/keys/${id}`),
    onSuccess: () => {
      toast.success("API key revoked");
      void qc.invalidateQueries({ queryKey: ["api-keys"] });
      void qc.invalidateQueries({ queryKey: ["api-usage"] });
    },
    onError: (e) => toast.apiError("API key not revoked", e),
  });

  const createHook = useMutation({
    mutationFn: () => api.post<{ secret: string }>("/api/v1/webhooks", { url: hookUrl, eventKinds: hookKinds }),
    onSuccess: (data) => {
      setRevealedSecret(data.secret);
      setHookUrl("");
      setHookKinds([]);
      void qc.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
    onError: (e) => toast.apiError("Webhook not registered", e),
  });

  const deleteHook = useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/webhooks/${id}?purge=true`),
    onSuccess: () => {
      toast.success("Webhook removed");
      void qc.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
    onError: (e) => toast.apiError("Webhook not removed", e),
  });

  const testHook = useMutation({
    mutationFn: (id: string) => api.post<{ queued: boolean; deliveryId: string }>(`/api/v1/webhooks/${id}/test`, {}),
    onSuccess: () => {
      toast.success("Test delivery queued");
      void qc.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
    onError: (e) => toast.apiError("Test delivery not queued", e),
  });

  const toggleHook = useMutation({
    mutationFn: (input: { id: string; active: boolean }) => api.patch(`/api/v1/webhooks/${input.id}`, { active: input.active }),
    onSuccess: (_data, input) => {
      toast.success(input.active ? "Webhook endpoint enabled" : "Webhook endpoint disabled");
      void qc.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
    onError: (e) => toast.apiError("Webhook endpoint not updated", e),
  });

  const toggle = (list: string[], value: string, set: (next: string[]) => void) =>
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  return (
    <>
      <SectionShell title="API keys" glyph="development" id="fs-api-keys">
        <p className="-mt-1 text-xs text-ink-muted">
          Programmatic access to ventures, markets, networks and validated reports. Send the key in the{" "}
          <code className="fs-data">x-api-key</code> header. Quota is set by your workspace plan and shared across keys.
        </p>
        {locked && (
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-ink-muted">API access is not included in your current plan. Upgrade to create keys and use the research API.</p>
              <Button size="sm" variant="outline" onClick={() => navigate("settings", { checkout: "RESEARCHER" })}>View plans</Button>
            </CardContent>
          </Card>
        )}
        {usage.data && (
          <div className="flex flex-col gap-3 rounded-md border border-[var(--fs-border)] bg-surface-2 px-3 py-2 text-2xs text-ink-muted">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                Workspace API usage: <span className="fs-data text-ink">{usage.data.totalCalls}</span> /{" "}
                <span className="fs-data text-ink">{usage.data.limit === -1 ? "Unlimited" : usage.data.limit}</span> calls in the last {usage.data.windowDays} days
              </span>
              <select
                aria-label="Usage window"
                className="rounded border border-[var(--fs-border-strong)] bg-surface px-2 py-1 text-2xs text-ink"
                value={usageDays}
                onChange={(e) => setUsageDays(e.target.value)}
              >
                <option value="7">7 days</option>
                <option value="30">30 days</option>
                <option value="90">90 days</option>
              </select>
            </div>
            {usage.data.keys.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-2xs">
                  <thead className="fs-data text-ink-faint">
                    <tr>
                      <th className="pr-3 py-1 font-medium">Key</th>
                      <th className="pr-3 py-1 font-medium">Calls</th>
                      <th className="pr-3 py-1 font-medium">Status classes</th>
                      <th className="py-1 font-medium">Top endpoints</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.data.keys.map((k) => (
                      <tr key={k.keyId} className="border-t border-[var(--fs-border)]">
                        <td className="pr-3 py-1.5 text-ink">{k.name} <span className="fs-data text-ink-faint">{k.prefix}…</span></td>
                        <td className="pr-3 py-1.5 fs-data text-ink">{k.totalCalls}</td>
                        <td className="pr-3 py-1.5 fs-data text-ink-faint">
                          {Object.entries(k.byStatusClass).length > 0
                            ? Object.entries(k.byStatusClass).map(([cls, n]) => `${cls}:${n}`).join(" ")
                            : "—"}
                        </td>
                        <td className="py-1.5 fs-data text-ink-faint">
                          {k.topEndpoints.length > 0
                            ? k.topEndpoints.slice(0, 3).map((e) => `${e.endpoint} (${e.calls})`).join(" · ")
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
        {integrationAccess && keys.isLoading && <LoadingState rows={2} label="API keys loading" />}
        {integrationAccess && keys.isError && <ErrorState title="API keys unavailable" message={(keys.error as Error).message} onRetry={() => keys.refetch()} />}
        {integrationAccess && keys.data && (
          <Card>
            <CardContent className="flex flex-col gap-3">
              {keys.data.length === 0 && <p className="text-xs text-ink-muted">No API keys yet.</p>}
              {keys.data.map((k) => (
                <div key={k.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--fs-border)] pb-2 last:border-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm text-ink">
                      {k.name}
                      {k.revokedAt ? <Badge tone="danger" dot>revoked</Badge> : <Badge tone="success" dot>active</Badge>}
                    </div>
                    <div className="fs-data text-2xs text-ink-faint">
                      {k.prefix}… · {k.scopes.join(" ")} · {k.usedLast30d} calls (30d) · last used {shortDate(k.lastUsedAt)}
                    </div>
                  </div>
                  {!k.revokedAt && canManage && (
                    <Button size="sm" variant="outline" loading={revokeKey.isPending} onClick={() => revokeKey.mutate(k.id)}>
                      Revoke
                    </Button>
                  )}
                </div>
              ))}
              {canManage && (
                <div className="flex flex-col gap-2 border-t border-[var(--fs-border)] pt-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <Input value={keyName} onChange={(e) => setKeyName(e.target.value)} placeholder="Key name (e.g. analytics-job)" maxLength={80} aria-label="API key name" className="max-w-xs" />
                    <Button size="sm" disabled={!keyName || scopes.length === 0} loading={createKey.isPending} onClick={() => createKey.mutate()}>
                      Create key
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {SCOPES.map((s) => (
                      <label key={s} className="flex items-center gap-1.5 text-2xs text-ink-muted">
                        <input type="checkbox" checked={scopes.includes(s)} onChange={() => toggle(scopes, s, setScopes)} />
                        <span className="fs-data">{s}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </SectionShell>

      <SectionShell title="Webhooks" glyph="evidence" id="fs-webhooks">
        <p className="-mt-1 text-xs text-ink-muted">
          Signed event deliveries to your endpoint. Verify{" "}
          <code className="fs-data">x-foundrysignal-signature</code> as HMAC-SHA256 over{" "}
          <code className="fs-data">&lt;timestamp&gt;.&lt;body&gt;</code> and reject timestamps older than 5 minutes.
        </p>
        {locked && (
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-ink-muted">Outbound webhooks require a plan with API/integration access.</p>
              <Button size="sm" variant="outline" onClick={() => navigate("settings", { checkout: "RESEARCHER" })}>View plans</Button>
            </CardContent>
          </Card>
        )}
        {integrationAccess && hooks.isLoading && <LoadingState rows={2} label="Webhooks loading" />}
        {integrationAccess && hooks.isError && <ErrorState title="Webhooks unavailable" message={(hooks.error as Error).message} onRetry={() => hooks.refetch()} />}
        {integrationAccess && hooks.data && (
          <Card>
            <CardContent className="flex flex-col gap-3">
              {hooks.data.length === 0 && <p className="text-xs text-ink-muted">No webhook endpoints yet.</p>}
              {hooks.data.map((h) => (
                <div key={h.id} className="flex flex-col gap-1 border-b border-[var(--fs-border)] pb-2 last:border-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm text-ink">
                        <span className="truncate">{h.url}</span>
                        {h.active ? <Badge tone="success" dot>active</Badge> : <Badge tone="neutral" dot>disabled</Badge>}
                        {h.failureCount > 0 && <Badge tone="warning">{h.failureCount} failures</Badge>}
                      </div>
                      <div className="fs-data text-2xs text-ink-faint">
                        {h.eventKinds.length ? h.eventKinds.join(", ") : "all events"} · last success {shortDate(h.lastSuccessAt)}
                      </div>
                    </div>
                    {canManage && (
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" loading={testHook.isPending && testHook.variables === h.id} onClick={() => testHook.mutate(h.id)}>
                          Test
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          loading={toggleHook.isPending && toggleHook.variables?.id === h.id}
                          onClick={() => toggleHook.mutate({ id: h.id, active: !h.active })}
                        >
                          {h.active ? "Disable" : "Enable"}
                        </Button>
                        <Button size="sm" variant="outline" loading={deleteHook.isPending} onClick={() => deleteHook.mutate(h.id)}>
                          Remove
                        </Button>
                      </div>
                    )}
                  </div>
                  {h.recentDeliveries.length > 0 && (
                    <ul className="fs-data text-2xs text-ink-faint">
                      {h.recentDeliveries.map((d) => (
                        <li key={d.id}>
                          {d.eventKind} · {d.status} · attempt {d.attempts} · {d.responseStatus ?? "no response"} · {shortDate(d.createdAt)}
                          {d.lastError ? ` · ${d.lastError}` : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
              {canManage && (
                <div className="flex flex-col gap-2 border-t border-[var(--fs-border)] pt-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <Input value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} placeholder="https://your-app.example/webhooks/foundrysignal" aria-label="Webhook URL" className="max-w-md" />
                    <Button size="sm" disabled={!hookUrl} loading={createHook.isPending} onClick={() => createHook.mutate()}>
                      Add endpoint
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {EVENT_KINDS.map((k) => (
                      <label key={k} className="flex items-center gap-1.5 text-2xs text-ink-muted">
                        <input type="checkbox" checked={hookKinds.includes(k)} onChange={() => toggle(hookKinds, k, setHookKinds)} />
                        <span className="fs-data">{k}</span>
                      </label>
                    ))}
                    <span className="text-2xs text-ink-faint">none selected = all events</span>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </SectionShell>

      <Dialog open={!!revealedKey} onOpenChange={(open) => !open && setRevealedKey(null)}>
        <DialogContent title="API key created" description="Copy it now — it is never shown again.">
          <code className="fs-data block break-all rounded-md border border-[var(--fs-border)] bg-surface-2 p-3 text-xs text-ink">{revealedKey}</code>
          <DialogFooter className="-mx-5 -mb-4 mt-4">
            <Button size="sm" onClick={() => setRevealedKey(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!revealedSecret} onOpenChange={(open) => !open && setRevealedSecret(null)}>
        <DialogContent title="Webhook signing secret" description="Store it in your receiver's configuration. It is never shown again.">
          <code className="fs-data block break-all rounded-md border border-[var(--fs-border)] bg-surface-2 p-3 text-xs text-ink">{revealedSecret}</code>
          <DialogFooter className="-mx-5 -mb-4 mt-4">
            <Button size="sm" onClick={() => setRevealedSecret(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
