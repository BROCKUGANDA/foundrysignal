// Solana adapter — real onchain reads via @solana/kit.
// Default RPC: public api.mainnet-beta.solana.com (measured healthy 2026-11-15).
// HELIUS_API_KEY enables an indexed provider (not configured here → honest
// UNAVAILABLE state for the indexed provider; public-RPC reads still operate).

import { createSolanaRpc, address, type Address, type Rpc, type SolanaRpcApi } from "@solana/kit";
import { ProviderError, ProviderHealthState, RateLimitState, breakerAllows, breakerRecordSuccess, breakerRecordFailure } from "./framework";

export interface MintInfo {
  mint: string;
  decimals: number | null;
  supply: string | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  isInitialized: boolean;
  extensions: string[];
  program: "SPL_TOKEN" | "TOKEN_2022";
  slot: string;
}

export interface AccountObservation {
  address: string;
  lamports: string;
  owner: string | null;
  executable: boolean;
  dataLength: number;
  slot: string;
}

function validateMint(mint: string): Address {
  try {
    return address(mint);
  } catch {
    throw new ProviderError("PERMANENT", `Malformed Solana address: ${mint}`, false);
  }
}

const FALLBACK_RPC = "https://api.mainnet-beta.solana.com";

// Canonical program ids (the ONLY reliable identity of a token program).
export const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export function tokenProgramForOwner(ownerProgram: string): MintInfo["program"] {
  if (ownerProgram === TOKEN_2022_PROGRAM) return "TOKEN_2022";
  if (ownerProgram === SPL_TOKEN_PROGRAM) return "SPL_TOKEN";
  throw new ProviderError("PERMANENT", "Mint account is owned by an unsupported token program", false);
}

// Token-2022 mint extension ids (TLV type) we decode and flag. Values from the
// ExtensionType enum at https://solana.com/developers/docs/tokens/extensions.
const MINT_EXTENSIONS: Record<number, string> = {
  1: "TRANSFER_FEE_CONFIG",
  2: "TRANSFER_FEE_AMOUNT",
  4: "MINT_CLOSE_AUTHORITY",
  6: "CONFIDENTIAL_TRANSFER_MINT",
  7: "TRANSFER_HOOK",
  8: "INTEREST_BEARING_CONFIG",
  9: "CPI_GUARD",
  10: "NON_TRANSFERABLE",
  11: "PERMANENT_DELEGATE",
  12: "PERMANENT_DELEGATE",
  14: "METADATA_POINTER",
  16: "GROUP_POINTER",
  20: "REQUIRED_MEMO_TRANSFER",
  25: "PAUSABLE",
  27: "DEFAULT_ACCOUNT_STATE",
  30: "CONFIDENTIAL_TRANSFER_FEE",
};

/**
 * Parses the Token-2022 TLV extension list of a mint: after the 82-byte base
 * state there is an account-type byte, then repeated (u16 type, u16 length,
 * data) entries until a 0 type or the end of the buffer.
 */
export function parseMintExtensions(bytes: Uint8Array): string[] {
  const found: string[] = [];
  if (bytes.length <= 83) return found;
  let offset = 83; // 82 base + 1 account type
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (offset + 4 <= bytes.length) {
    const extType = dv.getUint16(offset, true);
    const extLen = dv.getUint16(offset + 2, true);
    // A zero type is padding; a header whose data runs past the buffer is a
    // truncated/corrupt TLV region and is not trusted as an extension.
    if (extType === 0 || offset + 4 + extLen > bytes.length) break;
    found.push(MINT_EXTENSIONS[extType] ?? `EXTENSION_${extType}`);
    offset += 4 + extLen;
  }
  return found;
}

/** Host-only label for a Solana RPC endpoint; never persist credentials/paths. */
export function rpcHostLabel(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    return url.host || "solana-rpc";
  } catch {
    return "solana-rpc";
  }
}

export class SolanaAdapter {
  private clients: Array<{ endpoint: string; rpc: Rpc<SolanaRpcApi> }>;
  private endpoint: string;
  private heliusConfigured: boolean;

  constructor(opts?: { endpoint?: string; fallbackEndpoint?: string; heliusApiKey?: string }) {
    const explicitEndpoint = opts?.endpoint?.trim();
    this.endpoint = explicitEndpoint || process.env.SOLANA_RPC_URL || FALLBACK_RPC;
    const fallback =
      opts?.fallbackEndpoint ??
      (explicitEndpoint ? "" : process.env.SOLANA_RPC_FALLBACK_URL ?? "");
    this.heliusConfigured = !!(opts?.heliusApiKey ?? process.env.HELIUS_API_KEY);
    this.clients = [{ endpoint: this.endpoint, rpc: createSolanaRpc(this.endpoint) }];
    if (fallback.trim() && fallback.trim() !== this.endpoint) {
      this.clients.push({ endpoint: fallback.trim(), rpc: createSolanaRpc(fallback.trim()) });
    }
  }

  /**
   * Tries each configured endpoint in order and returns the first success.
   * A provider outage therefore degrades latency, not correctness. Errors from
   * the last endpoint are rethrown as-is so callers keep their existing
   * classification.
   */
  private async call<T>(fn: (rpc: Rpc<SolanaRpcApi>) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (const client of this.clients) {
      try {
        return await fn(client.rpc);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  }

  get indexedProviderConfigured(): boolean {
    return this.heliusConfigured;
  }

  get rpcEndpoint(): string {
    return this.endpoint;
  }

  async getHealth(): Promise<ProviderHealthState> {
    try {
      const health = await this.call((rpc) => rpc.getHealth().send());
      return health === "ok" ? "HEALTHY" : "DEGRADED";
    } catch {
      return "DEGRADED";
    }
  }

  async getRateLimitState(): Promise<RateLimitState> {
    return { limit: null, remaining: null, resetAt: null, source: "CONFIG" };
  }

  async getSlot(): Promise<string> {
    // Same breaker contract as createBaseProvider.fetch: refuse fast when
    // open, record failures so a slow/dead RPC trips the breaker. Adapter
    // contract unchanged (still throws on failure; call sites use .catch).
    if (!breakerAllows("solana-rpc")) {
      throw new ProviderError("NETWORK", "Circuit breaker open for solana-rpc", true);
    }
    try {
      const slot = await this.call((rpc) => rpc.getSlot().send());
      breakerRecordSuccess("solana-rpc");
      return String(slot);
    } catch (err) {
      breakerRecordFailure("solana-rpc");
      throw err;
    }
  }

  /**
   * Reads and decodes an SPL Token / Token-2022 mint account.
   * Every call returns the slot observed, preserving provenance.
   */
  async getMintInfo(mint: string): Promise<MintInfo> {
    const addr = validateMint(mint);
    let res;
    try {
      res = await this.call((rpc) =>
        rpc.getAccountInfo(addr, { encoding: "base64" }).send(),
      );
    } catch (err) {
      throw new ProviderError("NETWORK", `RPC error: ${String(err)}`);
    }

    const { value, context } = res;
    const slot = String(context.slot);
    if (!value) {
      throw new ProviderError("PERMANENT", "Account does not exist", false);
    }
    const ownerProgram = String(value.owner);
    const program = tokenProgramForOwner(ownerProgram);

    // base64 payload from kit: { data: [base64, 'base64'] }
    const dataField = value.data as unknown;
    let bytes: Uint8Array;
    if (Array.isArray(dataField) && typeof dataField[0] === "string") {
      bytes = Uint8Array.from(Buffer.from(dataField[0], "base64"));
    } else {
      throw new ProviderError("INVALID_RESPONSE", "Unexpected account data encoding", false);
    }

    if (bytes.length < 82) {
      throw new ProviderError("INVALID_RESPONSE", "Account too short to be a mint", false);
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const mintAuthorityOpt = dv.getUint32(0, true);
    // Authority pubkeys are 32 raw bytes → base58 string via kit's base58 decoder
    // (getBase58Decoder().decode(bytes): bytes → string; the encoder goes the other way).
    const { getBase58Decoder } = await import("@solana/kit");
    const b58 = getBase58Decoder();
    const mintAuthorityB58 =
      mintAuthorityOpt === 1 ? b58.decode(bytes.slice(4, 36)) : null;
    const supplyBytes = bytes.slice(36, 44);
    let supply = 0n;
    for (let i = 0; i < 8; i++) supply = BigInt(supply) + BigInt(supplyBytes[i]) * (1n << BigInt(8 * i));
    const decimals = bytes[44];
    const isInitialized = bytes[45] === 1;
    const freezeAuthorityOpt = dv.getUint32(46, true);
    const freezeAuthorityB58 = freezeAuthorityOpt === 1 ? b58.decode(bytes.slice(50, 82)) : null;

    // Token-2022 extensions decoded from the TLV region after byte 82.
    // Permanent delegate and transfer hook are risk-bearing: they can move or
    // block funds regardless of the base mint/freeze authorities.
    const extensions = program === "TOKEN_2022" ? parseMintExtensions(bytes) : [];

    return {
      mint: addr,
      decimals,
      supply: supply.toString(),
      mintAuthority: mintAuthorityB58,
      freezeAuthority: freezeAuthorityB58,
      isInitialized,
      extensions,
      program,
      slot,
    };
  }

  async getAccountObservation(addressStr: string): Promise<AccountObservation> {
    const addr = validateMint(addressStr);
    const res = await this.call((rpc) => rpc.getAccountInfo(addr, { encoding: "base64" }).send());
    const { value, context } = res;
    if (!value) throw new ProviderError("PERMANENT", "Account does not exist", false);
    return {
      address: addr,
      lamports: String(value.lamports),
      owner: String(value.owner),
      executable: Boolean(value.executable),
      dataLength: Array.isArray(value.data) && typeof value.data[0] === "string"
        ? Buffer.from(value.data[0], "base64").length
        : 0,
      slot: String(context.slot),
    };
  }

  /**
   * The 20 largest token accounts for a mint (standard RPC). Ownership of these
   * accounts (pools, exchanges, treasuries) is not resolved here: concentration
   * is an observation, not a judgment.
   */
  async getLargestTokenAccounts(mint: string): Promise<{ accounts: Array<{ address: string; amount: string }>; slot: string }> {
    const addr = validateMint(mint);
    const res = await this.call((rpc) => rpc.getTokenLargestAccounts(addr).send());
    return {
      accounts: res.value.map((a) => ({ address: String(a.address), amount: String(a.amount) })),
      slot: String(res.context.slot),
    };
  }

  /** Bounded recent-signature history for a mint/wallet (read-only). */  async getRecentSignatures(addressStr: string, limit = 10): Promise<Array<{ signature: string; slot: string; blockTime: number | null }>> {
    const addr = validateMint(addressStr);
    const res = await this.call((rpc) => rpc.getSignaturesForAddress(addr, { limit }).send());
    return res.slice(0, limit).map((s) => ({
      signature: String(s.signature),
      slot: String(s.slot),
      blockTime: s.blockTime !== null ? Number(s.blockTime) : null,
    }));
  }

  /**
   * Onchain confirmation status for a submitted signature (read-only).
   * Used by the gated execution surface to resolve UNCERTAIN records.
   */
  async getSignatureStatus(signature: string): Promise<{ confirmed: boolean; slot: string | null; err: unknown }> {
    const res = await this.call((rpc) =>
      rpc
        .getSignatureStatuses([
          signature as Parameters<Rpc<SolanaRpcApi>["getSignatureStatuses"]>[0][0],
        ], { searchTransactionHistory: true })
        .send(),
    );
    const value = res.value?.[0] ?? null;
    return {
      confirmed: value?.confirmationStatus === "confirmed" || value?.confirmationStatus === "finalized",
      slot: value?.slot !== undefined && value?.slot !== null ? String(value.slot) : null,
      err: value?.err ?? null,
    };
  }

  /**
   * Token balance deltas for a landed transaction (read-only), used to check a
   * confirmed swap against the order intent it claims to fulfil. Returns null
   * when the RPC has not indexed the transaction yet.
   */
  async getTransactionTokenBalances(
    signature: string,
  ): Promise<{ pre: TokenBalanceEntry[]; post: TokenBalanceEntry[]; err: unknown } | null> {
    const res = await this.call((rpc) =>
      rpc
        .getTransaction(
          signature as Parameters<Rpc<SolanaRpcApi>["getTransaction"]>[0],
          { encoding: "json", maxSupportedTransactionVersion: 0 },
        )
        .send(),
    );
    if (!res) return null;
    const map = (
      entries: ReadonlyArray<{ mint: string; owner?: string | null; uiTokenAmount: { amount: string } }> | null | undefined,
    ): TokenBalanceEntry[] =>
      (entries ?? []).map((entry) => ({
        mint: entry.mint,
        owner: entry.owner ?? null,
        amount: entry.uiTokenAmount.amount,
      }));
    return {
      pre: map(res.meta?.preTokenBalances ?? []),
      post: map(res.meta?.postTokenBalances ?? []),
      err: res.meta?.err ?? null,
    };
  }
}

export interface TokenBalanceEntry {
  mint: string;
  owner: string | null;
  amount: string;
}

/**
 * Concentration summary of the largest token accounts relative to raw supply.
 * Percentages are basis-point-precise; null when supply is unknown or zero.
 */
export function summarizeHolderDistribution(
  accounts: Array<{ address: string; amount: string }>,
  supplyRaw: string | null,
): {
  topHolders: Array<{ address: string; amount: string; percent: number | null }>;
  top10Percent: number | null;
} {
  let supply = 0n;
  try {
    supply = supplyRaw ? BigInt(supplyRaw) : 0n;
  } catch {
    supply = 0n;
  }
  const percentOf = (raw: string): number | null => {
    if (supply <= 0n) return null;
    try {
      return Number((BigInt(raw) * 10000n) / supply) / 100;
    } catch {
      return null;
    }
  };
  const topHolders = accounts.map((a) => ({ address: a.address, amount: a.amount, percent: percentOf(a.amount) }));
  let top10 = 0n;
  for (const a of accounts.slice(0, 10)) {
    try {
      top10 += BigInt(a.amount);
    } catch {
      // Ignore a malformed amount; the summary stays conservative.
    }
  }
  return { topHolders, top10Percent: supply > 0n ? Number((top10 * 10000n) / supply) / 100 : null };
}

export function isValidSolanaAddress(candidate: string): boolean {
  try {
    address(candidate);
    return true;
  } catch {
    return false;
  }
}
