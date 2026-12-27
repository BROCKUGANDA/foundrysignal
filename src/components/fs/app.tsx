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
import { AuthView } from "@/components/fs/auth-view";
import { AcceptInviteView } from "@/components/fs/accept-invite";
import { TermsConsent } from "@/components/fs/terms-consent";
import { AppShell } from "@/components/fs/app-shell";
import { DiscoverView } from "@/components/fs/discover-view";
import { RoleDashboard } from "@/components/fs/role-dashboard";
import { NotFoundView } from "@/components/fs/not-found-view";
import { BootSplash, LoadingState, OfflineState } from "@/components/fs";
import { useWalletAvailability } from "@/lib/client/wallet";
import { useDemo } from "@/lib/demo/store";
import { DEMO_ROLE_BY_ID, demoAccountFor, type DemoRole } from "@/lib/demo/roles";
import { DemoLogin } from "@/components/fs/demo-login";
import { DemoBanner } from "@/components/fs/demo-banner";
import { DemoSimulations } from "@/components/fs/demo-simulations";

// Heavy views load on demand — keeps the first bundle to the shell plus the
// two views a new session can reach (auth, discover).
const DossierView = dynamic(
  () => import("@/components/fs/dossier-view").then((m) => ({ default: m.DossierView })),
  { loading: () => <LoadingState rows={4} kind="card" label="Loading dossier" /> },
);
const ResearchView = dynamic(
  () => import("@/components/fs/research-view").then((m) => ({ default: m.ResearchView })),
  { loading: () => <LoadingState rows={4} label="Loading AI analyst" /> },
);
const WatchlistsView = dynamic(
  () => import("@/components/fs/watchlists-view").then((m) => ({ default: m.WatchlistsView })),
  { loading: () => <LoadingState rows={3} label="Loading watchlists" /> },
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

  // Demo sandbox state is session-scoped and kept separate from auth. The
  // mounted gate avoids a hydration mismatch: SSR has no sessionStorage, so
  // the sandbox branch is only evaluated after the first client commit.
  const demoActive = useDemo((s) => s.active);
  const demoRoleId = useDemo((s) => s.roleId);
  const enterDemo = useDemo((s) => s.enter);
  const exitDemo = useDemo((s) => s.exit);
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const isDemo = mounted && demoActive;
  const demoRole = demoRoleId ? DEMO_ROLE_BY_ID[demoRoleId] : null;
  const demoAccount = React.useMemo(
    () => (demoRole ? demoAccountFor(demoRole) : null),
    [demoRole],
  );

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
    enabled: !isDemo,
  });

  const authenticated = isDemo || session.data?.authenticated === true;

  // Unread alert badge for the shell — real data from the alerts event feed,
  // capped at 99. On error the badge stays hidden (0) and the failure is logged.
  const alertsQuery = useQuery({
    queryKey: ["alerts-unread"],
    queryFn: () => api.get<Array<{ id: string; read: boolean }>>("/api/v1/alerts/events"),
    // Waiting for the consent gate avoids a guaranteed 403 for unaccepted accounts.
    enabled:
      authenticated &&
      (isDemo || (account?.termsAccepted === true && account?.termsVersion === TERMS_VERSION)),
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
    enabled: authenticated && !isDemo,
    retry: false,
    staleTime: 60_000,
  });

  React.useEffect(() => {
    if (isDemo) {
      setAccount(demoAccount);
      return;
    }
    if (accountQuery.data) setAccount(accountQuery.data);
  }, [isDemo, demoAccount, accountQuery.data]);

  // Session expiry surfaced by the API client → honest re-auth, not a stuck
  // error state on whatever view the user was on.
  React.useEffect(() => {
    const onUnauthorized = () => {
      if (isDemo) return; // sandbox never touches real sessions
      setAccount(null);
      qc.invalidateQueries({ queryKey: ["session"] });
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "session" });
      navigate("auth");
    };
    window.addEventListener("fs:unauthorized", onUnauthorized);
    return () => window.removeEventListener("fs:unauthorized", onUnauthorized);
  }, [qc, navigate, isDemo]);

  const onAuthenticated = React.useCallback(
    (next: AccountState) => {
      setAccount(next);
      qc.invalidateQueries();
      // Keep a deep link that sent the visitor through auth (for example
      // /settings?checkout=TEAM or a shared research run); /auth itself lands
      // on the workspace dashboard.
      if (!match || match.section === "auth") navigate("dashboard");
    },
    [qc, navigate, match],
  );

  const onLogout = React.useCallback(async () => {
    if (isDemo) {
      exitDemo();
      qc.clear();
      setAccount(null);
      navigate("demo");
      return;
    }
    await api.post("/api/v1/auth/logout").catch(() => undefined);
    setAccount(null);
    qc.clear();
    if (typeof window !== "undefined") window.location.assign("/");
    else navigate("home");
  }, [qc, navigate, isDemo, exitDemo]);

  const onDemoLogin = React.useCallback(
    (role: DemoRole) => {
      enterDemo(role.id);
      qc.clear();
      setAccount(demoAccountFor(role));
      navigate(role.landing);
    },
    [qc, navigate, enterDemo],
  );

  const onDemoSwitchRole = React.useCallback(() => {
    exitDemo();
    qc.clear();
    setAccount(null);
    navigate("demo");
  }, [qc, navigate, exitDemo]);

  const renderSection = (activeAccount: AccountState) => {
    if (!match) return null;
    return (
    <>
      {(match.section === "dashboard" || match.section === "home" || match.section === "auth") && (
        <RoleDashboard account={activeAccount} />
      )}
      {match.section === "discover" && <DiscoverView account={activeAccount} />}
      {match.section === "dossier" && match.params.slug ? (
        <DossierView slug={match.params.slug} account={activeAccount} tab={match.params.tab} />
      ) : null}
      {match.section === "research" ? (
        <ResearchView
          ventureId={match.params.venture ?? params.venture}
          runId={match.params.run ?? params.run}
        />
      ) : null}
      {match.section === "watchlists" ? <WatchlistsView /> : null}
      {match.section === "markets" ? <MarketsView /> : null}
      {match.section === "issuer" ? <IssuerPortalView /> : null}
      {match.section === "rooms" ? <ResearchRoomsView /> : null}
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

  // Simulations are a demo-only surface; real accounts go to the demo entry.
  if (match.section === "simulations" && !isDemo) {
    if (typeof window !== "undefined") window.location.assign("/demo");
    return <BootSplash label="Opening the demo" />;
  }

  // The design-system playground is a public surface (like marketing and the
  // 404): it renders no user data, so there is nothing to authorize.
  if (match.section === "design-system") return <DesignSystemView />;

  // Demo entry point — one click, no credentials, no server call.
  if (match.section === "demo") {
    return (
      <>
        <OfflineBanner />
        <DemoLogin onLogin={onDemoLogin} onBack={() => navigate("home")} />
      </>
    );
  }

  // Demo sandbox: the same platform views, a synthetic account, and an API
  // shim. Real auth queries stay disabled while this branch is active.
  if (isDemo && demoRole && demoAccount) {
    return (
      <>
        <OfflineBanner />
        <AppShell
          account={demoAccount}
          onLogout={onLogout}
          alertCount={alertCount}
          demoMode
          banner={
            <DemoBanner
              roleLabel={demoRole.label}
              onSwitchRole={onDemoSwitchRole}
              onExit={onDemoSwitchRole}
            />
          }
        >
          {renderSection(demoAccount)}
          {match.section === "simulations" ? <DemoSimulations role={demoRole} /> : null}
        </AppShell>
      </>
    );
  }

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
  if (!isDemo && (!account.termsAccepted || account.termsVersion !== TERMS_VERSION)) {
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
      <AppShell account={account} onLogout={onLogout} alertCount={alertCount}>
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