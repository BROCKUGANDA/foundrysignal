// EVM attestation binding: the signed raw transaction must match the record.
// Offline: a local account signs, no RPC is contacted.
import { describe, expect, test } from "bun:test";
import { encodeFunctionData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { EVIDENCE_REGISTRY_ABI, assertEvmAttestationMatches } from "@/lib/evm/registry";

const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const CONTRACT = "0x00000000000000000000000000000000000000aa";
const OTHER_CONTRACT = "0x00000000000000000000000000000000000000bb";
const CHAIN_ID = 8453;
const digest = `0x${"ab".repeat(32)}`;
const uriHash = `0x${"cd".repeat(32)}`;

const record = { wallet: account.address, programId: CONTRACT, digest, kind: 1, uriHash };

function attestData(kind = 1) {
  return encodeFunctionData({
    abi: EVIDENCE_REGISTRY_ABI,
    functionName: "attest",
    args: [digest as `0x${string}`, kind, uriHash as `0x${string}`],
  });
}

async function signed(overrides: { to?: string; data?: `0x${string}`; chainId?: number } = {}) {
  return account.signTransaction({
    to: (overrides.to ?? CONTRACT) as `0x${string}`,
    data: overrides.data ?? attestData(),
    chainId: overrides.chainId ?? CHAIN_ID,
    nonce: 0,
    gas: 100_000n,
    maxFeePerGas: 1_000_000_000n,
    maxPriorityFeePerGas: 1_000_000n,
    type: "eip1559",
  });
}

describe("EVM attestation binding", () => {
  test("accepts exactly the prepared attest call", async () => {
    await expect(assertEvmAttestationMatches(await signed(), record, CHAIN_ID)).resolves.toBeUndefined();
  });

  test("rejects different calldata", async () => {
    await expect(assertEvmAttestationMatches(await signed({ data: attestData(2) }), record, CHAIN_ID)).rejects.toThrow(
      /digest, kind/,
    );
  });

  test("rejects a different registry contract", async () => {
    await expect(assertEvmAttestationMatches(await signed({ to: OTHER_CONTRACT }), record, CHAIN_ID)).rejects.toThrow(
      /evidence registry/,
    );
  });

  test("rejects a different chain id", async () => {
    await expect(assertEvmAttestationMatches(await signed({ chainId: 1 }), record, CHAIN_ID)).rejects.toThrow(
      /different chain/,
    );
  });

  test("rejects a transaction signed by another wallet", async () => {
    await expect(
      assertEvmAttestationMatches(await signed(), { ...record, wallet: OTHER_CONTRACT }, CHAIN_ID),
    ).rejects.toThrow(/prepared wallet/);
  });

  test("rejects bytes that are not a transaction", async () => {
    await expect(assertEvmAttestationMatches("0xdeadbeef", record, CHAIN_ID)).rejects.toThrow(/valid EVM transaction/);
  });
});
