"use client";

// Practice transfers on devnet/testnet. The server builds an unsigned system
// transfer; the user's wallet signs it; the server submits and reports the
// confirmed outcome. Nothing here can touch mainnet or move real funds.

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, ErrorState, Field, Input, Select, toast } from "@/components/fs";
import { api, ApiClientError } from "@/lib/client/api";
import {
  base64ToBytes,
  bytesToBase64,
  connectWalletAccount,
  signTransactionWithWallet,
  useWalletAvailability,
  type WalletAccountLike,
} from "@/lib/client/wallet";
import type { Wallet } from "@wallet-standard/base";

interface PracticeRow {
  id: string;
  network: string;
  wallet: string;
  destination: string;
  lamports: string;
  status: string;
  signature: string | null;
  createdAt: string;
  explorerUrl: string | null;
  error: string | null;
}

interface PracticeList {
  transfers: PracticeRow[];
  networks: string[];
  maxLamports: string;
}

interface PreparedTransfer {
  id: string;
  network: string;
  wallet: string;
  destination: string;
  lamports: string;
  transaction: string;
  explorerBase: string;
}

interface SubmitResult {
  id: string;
  network: string;
  status: string;
  signature: string | null;
  explorerUrl: string | null;
  error: string | null;
}

function short(value: string): string {
  return value.length > 12 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}

function statusTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "CONFIRMED") return "success";
  if (status === "FAILED" || status === "EXPIRED") return "danger";
  if (status === "SUBMITTED" || status === "UNCERTAIN") return "warning";
  return "neutral";
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) return err.message;
  if (err instanceof Error) return err.message;
  return "Practice transfer failed.";
}

export function PracticeTransactionsCard() {
  const qc = useQueryClient();
  const { wallets, checked } = useWalletAvailability();
  const [wallet, setWallet] = React.useState<Wallet | null>(null);
  const [account, setAccount] = React.useState<WalletAccountLike | null>(null);
  const [network, setNetwork] = React.useState("devnet");
  const [amount, setAmount] = React.useState("0.001");
  const [destination, setDestination] = React.useState("");
  const [last, setLast] = React.useState<SubmitResult | null>(null);
  const [busy, setBusy] = React.useState(false);

  const list = useQuery({
    queryKey: ["practice-transfers"],
    queryFn: () => api.get<PracticeList>("/api/v1/practice/transfers"),
  });

  React.useEffect(() => {
    const networks = list.data?.networks;
    if (networks && networks.length > 0 && !networks.includes(network)) setNetwork(networks[0]);
  }, [list.data?.networks, network]);

  const connect = async (candidate: Wallet) => {
    try {
      const connected = await connectWalletAccount(candidate);
      setWallet(candidate);
      setAccount(connected.account);
      toast.success(`${candidate.name} connected`);
    } catch (err) {
      toast.error("Wallet not connected", { description: errorMessage(err) });
    }
  };

  const run = useMutation({
    mutationFn: async () => {
      if (!wallet || !account) throw new Error("Connect a wallet first.");
      const sol = Number(amount);
      if (!Number.isFinite(sol) || sol <= 0) throw new Error("Enter a positive SOL amount.");
      const lamports = BigInt(Math.round(sol * 1_000_000_000));
      const max = BigInt(list.data?.maxLamports ?? "50000000");
      if (lamports > max) throw new Error(`Practice transfers are capped at ${Number(max) / 1e9} SOL.`);

      const prepared = await api.post<PreparedTransfer>("/api/v1/practice/transfers", {
        network,
        wallet: account.address,
        destination: destination.trim() || undefined,
        lamports: lamports.toString(),
      });
      setBusy(true);
      const signed = await signTransactionWithWallet(wallet, base64ToBytes(prepared.transaction), account);
      const result = await api.post<SubmitResult>("/api/v1/practice/transfers/submit", {
        id: prepared.id,
        signedTransaction: bytesToBase64(signed),
      });
      return result;
    },
    onSuccess: (result) => {
      setLast(result);
      qc.invalidateQueries({ queryKey: ["practice-transfers"] });
      if (result.status === "CONFIRMED") toast.success("Practice transfer confirmed");
      else toast.error("Practice transfer not confirmed", { description: result.error ?? result.status });
    },
    onError: (err) => toast.error("Practice transfer failed", { description: errorMessage(err) }),
    onSettled: () => setBusy(false),
  });

  const networks = list.data?.networks?.length ? list.data.networks : ["devnet", "testnet"];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Practice transactions (devnet / testnet)</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-2xs leading-relaxed text-ink-muted">
          Build, sign and land a real transfer on a test cluster. The server never holds a key and
          mainnet is not available here. Fund the wallet from a faucet first; test SOL has no value.
        </p>

        {!checked && <p className="text-2xs text-ink-faint">Checking for installed wallets…</p>}
        {checked && wallets.length === 0 && (
          <p className="text-2xs text-ink-faint">
            No Wallet Standard wallets detected in this browser. Install a Solana wallet to practise.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {wallets.map((candidate) => (
            <Button
              key={candidate.name}
              size="sm"
              variant={wallet?.name === candidate.name ? "primary" : "outline"}
              onClick={() => connect(candidate)}
            >
              {wallet?.name === candidate.name ? `Connected: ${short(account?.address ?? "")}` : `Connect ${candidate.name}`}
            </Button>
          ))}
        </div>

        <Field id="fs-practice-network" label="Cluster">
          {(props) => (
            <Select
              {...props}
              options={networks.map((value) => ({ value, label: value }))}
              value={network}
              onValueChange={setNetwork}
            />
          )}
        </Field>
        <Field id="fs-practice-amount" label="Amount (SOL)" hint="Capped at 0.05 SOL per practice transfer.">
          {(props) => (
            <Input
              {...props}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          )}
        </Field>
        <Field id="fs-practice-destination" label="Destination (optional)" hint="Defaults to your own wallet (self-transfer).">
          {(props) => (
            <Input
              {...props}
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="Solana address"
            />
          )}
        </Field>

        <div>
          <Button
            size="sm"
            disabled={!account}
            loading={busy || run.isPending}
            loadingLabel="Waiting for wallet"
            onClick={() => run.mutate()}
          >
            Prepare, sign and submit
          </Button>
        </div>

        {last && (
          <div className="rounded-md border border-[var(--fs-border)] px-3 py-2 text-2xs">
            <div className="flex items-center gap-2">
              <Badge tone={statusTone(last.status)} dot>
                {last.status}
              </Badge>
              <span className="fs-data">{last.network}</span>
              {last.explorerUrl && (
                <a href={last.explorerUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                  View on explorer
                </a>
              )}
            </div>
            {last.error && <p className="mt-1 text-[var(--fs-danger-fg)]">{last.error}</p>}
          </div>
        )}

        {list.isLoading && <p className="text-2xs text-ink-faint">Loading history…</p>}
        {list.isError && (
          <ErrorState
            title="Practice history unavailable"
            message={list.error instanceof Error ? list.error.message : "Could not load practice transfer history."}
            onRetry={() => list.refetch()}
          />
        )}
        {list.data && list.data.transfers.length > 0 && (
          <ul className="flex flex-col divide-y divide-[var(--fs-border)]">
            {list.data.transfers.slice(0, 5).map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-2xs">
                <div className="min-w-0">
                  <div className="fs-data text-ink">
                    {row.network} · {Number(row.lamports) / 1e9} SOL
                  </div>
                  <div className="text-ink-faint">
                    {new Date(row.createdAt).toLocaleString()} · {short(row.destination)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={statusTone(row.status)} size="sm" dot>
                    {row.status}
                  </Badge>
                  {row.explorerUrl && (
                    <a href={row.explorerUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                      explorer
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
