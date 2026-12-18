"use client";

// Wallet Standard integration (@wallet-standard/app) — detects installed
// Wallet Standard wallets honestly. No wallets in the preview environment →
// explicit "no wallets detected" state. Wallet names/claims are data from
// the wallets themselves; the platform never fabricates wallet availability.

import { useEffect, useState } from "react";
import type { Wallet } from "@wallet-standard/base";

export interface WalletAvailability {
  wallets: readonly Wallet[];
  checked: boolean;
}

export function useWalletAvailability(): WalletAvailability {
  const [state, setState] = useState<WalletAvailability>({ wallets: [], checked: false });
  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    (async () => {
      try {
        const { getWallets } = await import("@wallet-standard/app");
        const walletsApi = getWallets();
        const update = () => {
          // Wallets is a registry class — use .get(); it has no Array methods.
          if (!cancelled) setState({ wallets: walletsApi.get(), checked: true });
        };
        update();
        const offRegister = walletsApi.on("register", update);
        const offUnregister = walletsApi.on("unregister", update);
        cleanup = () => {
          offRegister();
          offUnregister();
        };
      } catch {
        if (!cancelled) setState({ wallets: [], checked: true });
      }
    })();
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);
  return state;
}
// Real wallet connection + signing via Wallet Standard features.
// Returns the connected account address; throws if the wallet lacks the feature.
export async function connectWallet(wallet: Wallet): Promise<string> {
  const accounts = await connectWalletAccounts(wallet);
  if (accounts.length !== 1) throw new Error("Wallet returned multiple accounts; select an account before continuing.");
  return accounts[0].address;
}

interface SignTransactionFeature {
  signTransaction: (input: {
    account?: WalletAccountLike;
    transaction: Uint8Array;
  }) => Promise<
    | readonly { signedTransaction: Uint8Array }[]
    | { signedTransaction: Uint8Array }
  >;
}

export async function signTransactionWithWallet(
  wallet: Wallet,
  transaction: Uint8Array,
  account?: WalletAccountLike,
): Promise<Uint8Array> {
  const feature = (wallet.features as Record<string, unknown>)["solana:signTransaction"] as SignTransactionFeature | undefined;
  if (!feature?.signTransaction) throw new Error("Wallet does not support solana:signTransaction");
  const result = await feature.signTransaction(account ? { account, transaction } : { transaction });
  const output = Array.isArray(result) ? result[0] : result;
  if (!output?.signedTransaction) throw new Error("Wallet did not return a signed transaction");
  return output.signedTransaction;
}

export function hasConnectFeature(wallet: Wallet): boolean {
  return !!wallet.features?.["standard:connect"];
}

export function hasSignFeature(wallet: Wallet): boolean {
  return !!wallet.features?.["solana:signTransaction"];
}

export interface WalletAccountLike {
  address: string;
  publicKey?: Uint8Array;
  chains?: readonly string[];
  features?: readonly string[];
}

interface ConnectFeature {
  connect: (input?: { silent?: boolean }) => Promise<{ accounts: readonly WalletAccountLike[] }>;
}

interface DisconnectFeature {
  disconnect: () => Promise<void>;
}

interface StandardWalletChange {
  accounts?: readonly WalletAccountLike[];
  chains?: readonly string[];
  features?: Record<string, unknown>;
}

interface StandardEventsFeature {
  on: (event: "change", listener: (change: StandardWalletChange) => void) => () => void;
}

export async function connectWalletAccounts(wallet: Wallet): Promise<readonly WalletAccountLike[]> {
  const feature = (wallet.features as Record<string, unknown>)["standard:connect"] as ConnectFeature | undefined;
  if (!feature?.connect) throw new Error("Wallet does not support standard:connect");
  const result = await feature.connect();
  const accounts = result.accounts?.filter((account) => typeof account.address === "string" && account.address.length > 0) ?? [];
  if (accounts.length === 0) throw new Error("Wallet returned no account");
  return accounts;
}

export async function disconnectWallet(wallet: Wallet): Promise<boolean> {
  const feature = (wallet.features as Record<string, unknown>)["standard:disconnect"] as DisconnectFeature | undefined;
  if (!feature?.disconnect) return false;
  await feature.disconnect();
  return true;
}

export function subscribeWalletAccountChanges(
  wallet: Wallet,
  listener: (change: StandardWalletChange) => void,
): (() => void) | null {
  const feature = (wallet.features as Record<string, unknown>)["standard:events"] as StandardEventsFeature | undefined;
  if (!feature?.on) return null;
  return feature.on("change", listener);
}

interface SignMessageFeature {
  signMessage: (
    input: { account?: WalletAccountLike; message: Uint8Array },
  ) => Promise<readonly { signature: Uint8Array; signedMessage: Uint8Array }[]>;
}

/** Connects and returns both the address and the account object the wallet
 *  expects for `solana:signMessage` / `solana:signTransaction` inputs. */
export async function connectWalletAccount(
  wallet: Wallet,
): Promise<{ address: string; account: WalletAccountLike }> {
  const accounts = await connectWalletAccounts(wallet);
  if (accounts.length !== 1) throw new Error("Wallet returned multiple accounts; select an account before signing.");
  const account = accounts[0];
  return { address: account.address, account };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export { bytesToBase64 };

interface OffchainMessageFeature {
  supportedMessageVersions?: readonly number[];
  signOffchainMessage: (input: {
    messageVersion: number;
    account?: WalletAccountLike;
    message: string;
    requiredSigners?: readonly WalletAccountLike[];
  }) => Promise<
    | readonly { signature: Uint8Array; signedOffchainMessage: Uint8Array }[]
    | { signature: Uint8Array; signedOffchainMessage: Uint8Array }
  >;
}

export function hasOffchainMessageFeature(wallet: Wallet): boolean {
  const feature = (wallet.features as Record<string, unknown>)["solana:signOffchainMessage"] as
    | OffchainMessageFeature
    | undefined;
  if (!feature?.signOffchainMessage) return false;
  return !feature.supportedMessageVersions || feature.supportedMessageVersions.includes(1);
}

/**
 * Signs the exact bytes of a server-issued SIWS challenge. Prefers
 * `solana:signOffchainMessage` v1 (hardware wallets can display and sign it),
 * falling back to raw `solana:signMessage`. Returns base64 signature and
 * signed bytes so the server can verify the content it issued.
 */
export async function signSiwsChallenge(
  wallet: Wallet,
  message: string,
  connected?: WalletAccountLike,
): Promise<{ address: string; signature: string; signedMessage: string }> {
  const { address, account } = connected
    ? { address: connected.address, account: connected }
    : await connectWalletAccount(wallet);

  const offchain = (wallet.features as Record<string, unknown>)["solana:signOffchainMessage"] as
    | OffchainMessageFeature
    | undefined;
  if (hasOffchainMessageFeature(wallet) && offchain) {
    try {
      const result = await offchain.signOffchainMessage({
        messageVersion: 1,
        account,
        message,
        requiredSigners: [account],
      });
      const output = Array.isArray(result) ? result[0] : result;
      if (output?.signature && output?.signedOffchainMessage) {
        return {
          address,
          signature: bytesToBase64(output.signature),
          signedMessage: bytesToBase64(output.signedOffchainMessage),
        };
      }
    } catch {
      // Fall through to raw signing; a wallet can advertise a feature it
      // cannot complete for a particular account.
    }
  }

  const feature = (wallet.features as Record<string, unknown>)["solana:signMessage"] as SignMessageFeature | undefined;
  if (!feature?.signMessage) throw new Error("Wallet does not support solana:signMessage");
  const outputs = await feature.signMessage({
    account,
    message: new TextEncoder().encode(message),
  });
  const output = outputs?.[0];
  if (!output?.signature) throw new Error("Wallet did not return a signature");
  return {
    address,
    signature: bytesToBase64(output.signature),
    // Some wallets omit signedMessage; the server verifies against its own
    // stored challenge in that case.
    signedMessage: output.signedMessage ? bytesToBase64(output.signedMessage) : "",
  };
}

export function hasSignMessageFeature(wallet: Wallet): boolean {
  return !!wallet.features?.["solana:signMessage"];
}

// Trading execution is gated server-side by the release-gate system
// (/api/v1/trading/gates) — the server is the single source of truth.
// This constant only mirrors the default posture for pre-hydration UI.
export const TRADING_GATE = {
  enabled: false,
  note: "Execution disabled pending product, jurisdiction, provider and security review.",
};
