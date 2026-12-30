"use client";

// Onchain attestations (Solana evidence registry). The server builds the
// unsigned `attest` instruction; the user's wallet signs it; the server submits
// and reports the confirmed outcome. Nothing is attested without the wallet.

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  Field,
  Input,
  Select,
  toast,
} from "@/components/fs";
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

interface AttestationConfig {
  configured: boolean;
  network: string;
  programId: string | null;
  rpcHost: string;
  missingEnv: string[];
}

interface AttestationRow {
  id: string;
  chain: string;
  network: string;
  wallet: string;
  digest: string;
  kind: number;
  status: string;
  signature: string | null;
  revocationStatus: string | null;
  revocationSignature: string | null;
  revokedAt: string | null;
  createdAt: string;
  explorerUrl: string | null;
  error: string | null;
}

interface AttestationList {
  attestations: AttestationRow[];
  config: AttestationConfig;
  kinds: string[];
}

interface PreparedAttestation {
  id: string;
  network: string;
  attestationAddress: string;
  transaction: string;
}

interface SubmitResult {
  id: string;
  status: string;
  signature: string | null;
  explorerUrl: string | null;
  error: string | null;
}

const DIGEST_PATTERN = /^(0x)?[0-9a-fA-F]{64}$/;

function short(value: string): string {
  return value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

function statusTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "CONFIRMED") return "success";
  if (status === "FAILED" || status === "EXPIRED" || status === "REVOKED") return "danger";
  if (status === "SUBMITTED" || status === "UNCERTAIN") return "warning";
  return "neutral";
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) return err.message;
  if (err instanceof Error) return err.message;
  return "Attestation failed.";
}

export function AttestationsCard() {
  const qc = useQueryClient();
  const { wallets, checked } = useWalletAvailability();
  const [wallet, setWallet] = React.useState<Wallet | null>(null);
  const [account, setAccount] = React.useState<WalletAccountLike | null>(null);
  const [digest, setDigest] = React.useState("");
  const [kind, setKind] = React.useState("0");
  const [uriHash, setUriHash] = React.useState("");
  const [last, setLast] = React.useState<SubmitResult | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [revokeTarget, setRevokeTarget] = React.useState<string | null>(null);
  const [revokeBusy, setRevokeBusy] = React.useState<string | null>(null);

  const list = useQuery({
    queryKey: ["onchain-attestations"],
    queryFn: () => api.get<AttestationList>("/api/v1/onchain/attestations"),
  });
  const config = list.data?.config;
  const kinds = list.data?.kinds ?? ["REPORT", "EVIDENCE", "SCORECARD", "OTHER"];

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
      const trimmed = digest.trim();
      if (!DIGEST_PATTERN.test(trimmed)) throw new Error("Digest must be a 32-byte hex string.");
      if (uriHash.trim() && !DIGEST_PATTERN.test(uriHash.trim())) throw new Error("URI hash must be a 32-byte hex string.");
      const prepared = await api.post<PreparedAttestation>("/api/v1/onchain/attestations", {
        wallet: account.address,
        digest: trimmed,
        kind: Number(kind),
        uriHash: uriHash.trim() || undefined,
      });
      setBusy(true);
      const signed = await signTransactionWithWallet(wallet, base64ToBytes(prepared.transaction), account);
      return api.post<SubmitResult>("/api/v1/onchain/attestations/submit", {
        id: prepared.id,
        signedTransaction: bytesToBase64(signed),
      });
    },
    onSuccess: (result) => {
      setLast(result);
      qc.invalidateQueries({ queryKey: ["onchain-attestations"] });
      if (result.status === "CONFIRMED") toast.success("Attestation confirmed");
      else toast.error("Attestation not confirmed", { description: result.error ?? result.status });
    },
    onError: (err) => toast.error("Attestation failed", { description: errorMessage(err) }),
    onSettled: () => setBusy(false),
  });

  const revoke = async (row: AttestationRow) => {
    if (!wallet || !account) {
      toast.error("Connect the attestation wallet first");
      return;
    }
    if (account.address !== row.wallet) {
      toast.error("Wrong wallet", { description: "Connect the wallet that created this attestation." });
      return;
    }
    setRevokeBusy(row.id);
    try {
      const prepared = await api.post<PreparedAttestation & { network: string; attestationAddress: string }>(
        `/api/v1/onchain/attestations/${row.id}/revoke`,
        { wallet: account.address },
      );
      const signed = await signTransactionWithWallet(wallet, base64ToBytes(prepared.transaction), account);
      const result = await api.post<SubmitResult>(`/api/v1/onchain/attestations/${row.id}/revoke/submit`, {
        signedTransaction: bytesToBase64(signed),
      });
      setLast(result);
      setRevokeTarget(null);
      qc.invalidateQueries({ queryKey: ["onchain-attestations"] });
      if (result.status === "CONFIRMED") toast.success("Attestation revoked onchain");
      else toast.error("Revocation not confirmed", { description: result.error ?? result.status });
    } catch (err) {
      toast.error("Revocation failed", { description: errorMessage(err) });
    } finally {
      setRevokeBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Attest a report or evidence digest</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-2xs leading-relaxed text-ink-muted">
          Anchors a digest in the evidence registry. Your wallet signs the instruction; the server never
          holds a key. {config ? `Cluster: ${config.network}.` : ""}
        </p>

        {config && !config.configured && (
          <p className="rounded-md border border-[var(--fs-border)] px-3 py-2 text-2xs text-ink-muted">
            The registry is not configured in this deployment. Required: {config.missingEnv.join(", ")}.
          </p>
        )}

        {!checked && <p className="text-2xs text-ink-faint">Checking for installed wallets…</p>}
        {checked && wallets.length === 0 && (
          <p className="text-2xs text-ink-faint">
            No Wallet Standard wallets detected in this browser. Install a Solana wallet to attest.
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

        <Field id="fs-attestation-digest" label="Digest" hint="32-byte hex (with or without 0x).">
          {(props) => (
            <Input {...props} value={digest} onChange={(e) => setDigest(e.target.value)} placeholder="0x…" />
          )}
        </Field>
        <Field id="fs-attestation-kind" label="Kind">
          {(props) => (
            <Select
              {...props}
              options={kinds.map((label, index) => ({ value: String(index), label }))}
              value={kind}
              onValueChange={setKind}
            />
          )}
        </Field>
        <Field id="fs-attestation-uri" label="URI hash (optional)" hint="32-byte hex hash of the report location.">
          {(props) => (
            <Input {...props} value={uriHash} onChange={(e) => setUriHash(e.target.value)} placeholder="0x…" />
          )}
        </Field>

        <div>
          <Button
            size="sm"
            disabled={!account || !config?.configured}
            loading={busy || run.isPending}
            loadingLabel="Waiting for wallet"
            onClick={() => run.mutate()}
          >
            Prepare, sign and submit
          </Button>
        </div>

        {last && (
          <div className="rounded-md border border-[var(--fs-border)] px-3 py-2 text-2xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={statusTone(last.status)} dot>
                {last.status}
              </Badge>
              {last.signature && <span className="fs-data">{short(last.signature)}</span>}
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
            title="Attestation history unavailable"
            message={list.error instanceof Error ? list.error.message : "Could not load attestation history or configuration."}
            onRetry={() => list.refetch()}
          />
        )}
        {list.data && list.data.attestations.length > 0 && (
          <ul className="flex flex-col divide-y divide-[var(--fs-border)]">
            {list.data.attestations.slice(0, 5).map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-2xs">
                <div className="min-w-0">
                  <div className="fs-data text-ink">
                    {row.chain} · {row.network} · {kinds[row.kind] ?? row.kind}
                  </div>
                  <div className="text-ink-faint">
                    {new Date(row.createdAt).toLocaleString()} · {short(row.digest)}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={statusTone(row.status)} size="sm" dot>
                    {row.status}
                  </Badge>
                  {row.status === "CONFIRMED" && row.revocationStatus !== "CONFIRMED" && (
                    revokeTarget === row.id ? (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setRevokeTarget(null)} disabled={revokeBusy === row.id}>
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          loading={revokeBusy === row.id}
                          loadingLabel="Revoking"
                          onClick={() => void revoke(row)}
                        >
                          Confirm revoke
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setRevokeTarget(row.id)}>
                        Revoke onchain
                      </Button>
                    )
                  )}
                  {row.revokedAt && (
                    <span className="text-2xs text-ink-faint">revoked {new Date(row.revokedAt).toLocaleDateString()}</span>
                  )}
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
