"use client";

// Markets view — token explorer with live Jupiter data + wallet connection
// (Wallet Standard) + quote preview. Execution is GATED OFF and shown honestly.

import React, { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DegradedState,
  EmptyState,
  ErrorState,
  Field,
  Glyph,
  Icon,
  Input,
  LoadingState,
  SectionShell,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  TableScroll,
  TokenCard,
  shortHash,
  timeAgo,
  toast,
  type BadgeTone,
  type MarketSnapshot,
} from "@/components/fs";
import { api, type Capabilities } from "@/lib/client/api";
import {
  base64ToBytes,
  bytesToBase64,
  signTransactionWithWallet,
  useWalletAvailability,
  connectWalletAccounts,
  disconnectWallet,
  subscribeWalletAccountChanges,
  type WalletAccountLike,
} from "@/lib/client/wallet";
import type { Wallet } from "@wallet-standard/base";
import { SUPPORTED_EVM_NETWORKS, useEvmWalletConnection } from "@/lib/client/evm-wallet";

interface MarketAsset {
  mint: string;
  symbol: string | null;
  name: string | null;
  venture: { name: string; slug: string } | null;
  association: string;
  decimals: number | null;
  supply: string | null;
  latestSnapshot: { priceUsd: number | null; liquidityUsd: number | null; asOf: string; provider: string } | null;
  live: { priceUsd: number | null; liquidityUsd: number | null; asOf: string | null } | null;
}

interface EvmTokenRead {
  address: string;
  chainId: number;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  totalSupply: string | null;
  contractStatus?: "DEPLOYED" | "NOT_DEPLOYED";
  providerId?: string;
  blockNumber?: string | null;
  observedAt?: string;
  fieldStatus?: Record<string, "AVAILABLE" | "CALL_FAILED" | "INVALID_RESPONSE" | "NOT_APPLICABLE">;
  limitations?: string[];
}

interface GateView {
  key: string;
  title: string;
  state: string;
}

interface TradingReadiness {
  gates: GateView[];
  conditions: { allReviewsApproved: boolean; killSwitchClear: boolean; envFlagSet: boolean };
  executionAllowed: boolean;
  blockReason: string;
}

interface OrderIntent {
  id: string;
  kind: string;
  status: string;
  inputMint: string | null;
  outputMint: string | null;
  inAmount: string | null;
  outAmount: string | null;
  slippageBps: number | null;
  priceImpactPct: number | null;
  quoteExpiresAt: string | null;
  failureReason: string | null;
  createdAt: string;
}

interface QuoteResult {
  recordId: string;
  outAmount: string;
  slippageBps: number;
  priceImpactPct: number | null;
  expiresAt: string;
  execution: { allowed: boolean; code: string; note: string };
}

interface IntentsResponse {
  items: OrderIntent[];
  readiness: TradingReadiness;
}

const SOL = "So11111111111111111111111111111111111111112";

const GATE_TONE: Record<string, BadgeTone> = {
  APPROVED: "success",
  ENGAGED: "danger",
};

const FALLBACK_BLOCK_REASON =
  "Trading execution is disabled pending product, jurisdiction, provider and security review.";

function snapshotToMarket(a: MarketAsset): MarketSnapshot | null {
  if (a.live?.asOf) {
    return {
      priceUsd: a.live.priceUsd,
      liquidityUsd: a.live.liquidityUsd,
      priceChange24h: null,
      asOf: a.live.asOf,
      provider: "Jupiter",
    };
  }
  if (!a.latestSnapshot) return null;
  return {
    priceUsd: a.latestSnapshot.priceUsd,
    liquidityUsd: a.latestSnapshot.liquidityUsd,
    priceChange24h: null,
    asOf: a.latestSnapshot.asOf,
    provider: a.latestSnapshot.provider,
  };
}

interface SolanaSession {
  wallet: Wallet;
  accounts: readonly WalletAccountLike[];
  selectedAddress: string | null;
}

export function MarketsView() {
  const [solanaSession, setSolanaSession] = useState<SolanaSession | null>(null);
  const caps = useQuery({ queryKey: ["capabilities"], queryFn: () => api.get<Capabilities>("/api/v1/capabilities") });
  const assets = useQuery({ queryKey: ["markets", "assets"], queryFn: () => api.get<MarketAsset[]>("/api/v1/markets") });
  const readiness = useQuery({
    queryKey: ["trading", "readiness"],
    queryFn: () => api.get<TradingReadiness>("/api/v1/trading/gates"),
    staleTime: 30_000,
  });
  const intents = useQuery({
    queryKey: ["trading", "intents"],
    queryFn: () => api.get<IntentsResponse>("/api/v1/trading/order-intents"),
  });

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <header>
        <h1 className="fs-brand text-xl font-bold text-ink">Markets</h1>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          Real market data from Jupiter (Lite API) with asOf timestamps, kept structurally separate from venture evidence.
          Reference data only — never investment advice.
        </p>
      </header>

      <WalletConnectPanel caps={caps.data} readiness={readiness.data} connected={solanaSession} setConnected={setSolanaSession} />

      <TokenExplorer assets={assets} />

      <QuotePreview
        readiness={readiness.data}
        caps={caps.data}
        walletSession={solanaSession}
        onIntentRecorded={() => void intents.refetch()}
      />

      <OrderIntents intents={intents} />
    </div>
  );
}

/* ─── Token explorer ────────────────────────────────────────────────── */

function TokenExplorer({ assets }: { assets: UseQueryResult<MarketAsset[]> }) {
  return (
    <SectionShell title="Associated tokens" glyph="onchain" id="fs-tokens">
      {assets.isLoading && <LoadingState kind="card" rows={3} label="Tokens loading" />}
      {assets.isError && (
        <ErrorState title="Market data unavailable" message={(assets.error as Error).message} onRetry={() => assets.refetch()} />
      )}
      {assets.data?.length === 0 && (
        <EmptyState
          glyph="onchain"
          title="No tokens associated yet"
          description="Associate a Solana mint with a venture (dossier → Onchain tab) to collect mint metadata and market snapshots."
        />
      )}

      <div className="grid gap-3 lg:grid-cols-2">
        {(assets.data ?? []).map((t) => (
          <div key={t.mint} className="flex flex-col gap-2">
            {t.venture ? (
              <p className="flex items-center gap-1.5 text-xs text-ink-muted">
                <Glyph name="venture" size={12} />
                {t.venture.name}
              </p>
            ) : null}
            <TokenCard
              structure={{
                mint: t.mint,
                symbol: t.symbol,
                name: t.name,
                decimals: t.decimals,
                supply: t.supply,
                association: t.association,
              }}
              market={snapshotToMarket(t)}
              onCopyMint={() => {
                void navigator.clipboard
                  .writeText(t.mint)
                  .then(() => toast.success("Mint address copied"))
                  .catch(() => toast.apiError("Mint not copied", new Error("Clipboard unavailable")));
              }}
            />
          </div>
        ))}
      </div>
    </SectionShell>
  );
}

/* ─── Quote preview (execution gated) ───────────────────────────────── */

interface PreparedOrder {
  intentId: string;
  walletAddress: string;
  orderId: string;
  transaction: string;
  inAmount: string;
  outAmount: string;
  slippageBps: number;
  expiresAt: string;
}

interface ExecuteResult {
  recordId: string;
  status: string;
  signature: string | null;
  failureReason: string | null;
  note: string;
}

function QuotePreview({
  readiness,
  caps,
  walletSession,
  onIntentRecorded,
}: {
  readiness?: TradingReadiness;
  caps?: Capabilities;
  walletSession: SolanaSession | null;
  onIntentRecorded: () => void;
}) {
  // Quote preview state (real Jupiter quotes; execution gated)
  const [inMint, setInMint] = useState(SOL);
  const [outMint, setOutMint] = useState("");
  const [amount, setAmount] = useState("100000000"); // 0.1 SOL in raw units
  const [lastQuote, setLastQuote] = useState<{ inputMint: string; outputMint: string; amount: string } | null>(null);
  const [recordingIntent, setRecordingIntent] = useState<OrderIntent | null>(null);
  const [prepared, setPrepared] = useState<PreparedOrder | null>(null);
  const [execution, setExecution] = useState<ExecuteResult | null>(null);

  const quote = useMutation({
    mutationFn: (vars: { inputMint: string; outputMint: string; amount: string }) =>
      api.post<QuoteResult>("/api/v1/markets", { ...vars, slippageBps: 50 }),
    onSuccess: (_data, vars) => {
      setLastQuote(vars);
      toast.success("Real quote retrieved — preview only, execution gated");
    },
    onError: (e) => toast.apiError("Quote unavailable", e),
  });

  const recordIntent = useMutation({
    mutationFn: () => {
      if (!lastQuote) throw new Error("Get a fresh quote before recording an order intent.");
      return api.post<{ intent: OrderIntent; readiness: TradingReadiness; note: string }>("/api/v1/trading/order-intents", {
        inputMint: lastQuote.inputMint,
        outputMint: lastQuote.outputMint,
        amount: lastQuote.amount,
        slippageBps: 50,
      });
    },
    onSuccess: (data) => {
      setRecordingIntent(data.intent);
      setPrepared(null);
      setExecution(null);
      toast.success(
        data.readiness.executionAllowed
          ? "Order intent recorded — connect a Solana wallet to prepare and sign it"
          : "Order intent recorded — retained as a gated record, nothing executed",
      );
      setLastQuote(null);
      quote.reset();
      onIntentRecorded();
    },
    onError: (e) => toast.apiError("Order intent not recorded", e),
  });

  const executeOrder = useMutation({
    mutationFn: async (intent: OrderIntent) => {
      if (!readiness?.executionAllowed) throw new Error("Execution is still gated by release review and the kill switch.");
      const session = walletSession;
      const account = session?.accounts.find((a) => a.address === session.selectedAddress);
      if (!session || !account) throw new Error("Connect a Solana Mainnet wallet and select an account first.");
      const prep = await api.post<PreparedOrder>(`/api/v1/trading/order-intents/${intent.id}/prepare`, {
        walletAddress: account.address,
      });
      setPrepared(prep);
      const signed = await signTransactionWithWallet(session.wallet, base64ToBytes(prep.transaction), account);
      return api.post<ExecuteResult>("/api/v1/trading/execute", {
        intentId: intent.id,
        walletAddress: account.address,
        signedTransaction: bytesToBase64(signed),
      });
    },
    onSuccess: (result) => {
      setExecution(result);
      setRecordingIntent(null);
      setPrepared(null);
      if (result.status === "CONFIRMED") toast.success("Swap confirmed onchain");
      else if (result.status === "UNCERTAIN") toast.error("Swap outcome uncertain — check the explorer before retrying");
      else toast.error("Swap failed", { description: result.failureReason ?? result.status });
      onIntentRecorded();
    },
    onError: (e) => toast.apiError("Swap execution did not complete", e),
  });

  const blockReason = readiness?.blockReason ?? caps?.tradingExecution.reason ?? FALLBACK_BLOCK_REASON;

  return (
    <SectionShell title="Quote preview & order intents" glyph="liquidity" id="fs-quotes">
      <div className="rounded-lg border border-[var(--fs-border-strong)] bg-surface-2 px-4 py-3">
        <div className="flex items-start gap-2.5">
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--fs-warning-fg)]">
            <Glyph name="risk" size={15} />
          </span>
          <div className="min-w-0 text-xs leading-relaxed text-ink-muted">
            <span className="fs-data font-semibold text-ink-secondary">
              {readiness?.executionAllowed ? "EXECUTION_PERMITTED" : "EXECUTION_GATED"}
            </span>{" "}
            —{" "}
            {readiness?.executionAllowed
              ? "All release gates approved and the kill switch is clear. Execution calls are audit-logged and require a client-signed transaction from your own wallet."
              : blockReason}{" "}
            Quotes below are real Jupiter quotes. While gated, quotes can be recorded as order intents — retained records, never
            executions.
          </div>
        </div>
        {readiness && !readiness.executionAllowed && (
          <ul className="mt-2.5 flex flex-wrap gap-1.5 pl-7" aria-label="Release gates">
            {readiness.gates.map((g) => (
              <li key={g.key}>
                <Badge tone={GATE_TONE[g.state] ?? "neutral"} size="sm" title={`${g.title}: ${g.state}`}>
                  {g.title}: {g.state}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Card>
        <CardContent>
          <form
            className="grid gap-3 sm:grid-cols-[1fr_1fr_140px_auto] sm:items-end"
            aria-label="Quote preview"
            onSubmit={(e) => {
              e.preventDefault();
              quote.mutate({ inputMint: inMint, outputMint: outMint, amount });
            }}
          >
            <Field id="q-in" label="Input mint">
              {(props) => <Input {...props} mono value={inMint} onChange={(e) => setInMint(e.target.value)} />}
            </Field>
            <Field id="q-out" label="Output mint">
              {(props) => (
                <Input {...props} mono value={outMint} onChange={(e) => setOutMint(e.target.value)} placeholder="Base58 mint" />
              )}
            </Field>
            <Field id="q-amt" label="Raw amount">
              {(props) => (
                <Input
                  {...props}
                  mono
                  inputMode="numeric"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))}
                />
              )}
            </Field>
            <Button
              type="submit"
              disabled={!outMint}
              disabledReason={!outMint ? "Enter an output mint" : undefined}
              loading={quote.isPending}
              loadingLabel="Quoting"
            >
              Get real quote
            </Button>
          </form>
        </CardContent>
      </Card>

      {quote.data && (
        <Card>
          <CardContent className="flex flex-col gap-3">
            <dl className="grid gap-3 sm:grid-cols-4">
              {[
                ["Output (raw)", quote.data.outAmount],
                ["Slippage", `${quote.data.slippageBps} bps`],
                ["Price impact", quote.data.priceImpactPct !== null ? `${(quote.data.priceImpactPct * 100).toFixed(2)}%` : "—"],
                ["Expires", new Date(quote.data.expiresAt).toLocaleTimeString()],
              ].map(([k, val]) => (
                <div key={k} className="rounded-md border border-[var(--fs-border)] bg-surface-2 p-3">
                  <dt className="fs-label">{k}</dt>
                  <dd className="fs-data fs-num mt-1 truncate text-sm font-semibold text-ink" title={String(val)}>
                    {String(val)}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                variant="outline"
                disabled={!lastQuote || recordIntent.isPending}
                disabledReason={!lastQuote ? "Get a fresh quote before recording" : undefined}
                onClick={() => recordIntent.mutate()}
                loading={recordIntent.isPending}
                loadingLabel="Recording intent"
              >
                <Icon name="copy" size={13} />
                Record as order intent
              </Button>
              <span className="fs-data text-2xs text-ink-faint">
                quote record {quote.data.recordId} · wallet signing happens locally in your own wallet; the platform never
                holds signing material
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      {recordingIntent && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Execute this order intent</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-xs leading-relaxed text-ink-muted">
              {readiness?.executionAllowed
                ? "Release gates are clear. Preparing a fresh wallet-bound order refreshes the quote, then your wallet signs locally before the signed transaction is submitted."
                : "This intent is retained as a research record only. Execution unlocks after every review gate is approved, the kill switch is clear, and TRADING_ENABLED=true is set."}{" "}
              Quote expires {recordingIntent.quoteExpiresAt ? new Date(recordingIntent.quoteExpiresAt).toLocaleTimeString() : "soon"}.
            </p>
            {readiness?.executionAllowed && (
              <>
                {!walletSession?.selectedAddress ? (
                  <p className="text-2xs text-[var(--fs-warning-fg)]" role="status">
                    Connect a Solana Mainnet wallet and select an account in Wallet connections above before signing.
                  </p>
                ) : (
                  <p className="fs-data text-2xs text-ink-muted">
                    Signer wallet: {shortHash(walletSession.selectedAddress)}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    size="sm"
                    disabled={!walletSession?.selectedAddress || executeOrder.isPending}
                    disabledReason={!walletSession?.selectedAddress ? "Connect and select a Solana wallet first" : undefined}
                    loading={executeOrder.isPending}
                    loadingLabel={prepared ? "Waiting for wallet signature" : "Preparing order"}
                    onClick={() => executeOrder.mutate(recordingIntent)}
                  >
                    {prepared ? "Sign & submit swap" : "Prepare, sign & execute"}
                  </Button>
                  <span className="fs-data text-2xs text-ink-faint">
                    in {recordingIntent.inAmount ?? "—"} → out ≥ {recordingIntent.outAmount ?? "—"} · {recordingIntent.slippageBps ?? 50} bps slippage
                  </span>
                </div>
              </>
            )}
            {execution && (
              <div className="rounded-md border border-[var(--fs-border)] bg-surface-2 px-3 py-2 text-xs" aria-live="polite">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={execution.status === "CONFIRMED" ? "success" : execution.status === "FAILED" ? "danger" : "warning"} dot>
                    {execution.status}
                  </Badge>
                  {execution.signature && (
                    <a
                      href={`https://explorer.solana.com/tx/${execution.signature}`}
                      target="_blank"
                      rel="noreferrer"
                      className="fs-data text-2xs underline underline-offset-2"
                    >
                      {shortHash(execution.signature)} · explorer
                    </a>
                  )}
                </div>
                {execution.failureReason && <p className="mt-1 text-2xs text-[var(--fs-danger-fg)]">{execution.failureReason}</p>}
                <p className="mt-1 text-2xs text-ink-muted">{execution.note}</p>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </SectionShell>
  );
}

/* ─── Order intents (gated records) ─────────────────────────────────── */

function OrderIntents({ intents }: { intents: UseQueryResult<IntentsResponse> }) {
  const items = (intents.data?.items ?? []).slice(0, 10);

  return (
    <SectionShell title="Your order intents" id="fs-intents">
      {intents.isLoading && <LoadingState kind="table" rows={2} label="Order intents loading" />}
      {intents.isError && (
        <ErrorState title="Order intents unavailable" message={(intents.error as Error).message} onRetry={() => intents.refetch()} />
      )}
      {intents.data?.items.length === 0 && (
        <EmptyState
          glyph="market"
          title="No order intents recorded"
          description="Get a real quote above and record it as an intent. Intents persist your research trail while execution remains gated — they are never sent to a provider or signed."
        />
      )}

      {items.length > 0 && (
        <TableScroll>
          <Table>
            <TableHead>
              <tr>
                <TableHeaderCell>Status</TableHeaderCell>
                <TableHeaderCell>Input</TableHeaderCell>
                <TableHeaderCell>Output</TableHeaderCell>
                <TableHeaderCell align="end">Slippage</TableHeaderCell>
                <TableHeaderCell align="end">Impact</TableHeaderCell>
                <TableHeaderCell align="end">Recorded</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {items.map((it) => (
                <TableRow key={it.id}>
                  <TableCell>
                    <Badge
                      tone={it.status === "INTENT_RECORDED" ? "success" : "warning"}
                      dot
                      title={it.failureReason ?? it.status}
                    >
                      {it.status}
                    </Badge>
                  </TableCell>
                  <TableCell mono>
                    <span className="block truncate" title={it.inputMint ?? ""}>
                      {it.inputMint ? shortHash(it.inputMint, 8, 4) : "—"} · {it.inAmount ?? "—"}
                    </span>
                  </TableCell>
                  <TableCell mono>
                    <span className="block truncate" title={it.outputMint ?? ""}>
                      {it.outputMint ? shortHash(it.outputMint, 8, 4) : "—"} · {it.outAmount ?? "—"}
                    </span>
                  </TableCell>
                  <TableCell align="end" mono>
                    {it.slippageBps ?? "—"} bps
                  </TableCell>
                  <TableCell align="end" mono>
                    {it.priceImpactPct !== null ? `${(it.priceImpactPct * 100).toFixed(2)}%` : "—"}
                  </TableCell>
                  <TableCell align="end" mono className="text-ink-faint">
                    {timeAgo(it.createdAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll>
      )}
    </SectionShell>
  );
}

/* ─── Wallet ────────────────────────────────────────────────────────── */

function WalletConnectPanel({
  caps,
  readiness,
  connected,
  setConnected,
}: {
  caps?: Capabilities;
  readiness?: TradingReadiness;
  connected: SolanaSession | null;
  setConnected: React.Dispatch<React.SetStateAction<SolanaSession | null>>;
}) {
  const { wallets, checked } = useWalletAvailability();
  const [connecting, setConnecting] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  async function handleConnect(w: (typeof wallets)[number]) {
    setConnectionError(null);
    if (!w.chains.includes("solana:mainnet")) {
      setConnectionError("This wallet does not advertise Solana Mainnet support.");
      return;
    }
    setConnecting(w.name);
    try {
      const accounts = (await connectWalletAccounts(w)).filter((account) => account.chains?.includes("solana:mainnet"));
      if (accounts.length === 0) throw new Error("Wallet returned no account for Solana Mainnet.");
      setConnected({ wallet: w, accounts, selectedAddress: accounts.length === 1 ? accounts[0].address : null });
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : "Wallet connection failed.");
    } finally {
      setConnecting(null);
    }
  }

  async function handleDisconnect() {
    const current = connected;
    setConnected(null);
    setConnectionError(null);
    if (!current) return;
    try {
      const disconnected = await disconnectWallet(current.wallet);
      if (!disconnected) setConnectionError("The wallet has no standard disconnect action; this app cleared its local connection.");
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : "Wallet disconnect failed.");
    }
  }

  React.useEffect(() => {
    if (!connected || !checked || wallets.includes(connected.wallet)) return;
    setConnected(null);
    setConnectionError("The connected wallet was removed from the browser registry.");
  }, [checked, connected, wallets]);

  React.useEffect(() => {
    if (!connected) return;
    const currentWallet = connected.wallet;
    const unsubscribe = subscribeWalletAccountChanges(currentWallet, (change) => {
      if (change.accounts === undefined) return;
      const accounts = change.accounts.filter((account) => account.chains?.includes("solana:mainnet"));
      if (accounts.length === 0) {
        setConnected((current) => current?.wallet === currentWallet ? null : current);
        return;
      }
      setConnected((current) => {
        if (!current || current.wallet !== currentWallet) return current;
        const selectedAddress = current.selectedAddress && accounts.some((account) => account.address === current.selectedAddress)
          ? current.selectedAddress
          : accounts.length === 1 ? accounts[0].address : null;
        return { ...current, accounts, selectedAddress };
      });
    });
    return unsubscribe ?? undefined;
  }, [connected]);

  const enabled = Boolean(readiness?.executionAllowed || caps?.tradingExecution.available);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-3 text-[var(--fs-accent-2)]"
          >
            <Glyph name="onchain" size={20} />
          </span>
          <div>
            <CardTitle className="text-sm">Wallet connections</CardTitle>
            <p className="mt-1 max-w-xl text-xs leading-relaxed text-ink-muted">
              Solana Wallet Standard and EIP-1193 providers are detected in your browser. Connection reveals only the address and
              network; it is not FoundrySignal authentication. The platform never requests seed phrases or holds signing material.
            </p>
          </div>
        </div>
        <Badge tone={enabled ? "success" : "warning"} dot className="shrink-0">
          {enabled ? "EXECUTION ENABLED" : "EXECUTION GATED"}
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!checked && <p className="fs-data text-xs text-ink-muted">Scanning for Wallet Standard providers…</p>}

        {checked && wallets.length === 0 && (
          <DegradedState
            provider="Wallet Standard"
            message="No Wallet Standard wallets detected in this environment. Install a Solana Wallet Standard-compatible wallet extension to connect. This is an honest detection result — the platform does not simulate wallet availability."
          />
        )}

        {checked && connected && (
          <div className="flex flex-col gap-2 rounded-md border border-[var(--fs-border)] bg-surface-2 p-3" aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge tone="success" dot>{connected.wallet.name} connected · Solana Mainnet</Badge>
              <Button size="sm" variant="outline" onClick={() => void handleDisconnect()}>Disconnect</Button>
            </div>
            {connected.accounts.length > 1 && (
              <Field id="markets-solana-account" label="Authorized account">
                {(props) => <Select {...props} options={connected.accounts.map((account) => ({ value: account.address, label: shortHash(account.address) }))} value={connected.selectedAddress ?? ""} onValueChange={(selectedAddress) => setConnected((current) => current ? { ...current, selectedAddress } : current)} mono />}
              </Field>
            )}
            {connected.selectedAddress ? (
              <code className="fs-data break-all text-2xs text-ink">{connected.selectedAddress}</code>
            ) : <p className="text-2xs text-[var(--fs-warning-fg)]" role="status">Select an authorized account before continuing.</p>}
          </div>
        )}

        {checked && !connected && wallets.length > 0 && (
          <div className="flex flex-col gap-2">
            <ul className="flex flex-wrap gap-2" aria-label="Detected wallets">
              {wallets.map((w) => (
                <li key={w.name}>
                  <Badge tone="success" dot>{w.name} detected</Badge>
                  <button
                    type="button"
                    aria-label={`Connect ${w.name}`}
                    onClick={() => void handleConnect(w)}
                    disabled={connecting === w.name || !w.chains.includes("solana:mainnet")}
                    className="fs-data text-xs underline"
                  >
                    {connecting === w.name ? `Connecting to ${w.name}…` : `Connect ${w.name}`}
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-2xs leading-relaxed text-ink-muted">
              Detected wallets register via Wallet Standard. When the execution release gate is clear, prepared swaps are signed
              locally in your wallet; while gated, quote previews remain available and nothing can be signed or submitted.
            </p>
          </div>
        )}
        {connectionError && <p className="text-2xs text-[var(--fs-danger-fg)]" role="alert">{connectionError}</p>}
        <EvmWalletPanel />
      </CardContent>
    </Card>
  );
}

function EvmWalletPanel() {
  const evm = useEvmWalletConnection();
  const connection = evm.connection;
  const [lookupAddress, setLookupAddress] = useState("");
  const [lookupChain, setLookupChain] = useState("eip155:1");
  const tokenRead = useMutation({
    mutationFn: () => api.get<EvmTokenRead>(
      `/api/v1/markets/evm-token-info?chainReference=${encodeURIComponent(lookupChain)}&address=${encodeURIComponent(lookupAddress.trim())}`,
    ),
    onError: (error) => toast.apiError("EVM token read unavailable", error),
  });

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-[var(--fs-border)] bg-surface-2 p-3" aria-labelledby="fs-evm-wallet-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="fs-evm-wallet-heading" className="text-xs font-semibold text-ink">Ethereum · EIP-1193</h3>
        <div className="flex items-center gap-2">
          <Badge tone={connection ? connection.network ? "success" : "warning" : "neutral"} dot>
            {connection ? connection.network ? "CONNECTED" : "UNSUPPORTED NETWORK" : "DISCONNECTED"}
          </Badge>
          <Button size="sm" variant="ghost" onClick={evm.refreshDiscovery}>Refresh providers</Button>
        </div>
      </div>

      {!connection && !evm.discoveryChecked && <LoadingState rows={1} label="Discovering EVM wallets" />}
      {!connection && evm.discoveryChecked && evm.wallets.length === 0 && (
        <DegradedState
          provider="EIP-6963 / EIP-1193"
          message="No EVM wallet provider was detected. Solana and non-wallet research remain available."
        />
      )}

      {connection ? (
        <div className="flex flex-col gap-3" aria-live="polite">
          <div className="rounded-md border border-[var(--fs-border)] bg-bg px-3 py-2">
            <div className="text-2xs text-ink-muted">{connection.wallet.name}{connection.wallet.rdns ? ` · ${connection.wallet.rdns}` : ""}</div>
            <div className="fs-data mt-1 text-2xs text-ink-faint">
              {connection.network?.label ?? `Unsupported chain (${connection.rawChainId})`}
            </div>
          </div>
          {connection.accounts.length > 1 && (
            <Field id="fs-evm-account" label="Authorized account">
              {(props) => (
                <select
                  {...props}
                  value={connection.selectedAddress ?? ""}
                  onChange={(event) => evm.selectAccount(event.target.value)}
                  className="w-full rounded-md border border-[var(--fs-border)] bg-bg px-3 py-2 text-xs text-ink outline-none focus-visible:ring-2 focus-visible:ring-[var(--fs-focus)]"
                >
                  <option value="" disabled>Select an account</option>
                  {connection.accounts.map((address) => <option key={address} value={address}>{shortHash(address)}</option>)}
                </select>
              )}
            </Field>
          )}
          {connection.selectedAddress ? (
            <div className="rounded-md border border-[var(--fs-border)] bg-bg px-3 py-2">
              <div className="fs-label">Selected account</div>
              <code className="fs-data mt-1 block break-all text-2xs text-ink">{connection.selectedAddress}</code>
            </div>
          ) : (
            <p className="rounded-md border border-[var(--fs-warning-border)] bg-[var(--fs-warning-bg)] px-3 py-2 text-2xs text-[var(--fs-warning-fg)]" role="status">
              Select an authorized account before using account-specific research features.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {SUPPORTED_EVM_NETWORKS.filter((network) => network.reference !== connection.network?.reference).map((network) => (
              <Button key={network.reference} size="sm" variant="outline" onClick={() => void evm.switchNetwork(network)}>
                Switch to {network.label}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={evm.disconnect}>Disconnect this app</Button>
          </div>
        </div>
      ) : evm.wallets.length > 0 ? (
        <div className="flex flex-wrap gap-2" aria-live="polite">
          {evm.wallets.map((wallet) => (
            <Button
              key={wallet.id}
              size="sm"
              variant="outline"
              loading={evm.connectingWalletId === wallet.id}
              loadingLabel="Connecting"
              onClick={() => void evm.connect(wallet)}
            >
              Connect {wallet.name}
            </Button>
          ))}
        </div>
      ) : null}

      {evm.error && <p className="text-2xs text-[var(--fs-danger-fg)]" role="alert">{evm.error}</p>}
      <p className="text-2xs leading-relaxed text-ink-faint">No EVM transaction, contract write, or wallet-signature request is made by this connection panel.</p>

      <div className="border-t border-[var(--fs-border)] pt-3">
        <h4 className="text-xs font-semibold text-ink">Read ERC-20 metadata</h4>
        <p className="mt-1 text-2xs text-ink-muted">Read-only RPC call for a token contract on an allowlisted network; connection is not required.</p>
        <form
          className="mt-3 grid gap-2 sm:grid-cols-[1fr_1.5fr_auto] sm:items-end"
          aria-label="Read EVM token metadata"
          onSubmit={(event) => { event.preventDefault(); tokenRead.mutate(); }}
        >
          <Field id="evm-token-chain" label="EVM network">
            {(props) => (
              <select
                {...props}
                value={lookupChain}
                onChange={(event) => setLookupChain(event.target.value)}
                className="w-full rounded-md border border-[var(--fs-border)] bg-bg px-3 py-2 text-xs text-ink outline-none focus-visible:ring-2 focus-visible:ring-[var(--fs-focus)]"
              >
                {SUPPORTED_EVM_NETWORKS.map((network) => <option key={network.reference} value={network.reference}>{network.label}</option>)}
              </select>
            )}
          </Field>
          <Field id="evm-token-address" label="Token contract address">
            {(props) => <Input {...props} mono value={lookupAddress} onChange={(event) => setLookupAddress(event.target.value)} placeholder="0x…" maxLength={42} />}
          </Field>
          <Button type="submit" size="sm" disabled={lookupAddress.length !== 42} loading={tokenRead.isPending} loadingLabel="Reading">
            Read contract
          </Button>
        </form>
        {tokenRead.data && (
          <div className="mt-3 rounded-md border border-[var(--fs-border)] bg-bg p-3" aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge tone={tokenRead.data.contractStatus === "DEPLOYED" ? "info" : "warning"}>
                {tokenRead.data.contractStatus ?? "UNKNOWN CONTRACT"}
              </Badge>
              <span className="fs-data text-2xs text-ink-faint">{tokenRead.data.providerId} · block {tokenRead.data.blockNumber ?? "unavailable"}</span>
            </div>
            <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
              {(["name", "symbol", "decimals", "totalSupply"] as const).map((field) => (
                <div key={field}>
                  <dt className="fs-label">{field === "totalSupply" ? "Total supply (raw)" : field}</dt>
                  <dd className="fs-data mt-0.5 break-all text-ink">
                    {tokenRead.data[field] ?? `Unavailable · ${tokenRead.data.fieldStatus?.[field] ?? "UNKNOWN"}`}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="fs-data mt-2 text-2xs text-ink-faint">Observed {tokenRead.data.observedAt ? new Date(tokenRead.data.observedAt).toLocaleString() : "time unavailable"}</p>
            <ul className="mt-2 list-disc pl-4 text-2xs leading-relaxed text-ink-faint">
              {(tokenRead.data.limitations ?? ["Read-only ERC-20 interface data does not verify project association or safety."]).map((limitation) => <li key={limitation}>{limitation}</li>)}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
