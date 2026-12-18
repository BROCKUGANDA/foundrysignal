"use client";

import { useCallback, useEffect, useState } from "react";
import { getAddress } from "viem";

export const SUPPORTED_EVM_NETWORKS = [
  { reference: "eip155:1", chainId: 1, chainHex: "0x1", label: "Ethereum Mainnet" },
  { reference: "eip155:11155111", chainId: 11155111, chainHex: "0xaa36a7", label: "Ethereum Sepolia" },
] as const;

export type SupportedEvmNetwork = (typeof SUPPORTED_EVM_NETWORKS)[number];

export interface Eip1193Request {
  method: string;
  params?: readonly unknown[] | Record<string, unknown>;
}

export interface Eip1193Provider {
  request(args: Eip1193Request): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface EvmWalletOption {
  id: string;
  name: string;
  rdns: string | null;
  provider: Eip1193Provider;
}

export interface EvmWalletConnection {
  wallet: EvmWalletOption;
  accounts: string[];
  selectedAddress: string | null;
  network: SupportedEvmNetwork | null;
  rawChainId: string;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export function getEvmNetworkForChainId(value: unknown): SupportedEvmNetwork | null {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null;
  const raw = String(value);
  if (!/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(raw)) return null;
  try {
    const chainId = BigInt(raw);
    return SUPPORTED_EVM_NETWORKS.find((network) => BigInt(network.chainId) === chainId) ?? null;
  } catch {
    return null;
  }
}

export function normalizeEvmAddress(candidate: string): string {
  if (!/^0x[0-9a-f]{40}$/i.test(candidate)) throw new Error("Invalid EVM address");
  const checksummed = getAddress(candidate);
  const addressBody = candidate.slice(2);
  if (/[a-f]/.test(addressBody) && /[A-F]/.test(addressBody) && candidate !== checksummed) {
    throw new Error("Invalid EIP-55 address checksum");
  }
  return checksummed;
}

export async function connectEvmProvider(provider: Eip1193Provider): Promise<Omit<EvmWalletConnection, "wallet">> {
  const result = await provider.request({ method: "eth_requestAccounts" });
  if (!Array.isArray(result) || result.length === 0 || result.some((account) => typeof account !== "string")) {
    throw new Error("The EVM wallet did not return an authorized account");
  }
  const accounts = [...new Set((result as string[]).map(normalizeEvmAddress))];
  const rawChainId = await provider.request({ method: "eth_chainId" });
  if (typeof rawChainId !== "string") throw new Error("The EVM wallet returned an invalid chain id");
  return {
    accounts,
    selectedAddress: accounts.length === 1 ? accounts[0] : null,
    network: getEvmNetworkForChainId(rawChainId),
    rawChainId,
  };
}

function providerDetail(value: unknown): EvmWalletOption | null {
  if (!value || typeof value !== "object") return null;
  const detail = value as { info?: { uuid?: unknown; name?: unknown; rdns?: unknown }; provider?: unknown };
  const info = detail.info;
  const provider = detail.provider as Eip1193Provider | undefined;
  if (!info || typeof info.uuid !== "string" || info.uuid.length > 64 || typeof info.name !== "string" ||
    typeof provider?.request !== "function") return null;
  return {
    id: info.uuid,
    name: info.name.slice(0, 80),
    rdns: typeof info.rdns === "string" ? info.rdns.slice(0, 120) : null,
    provider,
  };
}

export function useEvmWalletConnection() {
  const [wallets, setWallets] = useState<EvmWalletOption[]>([]);
  const [connection, setConnection] = useState<EvmWalletConnection | null>(null);
  const [discoveryChecked, setDiscoveryChecked] = useState(false);
  const [connectingWalletId, setConnectingWalletId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshDiscovery = useCallback(() => {
    if (typeof window !== "undefined") window.dispatchEvent(new Event("eip6963:requestProvider"));
  }, []);

  useEffect(() => {
    const discovered = new Map<string, EvmWalletOption>();
    let active = true;
    const announce = (event: Event) => {
      const option = providerDetail((event as CustomEvent<unknown>).detail);
      if (!option || !active) return;
      const duplicateId = [...discovered.values()].find((wallet) => wallet.provider === option.provider)?.id;
      if (duplicateId && duplicateId !== option.id) discovered.delete(duplicateId);
      discovered.set(option.id, option);
      setWallets([...discovered.values()]);
    };

    window.addEventListener("eip6963:announceProvider", announce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const timeout = window.setTimeout(() => {
      if (!active) return;
      if (discovered.size === 0 && window.ethereum && typeof window.ethereum.request === "function") {
        discovered.set("legacy-injected-provider", {
          id: "legacy-injected-provider",
          name: "Browser EVM wallet",
          rdns: null,
          provider: window.ethereum,
        });
        setWallets([...discovered.values()]);
      }
      setDiscoveryChecked(true);
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(timeout);
      window.removeEventListener("eip6963:announceProvider", announce);
    };
  }, []);

  const connect = useCallback(async (wallet: EvmWalletOption) => {
    setConnectingWalletId(wallet.id);
    setError(null);
    try {
      const result = await connectEvmProvider(wallet.provider);
      setConnection({ ...result, wallet });
    } catch (cause) {
      setConnection(null);
      setError(cause instanceof Error ? cause.message : "EVM wallet connection was rejected or unavailable.");
    } finally {
      setConnectingWalletId(null);
    }
  }, []);

  const disconnect = useCallback(() => {
    setConnection(null);
    setError(null);
  }, []);

  const selectAccount = useCallback((address: string) => {
    if (connection?.accounts.includes(address)) {
      setConnection((current) => current ? { ...current, selectedAddress: address } : current);
    }
  }, [connection]);

  const switchNetwork = useCallback(async (network: SupportedEvmNetwork) => {
    if (!connection) return;
    setError(null);
    try {
      await connection.wallet.provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: network.chainHex }],
      });
    } catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause ? (cause as { code?: unknown }).code : null;
      setError(code === 4902
        ? `Add ${network.label} in your wallet, then retry the switch.`
        : cause instanceof Error ? cause.message : "The wallet did not switch networks.");
    }
  }, [connection]);

  useEffect(() => {
    if (!connection) return;
    const { provider } = connection.wallet;
    const onAccountsChanged = (...args: unknown[]) => {
      const accounts = args[0];
      if (!Array.isArray(accounts) || typeof accounts[0] !== "string") {
        setConnection(null);
        return;
      }
      try {
        if (accounts.some((account) => typeof account !== "string")) throw new Error("Invalid account list");
        const normalizedAccounts = [...new Set((accounts as string[]).map(normalizeEvmAddress))];
        setConnection((current) => current?.wallet.provider === provider
          ? {
              ...current,
              accounts: normalizedAccounts,
              selectedAddress: current.selectedAddress && normalizedAccounts.includes(current.selectedAddress)
                ? current.selectedAddress
                : normalizedAccounts.length === 1 ? normalizedAccounts[0] : null,
            }
          : current);
      } catch {
        setConnection(null);
        setError("The EVM wallet reported an invalid account address.");
      }
    };
    const onChainChanged = (...args: unknown[]) => {
      const chainId = args[0];
      if (typeof chainId !== "string") {
        setConnection((current) => current?.wallet.provider === provider ? { ...current, network: null, rawChainId: "" } : current);
        return;
      }
      setConnection((current) => current?.wallet.provider === provider
        ? { ...current, network: getEvmNetworkForChainId(chainId), rawChainId: chainId }
        : current);
    };
    const onDisconnect = () => setConnection((current) => current?.wallet.provider === provider ? null : current);

    provider.on?.("accountsChanged", onAccountsChanged);
    provider.on?.("chainChanged", onChainChanged);
    provider.on?.("disconnect", onDisconnect);
    return () => {
      const removeListener = provider.removeListener ?? provider.off;
      removeListener?.call(provider, "accountsChanged", onAccountsChanged);
      removeListener?.call(provider, "chainChanged", onChainChanged);
      removeListener?.call(provider, "disconnect", onDisconnect);
    };
  }, [connection]);

  return { wallets, connection, discoveryChecked, connectingWalletId, error, connect, disconnect, selectAccount, switchNetwork, refreshDiscovery };
}