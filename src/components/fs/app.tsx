"use client";

// FoundrySignal root — session bootstrapping and URL-driven section routing.
// The URL is the source of truth: deep links, refresh, and back/forward all
// work; unknown paths render the branded 404 instead of a framework error.

import * as React from "react";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type AccountState, type SessionState } from "@/lib/client/api";
import { useApp } from "@/lib/client/store";
import { pathToSection, titleForSection } from "@/lib/client/routes";
import { TERMS_VERSION } from "@/lib/contracts/terms";
import { safeNextPath } from "@/lib/contracts/redirect";
import { AuthView } from "@/components/fs/auth-view";
import { AcceptInviteView } from "@/components/fs/accept-invite";
import { TermsConsent } from "@/components/fs/terms-consent";
import { AppShell } from "@/components/fs/app-shell";
import { DiscoverView } from "@/components/fs/discover-view";
import { EntitlementsView } from "@/components/fs/entitlements-view";
import { RoleDashboard } from "@/components/fs/role-dashboard";
import { NotFoundView } from "@/components/fs/not-found-view";
import { BootSplash, ErrorState, LoadingState, OfflineState } from "@/components/fs";
import { useWalletAvailability } from "@/lib/client/wallet";

// Heavy views load on demand — keeps the first bundle to the shell plus the
// two views a new session can reach (auth, discover).
const DossierView = dynamic(
  () => import("@/components/fs/dossier-view").then((m) => ({ default: m.DossierView })),
  { loading: () => <LoadingState rows={4} kind="card" label="Loading dossier" /> },
);
const CompareView = dynamic(
  () => import("@/components/fs/compare-view").then((m) => ({ default: m.CompareView })),
  { loading: () => <LoadingState rows={4} kind="table" label="Loading comparison" /> },
);
const ResearchView = dynamic(
  () => import("@/components/fs/research-view").then((m) => ({ default: m.ResearchView })),
  { loading: () => <LoadingState rows={4} label="Loading AI analyst" /> },
);
const WatchlistsView = dynamic(
  () => import("@/components/fs/watchlists-view").then((m) => ({ default: m.WatchlistsView })),
  { loading: () => <LoadingState rows={3} label="Loading watchlists" /> },
);
const NotificationsView = dynamic(
  () => import("@/components/fs/notifications-view").then((m) => ({ default: m.NotificationsView })),
  { loading: () => <LoadingState rows={3} label="Loading notifications" /> },
);
const MarketsView = dynamic(
  () => import("@/components/fs/markets-view").then((m) => ({ default: m.MarketsView })),
  { loading: () => <LoadingState rows={3} label="Loading markets" /> },
);
const ResearchRoomsView = dynamic(
  () => import("@/components/fs/rooms-view").then((m) => ({ default: m.ResearchRoomsView })),
  { loading: () => <LoadingState rows={3} label="Loading research rooms" /> },
);
const IssuerPortalView = dynamic(
  () => import("@/components/fs/issuer-view").then((m) => ({ default: m.IssuerPortalView })),
  { loading: () => <LoadingState rows={3} label="Loading issuer portal" /> },
);
const SettingsView = dynamic(
  () => import("@/components/fs/settings-view").then((m) => ({ default: m.SettingsView })),
  { loading: () => <LoadingState rows={3} label="Loading settings" /> },
);
const DesignSystemView = dynamic(
  () => import("@/components/fs/design-system-view").then((m) => ({ default: m.DesignSystemPlayground })),
  { loading: () => <LoadingState rows={3} label="Loading design system" /> },
);
const AdminView = dynamic(
  () => import("@/components/fs/admin-view").then((m) => ({ default: m.AdminView })),
  { loading: () => <LoadingState rows={3} label="Loading administration" /> },
);

/* ─── 404 bridge ────────────────────────────────────────────────────── */

function NotFoundBridge({ pathname }: { pathname: string }) {
  React.useEffect(() => {
    document.title = "Page not found · FoundrySignal";
  }, []);
  return <NotFoundView path={pathname} />;
}

/* ─── Offline banner ────────────────────────────────────────────────── */

/**
 * Global connectivity banner. Uses the shared OfflineState styling but stays
 * pinned to the viewport, above the mobile tab bar and clear of the home
 * indicator.
 */
function OfflineBanner() {
  const [online, setOnline] = React.useState(true);
  const [dismissed, setDismissed] = React.useState(false);

  React.useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  // Coming back online clears any manual dismissal, so the next drop is shown.
  React.useEffect(() => {
    if (online) setDismissed(false);
  }, [online]);

  if (online || dismissed) return null;

  return (
    <div
      className="fs-offline-banner fs-safe-bottom fixed inset-x-0 z-40 px-3"
      role="status"
      aria-live="polite"
    >
      <OfflineState onDismiss={() => setDismissed(true)} className="mx-auto max-w-3xl shadow-e3" />
    </div>
  );
}

/* ─── Router ────────────────────────────────────────────────────────── */

function FoundrySignalRouter() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const params = useApp((s) => s.params);
  const navigate = useApp((s) => s.navigate);
  const syncRoute = useApp((s) => s.syncRoute);
  const qc = useQueryClient();
  const [account, setAccount] = React.useState<AccountState | null>(null);
  useWalletAvailability();

  // URL → section, synchronously, so a deep link paints the right view on the
  // first frame instead of flashing the default.
  const match = React.useMemo(
    () => pathToSection(pathname ?? "/", searchParams?.toString() ?? ""),
    [pathname, searchParams],
  );

  React.useEffect(() => {
    if (match) syncRoute(match.section, match.params);
  }, [match, syncRoute]);

  React.useEffect(() => {
    if (!match) return;
    document.title =
      match.section === "dossier"
        ? "Venture dossier · FoundrySignal"
        : `${titleForSection(match.section)} · FoundrySignal`;
  }, [match]);

  const session = useQuery({
    queryKey: ["session"],
    queryFn: () => api.get<SessionState>("/api/v1/auth/session"),
    staleTime: 60_000,
  });

  const authenticated = session.data?.authenticated === true;
  const authNext = match?.section === "auth" ? safeNextPath(match.params.next) : null;

  // Unread alert badge for the shell — real data from the alerts event feed,
  // capped at 99. On error the badge stays hidden (0) and the failure is logged.
  const alertsQuery = useQuery({
    queryKey: ["alerts-unread"],
    queryFn: () => api.get<Array<{ id: string; read: boolean }>>("/api/v1/alerts/events"),
    // Waiting for the consent gate avoids a guaranteed 403 for unaccepted accounts.
    enabled:
      authenticated &&
      account?.termsAccepted === true &&
      account?.termsVersion === TERMS_VERSION,
    refetchInterval: 60_000,
    retry: 1,
  });
  React.useEffect(() => {
    if (alertsQuery.isError) {
      console.error(
        JSON.stringify({
          level: "error",
          component: "alerts-badge",
          message: alertsQuery.error instanceof Error ? alertsQuery.error.message : String(alertsQuery.error),
        }),
      );
    }
  }, [alertsQuery.isError, alertsQuery.error]);
  const alertCount = alertsQuery.data
    ? Math.min(99, alertsQuery.data.filter((event) => !event.read).length)
    : 0;
  // Account details load once a session is confirmed. A failure here is not
  // fatal — the app falls back to the auth flow rather than a blank screen.
  const accountQuery = useQuery({
    queryKey: ["account"],
    queryFn: () => api.get<AccountState>("/api/v1/account"),
    enabled: authenticated,
    retry: false,
    staleTime: 60_000,
  });

  React.useEffect(() => {
    if (accountQuery.data) setAccount(accountQuery.data);
  }, [accountQuery.data]);

  // Session expiry surfaced by the API client → honest re-auth, not a stuck
  // error state on whatever view the user was on.
  React.useEffect(() => {
    const onUnauthorized = () => {
      setAccount(null);
      qc.invalidateQueries({ queryKey: ["session"] });
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "session" });
      navigate("auth");
    };
    window.addEventListener("fs:unauthorized", onUnauthorized);
    return () => window.removeEventListener("fs:unauthorized", onUnauthorized);
  }, [qc, navigate]);

  const onAuthenticated = React.useCallback(
    (next: AccountState) => {
      setAccount(next);
      qc.invalidateQueries();
      if (authNext) {
        // Preserve the validated post-auth target (pricing checkout deep link,
        // invited workspace, shared run). Same-origin path validated above.
        window.location.assign(authNext);
        return;
      }
      // /auth itself lands on the workspace dashboard; other deep links stay put.
      if (!match || match.section === "auth") navigate("dashboard");
    },
    [qc, navigate, match, authNext],
  );

  // A signed-in visitor following a conversion link such as
  // /auth?next=/settings?checkout=TEAM goes straight to the validated target.
  React.useEffect(() => {
    if (!authenticated || !authNext || !account) return;
    if (!account.termsAccepted || account.termsVersion !== TERMS_VERSION) return;
    window.location.replace(authNext);
  }, [authenticated, authNext, account]);

  const onLogout = React.useCallback(async () => {
    await api.post("/api/v1/auth/logout").catch(() => undefined);
    setAccount(null);
    qc.clear();
    if (typeof window !== "undefined") window.location.assign("/");
    else navigate("home");
  }, [qc, navigate]);

  const onSwitchWorkspace = React.useCallback(
    async (workspaceId: string) => {
      await api.patch("/api/v1/account/workspace", { workspaceId });
      qc.clear();
      if (typeof window !== "undefined") window.location.reload();
    },
    [qc],
  );

  const renderSection = (activeAccount: AccountState) => {
    if (!match) return null;
    return (
    <>
      {(match.section === "dashboard" || match.section === "home" || match.section === "auth") && (
        <RoleDashboard account={activeAccount} />
      )}
      {match.section === "discover" && <DiscoverView account={activeAccount} />}
      {match.section === "compare" ? <CompareView /> : null}
      {match.section === "dossier" && match.params.slug ? (
        <DossierView slug={match.params.slug} account={activeAccount} tab={match.params.tab} />
      ) : null}
      {match.section === "research" ? (
        <ResearchView
          account={activeAccount}
          ventureId={match.params.venture ?? params.venture}
          runId={match.params.run ?? params.run}
        />
      ) : null}
      {match.section === "watchlists" ? <WatchlistsView account={activeAccount} /> : null}
      {match.section === "notifications" ? <NotificationsView /> : null}
      {match.section === "markets" ? <MarketsView /> : null}
      {match.section === "entitlements" ? <EntitlementsView /> : null}
      {match.section === "issuer" ? <IssuerPortalView /> : null}
      {match.section === "rooms" ? <ResearchRoomsView account={activeAccount} /> : null}
      {match.section === "settings" ? (
        <SettingsView account={activeAccount} onAccountRefresh={setAccount} />
      ) : null}
      {match.section === "admin" ? <AdminView platformRole={activeAccount.platformRole} /> : null}
    </>
    );
  };

  // Unknown URL → branded 404, ahead of the session gate so a mistyped link
  // never demands a login.
  if (!match) return <NotFoundBridge pathname={pathname ?? "/"} />;

  // The design-system playground is a public surface (like marketing and the
  // 404): it renders no user data, so there is nothing to authorize.
  if (match.section === "design-system") return <DesignSystemView />;

  const booting = session.isLoading || (authenticated && accountQuery.isLoading);

  if (booting) {
    return <BootSplash label="Starting FoundrySignal" hint="Restoring your session" />;
  }

  // Auth deep links: /auth?verify= and /auth?reset= render the auth flow so
  // the token is consumed even for signed-in users; /auth?invite= with an
  // active session goes straight to invitation acceptance.
  const authParams = match.section === "auth" ? match.params : null;
  if (authParams?.verify || authParams?.reset) {
    return (
      <>
        <OfflineBanner />
        <AuthView onAuthenticated={onAuthenticated} />
      </>
    );
  }
  if (authParams?.invite && authenticated) {
    return (
      <>
        <OfflineBanner />
        <AcceptInviteView token={authParams.invite} />
      </>
    );
  }

  if (authenticated && accountQuery.isError && !account) {
    const err = accountQuery.error;
    return (
      <>
        <OfflineBanner />
        <div className="mx-auto flex min-h-[60vh] w-full max-w-xl items-center px-4">
          <ErrorState
            title="Could not load your account"
            message={err instanceof Error ? err.message : "The account request failed. Try again."}
            code={err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : undefined}
            onRetry={() => void accountQuery.refetch()}
          />
        </div>
      </>
    );
  }

  if (authenticated && authNext && account && account.termsAccepted && account.termsVersion === TERMS_VERSION) {
    return <BootSplash label="Opening your destination" hint="Finishing sign-in" />;
  }

  if (!account) {
    return (
      <>
        <OfflineBanner />
        <AuthView onAuthenticated={onAuthenticated} />
      </>
    );
  }

  // Clickwrap gate: accounts created outside the registration form (OAuth)
  // have no recorded acceptance, and every account must re-accept after the
  // Terms change materially (the recorded version differs from the current one).
  if (!account.termsAccepted || account.termsVersion !== TERMS_VERSION) {
    return (
      <>
        <OfflineBanner />
        <TermsConsent
          onAccepted={(next) => {
            setAccount(next);
            qc.invalidateQueries();
          }}
        />
      </>
    );
  }

  return (
    <>
      <OfflineBanner />
      <AppShell account={account} onLogout={onLogout} onSwitchWorkspace={onSwitchWorkspace} alertCount={alertCount}>
        {renderSection(account)}
      </AppShell>
    </>
  );
}

export function FoundrySignalApp() {
  return (
    <React.Suspense fallback={<BootSplash label="Starting FoundrySignal" />}>
      <FoundrySignalRouter />
    </React.Suspense>
  );
}