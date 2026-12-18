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
}

interface BillingStatus {
  workspace: {
    provider: string;
    configured: boolean;
    checkoutReady: boolean;
    mint: string;
    destination?: string | null;
    missingEnv?: string[];
    note: string;
    subscription: {
      status: string;
      provider: string;
      cancelAtPeriodEnd: boolean;
      currentPeriodEnd: string | null;
      plan: { code: string; name: string } | null;
    } | null;
  };
  plans: CheckoutPlan[];
}

interface PaymentIntent {
  memo: string;
  destination: string;
  mint: string;
  amountBaseUnits: number;
  amountDisplay: string;
  planCode: string;
  expiresAt: string;
  status: string;
}

interface VerificationResult {
  status: string;
  memo: string;
  planCode: string | null;
  signature: string | null;
  confirmedAt: string | null;
  expiresAt: string;
  note: string;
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

/**
 * Billing — USDC checkout on Solana. Real chain settlement: a payment intent
 * carries the destination wallet, exact amount and memo; entitlement is granted
 * only after a matching transfer is read from the chain. Without a payout
 * wallet configured, the exact missing env var is shown instead of a fake buy
 * button. Anyone authenticated can read the workspace's billing state; purchase
 * controls render only for workspace ADMIN+ — the server enforces the same.
 */
function BillingSection({ canPurchase, requestedPlan }: { canPurchase: boolean; requestedPlan: string | null }) {
  const billing = useQuery({ queryKey: ["billing", "status"], queryFn: () => api.get<BillingStatus>("/api/v1/billing/status") });
  const [intent, setIntent] = useState<PaymentIntent | null>(null);
  const [verification, setVerification] = useState<VerificationResult | null>(null);

  const startCheckout = useMutation({
    mutationFn: (planCode: string) => api.post<PaymentIntent & { provider: string }>("/api/v1/billing/checkout", { planCode }),
    onSuccess: (data) => {
      setIntent(data);
      setVerification(null);
    },
    onError: (e) => toast.apiError("Checkout not started", e),
  });

  const verify = useMutation({
    mutationFn: (memo: string) => api.post<VerificationResult>("/api/v1/billing/verify", { memo }),
    onSuccess: (data) => setVerification(data),
    onError: (e) => toast.apiError("Verification failed", e),
  });

  // Poll the chain while an intent is still pending. Stops on confirm/expire.
  React.useEffect(() => {
    if (!intent || intent.status !== "PENDING") return;
    if (verification?.status === "CONFIRMED" || verification?.status === "EXPIRED") return;
    const id = window.setInterval(() => verify.mutate(intent.memo), 6000);
    return () => window.clearInterval(id);
  }, [intent, verification?.status, verify]);
  // Deep link from /pricing (?checkout=<planCode>): workspace ADMINs go straight
  // into the same checkout flow the button uses. Runs once per requested plan.
  const autoStarted = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!requestedPlan || !canPurchase || !billing.data || intent) return;
    if (autoStarted.current === requestedPlan) return;
    const plan = billing.data.plans.find((p) => p.code === requestedPlan);
    if (!plan || !billing.data.workspace.configured) return;
    autoStarted.current = requestedPlan;
    startCheckout.mutate(plan.code);
  }, [requestedPlan, canPurchase, billing.data, intent, startCheckout]);


  const copy = (label: string, value: string) => {
    void navigator.clipboard?.writeText(value).then(
      () => toast.success(`${label} copied`),
      () => toast.error("Copy failed — select and copy manually."),
    );
  };

  const priceDisplay = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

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
              {billing.data.workspace.provider.toUpperCase()} {billing.data.workspace.configured ? "configured" : "not configured"}
            </Badge>
            {billing.data.workspace.subscription && (
              <Badge tone="info" dot>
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
            </div>
          )}

          {requestedPlan && !canPurchase && (
            <p className="rounded-md border border-[var(--fs-border)] bg-surface-2 px-3 py-2 text-2xs leading-relaxed text-ink-muted">
              Checkout was requested for <span className="fs-data">{requestedPlan}</span>. Only workspace admins and owners can complete a purchase.
            </p>
          )}

          {billing.data.workspace.configured && !intent && (
            <div className="flex flex-col gap-2">
              {billing.data.plans.map((plan) => (
                <div
                  key={plan.code}
                  className={cn(
                    "flex items-center justify-between gap-3 rounded-md border bg-surface-2 px-3 py-2.5",
                    requestedPlan === plan.code ? "border-[var(--fs-accent)] ring-1 ring-[var(--fs-accent)]" : "border-[var(--fs-border)]",
                  )}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-ink">{plan.name}</div>
                    <div className="fs-data text-2xs text-ink-faint">
                      {priceDisplay(plan.monthlyPriceMicros)} {plan.currency} / month
                    </div>
                  </div>
                  {canPurchase ? (
                    <Button
                      size="sm"
                      onClick={() => startCheckout.mutate(plan.code)}
                      loading={startCheckout.isPending && startCheckout.variables === plan.code}
                      loadingLabel="Preparing"
                    >
                      Pay with USDC
                    </Button>
                  ) : (
                    <span className="fs-data text-2xs text-ink-faint">admin only</span>
                  )}
                </div>
              ))}
              {!canPurchase && (
                <p className="text-2xs leading-relaxed text-ink-faint">
                  Purchases are restricted to workspace admins and owners.
                </p>
              )}
            </div>
          )}

          {billing.data.workspace.configured && intent && (
            <div className="rounded-lg border border-[var(--fs-border-strong)] bg-surface-2 p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="fs-label">Send exactly</div>
                  <div className="fs-data mt-0.5 text-lg font-semibold text-ink">
                    {intent.amountDisplay} USDC
                  </div>
                  <div className="fs-data mt-0.5 text-2xs text-ink-faint">Solana · {intent.planCode.toLowerCase()}</div>
                </div>
                <Button variant="ghost" size="sm" onClick={() => { setIntent(null); setVerification(null); }}>
                  Start over
                </Button>
              </div>

              <dl className="mt-4 flex flex-col gap-3">
                <div>
                  <dt className="fs-data text-2xs text-ink-faint">Destination wallet</dt>
                  <dd className="mt-1 flex items-center gap-2">
                    <code className="fs-data min-w-0 flex-1 truncate rounded border border-[var(--fs-border)] bg-bg px-2 py-1.5 text-2xs text-ink">
                      {intent.destination}
                    </code>
                    <Button variant="outline" size="sm" onClick={() => copy("Destination", intent.destination)}>
                      Copy
                    </Button>
                  </dd>
                </div>
                <div>
                  <dt className="fs-data text-2xs text-ink-faint">Memo (required — binds this payment)</dt>
                  <dd className="mt-1 flex items-center gap-2">
                    <code className="fs-data min-w-0 flex-1 truncate rounded border border-[var(--fs-border)] bg-bg px-2 py-1.5 text-2xs text-ink">
                      {intent.memo}
                    </code>
                    <Button variant="outline" size="sm" onClick={() => copy("Memo", intent.memo)}>
                      Copy
                    </Button>
                  </dd>
                </div>
              </dl>

              {verification?.status === "CONFIRMED" ? (
                <div className="mt-4 rounded-md border border-[var(--fs-success-border)] bg-[var(--fs-success-bg)] px-3 py-2">
                  <p className="text-2xs font-medium text-[var(--fs-success-fg)]">
                    Payment confirmed onchain — subscription active.
                  </p>
                  {verification.signature ? (
                    <p className="fs-data mt-1 break-all text-2xs text-ink-faint">{verification.signature}</p>
                  ) : null}
                </div>
              ) : (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    onClick={() => verify.mutate(intent.memo)}
                    loading={verify.isPending}
                    loadingLabel="Checking chain"
                  >
                    Verify payment
                  </Button>
                  {verification ? (
                    <span className="text-2xs text-ink-muted">
                      {verification.status === "EXPIRED" ? "Payment window elapsed." : verification.note}
                    </span>
                  ) : (
                    <span className="text-2xs text-ink-muted">
                      Send the transfer with the memo, then verify. It re-checks every few seconds.
                    </span>
                  )}
                </div>
              )}

              <p className="fs-data mt-3 text-2xs text-ink-faint">
                Usdc mint {intent.mint.slice(0, 8)}… · expires {new Date(intent.expiresAt).toLocaleTimeString()}
              </p>
            </div>
          )}

          <p className="text-2xs leading-relaxed text-ink-faint">
            Entitlements change only when a matching onchain transfer is verified — never from client input. Paid research
            services additionally require the legal review gates before commercial activation.
          </p>
        </div>
      )}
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
    mutationFn: () => api.post<{ recoveryCodes: string[] }>("/api/v1/account/mfa/recovery", { code }),
    onSuccess: (data) => {
      setIssuedCodes(data.recoveryCodes);
      setCode("");
      setPhase("codes");
      refresh();
      toast.success("New recovery codes generated");
    },
    onError: (e) => toast.apiError("Recovery codes not regenerated", e),
  });
  const disable = useMutation({
    mutationFn: () => api.post<{ disabled: boolean }>("/api/v1/account/mfa/disable",
      recoveryCode.trim() ? { recoveryCode: recoveryCode.trim() } : { code }),
    onSuccess: () => {
      resetLocal();
      refresh();
      toast.success("Two-factor authentication disabled");
    },
    onError: (e) => toast.apiError("Two-factor authentication not disabled", e),
  });

  const codeField = (id: string) => (
    <Field id={id} label="Authentication code" hint="Six digits from your authenticator app." required>
      {(props) => (
        <Input
          {...props}
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={8}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))}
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
                {codeField("fs-mfa-regen-code")}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={code.length < 6 || regenerate.isPending}
                  loading={regenerate.isPending}
                  onClick={() => regenerate.mutate()}
                >
                  Regenerate codes
                </Button>
              </div>
              <div className="flex flex-col gap-2">
                <p className="fs-label">Turn off two-factor</p>
                {codeField("fs-mfa-disable-code")}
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
                  disabled={(code.length < 6 && recoveryCode.trim().length < 8) || disable.isPending}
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
            {codeField("fs-mfa-confirm-code")}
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
  const checkoutParam = searchParams?.get("checkout")?.toUpperCase() ?? null;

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

      <SecuritySection />

      <BillingSection canPurchase={canPurchase} requestedPlan={checkoutParam} />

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
