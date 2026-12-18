import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { EvmAdapter, isValidEvmAddress } from "@/lib/providers/evm";
import { ProviderError } from "@/lib/providers/framework";
import { rateLimit } from "@/lib/rate-limit";
import { mainnet, sepolia } from "viem/chains";

const EvmTokenInfoQuery = z.object({
  chainReference: z.enum(["eip155:1", "eip155:11155111"]),
  address: z.string().min(42).max(42),
});

/** Authenticated, read-only ERC-20 metadata lookup; writes and arbitrary RPC are not exposed. */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const parsed = EvmTokenInfoQuery.safeParse({
    chainReference: req.nextUrl.searchParams.get("chainReference"),
    address: req.nextUrl.searchParams.get("address"),
  });
  if (!parsed.success || !isValidEvmAddress(parsed.data?.address ?? "")) {
    throw new ApiHttpError("VALIDATION_FAILED", "Provide a supported EVM chain reference and valid contract address.", false);
  }

  const quota = await rateLimit({ key: `evm-read:${ctx.userId}`, limit: 30, windowMs: 60_000 });
  if (!quota.allowed) throw new ApiHttpError("RATE_LIMITED", "Too many EVM reads. Try again shortly.", true);

  const isSepolia = parsed.data.chainReference === "eip155:11155111";
  const adapter = new EvmAdapter({ chain: isSepolia ? sepolia : mainnet });
  if (!adapter.isConfigured) {
    const requiredEnv = isSepolia ? "EVM_SEPOLIA_RPC_URL" : "EVM_RPC_URL";
    throw new ApiHttpError("CONFIGURATION_REQUIRED", `The ${isSepolia ? "Sepolia" : "Ethereum Mainnet"} RPC provider is not configured.`, false, { requiredEnv });
  }

  try {
    const info = await adapter.getTokenInfo(parsed.data.address);
    if (info.chainId !== (isSepolia ? 11155111 : 1)) {
      throw new ApiHttpError("PROVIDER_UNAVAILABLE", "The EVM provider returned a different chain than requested.", false);
    }
    return { payload: ok(info, requestId) };
  } catch (cause) {
    if (cause instanceof ApiHttpError) throw cause;
    if (cause instanceof ProviderError) {
      throw new ApiHttpError("PROVIDER_UNAVAILABLE", cause.message, cause.retryable);
    }
    throw cause;
  }
});