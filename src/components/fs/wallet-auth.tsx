"use client";

// Solana wallet sign-in and wallet linking (SIWS).
//
// The server issues a single-use challenge for the connected address; the
// wallet signs those exact bytes; the server verifies Ed25519 locally and
// either starts a session (already-linked wallet) or links the wallet to the
// signed-in account. No transaction, no RPC call, no fee.

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, toast } from "@/components/fs";
import { api, ApiClientError, type AccountState } from "@/lib/client/api";
import {
  connectWalletAccount,
  hasSignMessageFeature,
  signSiwsChallenge,
  useWalletAvailability,
} from "@/lib/client/wallet";
import type { Wallet } from "@wallet-standard/base";

interface ChallengeResponse {
  nonce: string;
  message: string;
  expiresAt: string;
}

interface LinkedWalletRow {
  id: string;
  address: string;
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

interface ProveResult {
  mfaRequired: boolean;
  mfaChallenge: string | null;
}

async function proveWallet(wallet: Wallet): Promise<ProveResult> {
  if (!hasSignMessageFeature(wallet)) {
    throw new Error(`${wallet.name} does not support message signing (solana:signMessage).`);
  }
  const { address, account } = await connectWalletAccount(wallet);
  const challenge = await api.post<ChallengeResponse>("/api/v1/auth/wallet-challenge", { address });
  const signed = await signSiwsChallenge(wallet, challenge.message, account);
  const verified = await api.post<{ mfaRequired?: boolean; mfaChallenge?: string | null }>(
    "/api/v1/auth/wallet-verify",
    {
      nonce: challenge.nonce,
      address,
      signature: signed.signature,
      ...(signed.signedMessage ? { signedMessage: signed.signedMessage } : {}),
    },
  );
  return { mfaRequired: !!verified.mfaRequired, mfaChallenge: verified.mfaChallenge ?? null };
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) return err.message;
  if (err instanceof Error) return err.message;
  return "Wallet sign-in failed.";
}

/** Sign-in panel for /auth. Only lists wallets the browser actually exposes. */
export function WalletSignInPanel({ onAuthenticated }: { onAuthenticated: (account: AccountState) => void }) {
  const { wallets, checked } = useWalletAvailability();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [mfaChallenge, setMfaChallenge] = React.useState<string | null>(null);
  const [mfaCode, setMfaCode] = React.useState("");
  const [mfaBusy, setMfaBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const signIn = async (wallet: Wallet) => {
    setBusy(wallet.name);
    setError(null);
    try {
      const result = await proveWallet(wallet);
      if (result.mfaRequired && result.mfaChallenge) {
        setMfaChallenge(result.mfaChallenge);
        setMfaCode("");
        return;
      }
      const account = await api.get<AccountState>("/api/v1/account");
      toast.success("Signed in with wallet");
      onAuthenticated(account);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const verifyMfa = async () => {
    if (!mfaChallenge) return;
    setMfaBusy(true);
    setError(null);
    try {
      await api.post("/api/v1/auth/mfa-verify", { challenge: mfaChallenge, code: mfaCode.trim() });
      const account = await api.get<AccountState>("/api/v1/account");
      toast.success("Signed in with wallet");
      setMfaChallenge(null);
      onAuthenticated(account);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setMfaBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-2xs text-ink-faint">
        <span className="h-px flex-1 bg-[var(--fs-border)]" />
        or sign in with a wallet
        <span className="h-px flex-1 bg-[var(--fs-border)]" />
      </div>
      {!checked && <p className="text-2xs text-ink-faint">Checking for installed wallets…</p>}
      {checked && wallets.length === 0 && (
        <p className="text-2xs leading-relaxed text-ink-faint">
          No Wallet Standard wallets detected in this browser. Wallet sign-in is available for wallets
          already linked from Settings → Security.
        </p>
      )}
      {mfaChallenge && (
        <div className="flex flex-col gap-2 rounded-md border border-[var(--fs-border)] p-3">
          <p className="text-2xs leading-relaxed text-ink-muted">
            Two-factor authentication is enabled. Enter the six-digit authenticator code to finish
            signing in — the wallet proves the address, the code proves the second factor.
          </p>
          <Input
            aria-label="Authenticator code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={mfaCode}
            onChange={(e) => setMfaCode(e.target.value)}
            placeholder="123456"
          />
          <Button
            type="button"
            className="w-full"
            loading={mfaBusy}
            loadingLabel="Verifying"
            disabled={!/^\d{6,8}$/.test(mfaCode.trim())}
            onClick={verifyMfa}
          >
            Verify and sign in
          </Button>
        </div>
      )}
      {wallets.map((wallet) => (
        <Button
          key={wallet.name}
          type="button"
          variant="outline"
          className="w-full"
          loading={busy === wallet.name}
          loadingLabel="Waiting for wallet"
          disabled={!!mfaChallenge || (busy !== null && busy !== wallet.name)}
          onClick={() => signIn(wallet)}
        >
          {wallet.name}
        </Button>
      ))}
      {error && (
        <p role="alert" className="rounded-md border border-[var(--fs-danger-border)] bg-[var(--fs-danger-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--fs-danger-fg)]">
          {error}
        </p>
      )}
      <p className="text-2xs leading-relaxed text-ink-faint">
        A wallet must be linked to an account before it can sign in. Register or sign in with email
        first, then link it under Settings → Security.
      </p>
    </div>
  );
}

/** Settings card: linked wallets, link-new-wallet and unlink. */
export function WalletLinkCard() {
  const qc = useQueryClient();
  const { wallets: available, checked } = useWalletAvailability();
  const [busy, setBusy] = React.useState<string | null>(null);

  const linked = useQuery({
    queryKey: ["account-wallets"],
    queryFn: () => api.get<{ wallets: LinkedWalletRow[] }>("/api/v1/account/wallets"),
  });

  const unlink = useMutation({
    mutationFn: (id: string) => api.del<{ unlinked: boolean }>("/api/v1/account/wallets", { id }),
    onSuccess: () => {
      toast.success("Wallet unlinked");
      qc.invalidateQueries({ queryKey: ["account-wallets"] });
    },
    onError: (e) => toast.apiError("Wallet not unlinked", e),
  });

  const link = async (wallet: Wallet) => {
    setBusy(wallet.name);
    try {
      await proveWallet(wallet);
      toast.success(`${wallet.name} linked`);
      qc.invalidateQueries({ queryKey: ["account-wallets"] });
    } catch (err) {
      toast.error("Wallet not linked", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="mt-3">
      <CardHeader>
        <CardTitle className="text-sm">Solana wallets</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-2xs leading-relaxed text-ink-muted">
          Linking proves you control the address by signing a one-time message. It submits no
          transaction and costs no fee. A linked wallet can sign in from the login screen; your
          password still recovers the account.
        </p>

        {linked.isLoading && <p className="text-2xs text-ink-faint">Loading linked wallets…</p>}
        {linked.isError && <p className="text-2xs text-[var(--fs-danger-fg)]">Could not load linked wallets.</p>}
        {linked.data?.wallets.length === 0 && (
          <p className="text-2xs text-ink-faint">No wallets linked yet.</p>
        )}
        {linked.data?.wallets.map((wallet) => (
          <div key={wallet.id} className="flex items-center justify-between gap-3 rounded-md border border-[var(--fs-border)] px-3 py-2">
            <div className="min-w-0">
              <div className="fs-data truncate text-xs text-ink" title={wallet.address}>
                {shortAddress(wallet.address)}
              </div>
              <div className="text-2xs text-ink-faint">
                linked {new Date(wallet.createdAt).toLocaleDateString()}
                {wallet.lastUsedAt ? ` · last used ${new Date(wallet.lastUsedAt).toLocaleDateString()}` : ""}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone="success" dot>
                verified
              </Badge>
              <Button
                size="sm"
                variant="ghost"
                loading={unlink.isPending && unlink.variables === wallet.id}
                onClick={() => unlink.mutate(wallet.id)}
              >
                Unlink
              </Button>
            </div>
          </div>
        ))}

        <div className="flex flex-col gap-2">
          {!checked && <p className="text-2xs text-ink-faint">Checking for installed wallets…</p>}
          {checked && available.length === 0 && (
            <p className="text-2xs text-ink-faint">
              No Wallet Standard wallets detected in this browser.
            </p>
          )}
          {available.map((wallet) => (
            <Button
              key={wallet.name}
              size="sm"
              variant="outline"
              className="justify-start"
              loading={busy === wallet.name}
              loadingLabel="Waiting for wallet"
              disabled={busy !== null && busy !== wallet.name}
              onClick={() => link(wallet)}
            >
              Link {wallet.name}
            </Button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
