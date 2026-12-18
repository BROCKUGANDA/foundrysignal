import { describe, expect, test } from "bun:test";
import type { Wallet } from "@wallet-standard/base";
import {
  connectWallet,
  connectWalletAccounts,
  disconnectWallet,
  subscribeWalletAccountChanges,
} from "@/lib/client/wallet";

const account = (address: string) => ({
  address,
  publicKey: new Uint8Array(32),
  chains: ["solana:mainnet"],
  features: ["solana:signMessage"],
});

function makeWallet(features: Record<string, unknown>): Wallet {
  return {
    name: "Test Solana Wallet",
    version: "1.0.0",
    icon: "data:image/svg+xml,test",
    chains: ["solana:mainnet"],
    accounts: [],
    features,
  } as unknown as Wallet;
}

describe("Solana wallet lifecycle helpers", () => {
  test("connects only when called and returns every authorized account", async () => {
    let calls = 0;
    const wallet = makeWallet({
      "standard:connect": {
        version: "1.0.0",
        connect: async () => {
          calls += 1;
          return { accounts: [account("account-a"), account("account-b")] };
        },
      },
    });
    expect(calls).toBe(0);
    const accounts = await connectWalletAccounts(wallet);
    expect(calls).toBe(1);
    expect(accounts.map((item) => item.address)).toEqual(["account-a", "account-b"]);
  });

  test("does not silently choose an account for signing-sensitive legacy callers", async () => {
    const wallet = makeWallet({
      "standard:connect": {
        version: "1.0.0",
        connect: async () => ({ accounts: [account("account-a"), account("account-b")] }),
      },
    });
    await expect(connectWallet(wallet)).rejects.toThrow(/select an account/i);
  });

  test("clears local connection when standard disconnect is unsupported", async () => {
    const wallet = makeWallet({});
    expect(await disconnectWallet(wallet)).toBe(false);
  });

  test("subscribes to standard change events and cleans up the listener", () => {
    let changed = 0;
    let removed = 0;
    const wallet = makeWallet({
      "standard:events": {
        version: "1.0.0",
        on: (_name: string, listener: (event: { accounts?: unknown[] }) => void) => {
          listener({ accounts: [account("account-b")] });
          return () => { removed += 1; };
        },
      },
    });
    const unsubscribe = subscribeWalletAccountChanges(wallet, () => { changed += 1; });
    unsubscribe?.();
    expect(changed).toBe(1);
    expect(removed).toBe(1);
  });
});