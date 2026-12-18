// Asset classification for token research: canonical stablecoin identity and
// Token-2022 features that matter when reading a tokenized asset.
//
// Stablecoins are recognized by their canonical MAINNET mint address, never by
// symbol or name (tickers are trivially impersonated). Anything not in the
// registry stays a plain TOKEN: the classifier never guesses.
//
// Token-2022 extensions are surfaced as plain-language facts about what the
// token CAN do. They are observations, not a fraud verdict.

export type AssetClass = "STABLECOIN" | "TOKEN";

export interface TokenizedFeature {
  extension: string;
  explanation: string;
}

export interface AssetProfile {
  assetClass: AssetClass;
  knownSymbol: string | null;
  knownName: string | null;
  tokenizedFeatures: TokenizedFeature[];
}

/** Canonical mainnet mints. Extend only with addresses verified against the issuer's own documentation. */
const KNOWN_STABLECOINS: Record<string, { symbol: string; name: string }> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", name: "USD Coin" },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: "USDT", name: "Tether USD" },
};

const TOKENIZED_EXTENSIONS: Record<string, string> = {
  interestbearingconfig: "Interest-bearing balances: accrued interest can change holder amounts.",
  permanentdelegate: "A permanent delegate can move or burn any holder's tokens.",
  transferfeeconfig: "Transfers may carry a fee set by the mint authority.",
  transferfeeamount: "This account carries withheld transfer fees.",
  transferhook: "Transfers run extra program logic that can block or inspect them.",
  nontransferable: "Tokens cannot be transferred after minting.",
  defaultaccountstate: "New token accounts may start frozen.",
  confidentialtransfermint: "Confidential transfers hide amounts from public view.",
  mintcloseauthority: "The mint authority can close the mint account.",
  metadatapointer: "Metadata is stored on this mint via a pointer.",
};

export function classifyTokenAsset(input: { mint: string; extensions?: string[] | null }): AssetProfile {
  const known = KNOWN_STABLECOINS[input.mint] ?? null;
  const seen = new Set<string>();
  const tokenizedFeatures: TokenizedFeature[] = [];
  for (const raw of input.extensions ?? []) {
    const key = String(raw).toLowerCase();
    const explanation = TOKENIZED_EXTENSIONS[key];
    if (explanation && !seen.has(key)) {
      seen.add(key);
      tokenizedFeatures.push({ extension: String(raw), explanation });
    }
  }
  return {
    assetClass: known ? "STABLECOIN" : "TOKEN",
    knownSymbol: known?.symbol ?? null,
    knownName: known?.name ?? null,
    tokenizedFeatures,
  };
}
