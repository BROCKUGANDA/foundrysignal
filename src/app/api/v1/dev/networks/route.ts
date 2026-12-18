import { apiHandler, ok, ApiHttpError } from "@/lib/contracts/http";
import { hasScope } from "@/lib/api/auth";
import { allNetworkProfiles, practiceNetworks } from "@/lib/solana/networks";

/**
 * Developer API: Solana network inventory (cluster names, RPC hosts without
 * keys, which clusters accept practice transfers). Scope `read:networks`.
 */
export const GET = apiHandler(async ({ requestId, api }) => {
  if (!hasScope(api.scopes, "read:networks")) {
    throw new ApiHttpError("FORBIDDEN", "API key lacks the read:networks scope.", false);
  }
  return {
    payload: ok(
      {
        networks: allNetworkProfiles().map((p) => ({
          network: p.network,
          label: p.label,
          isProduction: p.isProduction,
          rpcHost: p.rpcHost,
          fallbackHost: p.fallbackHost,
          practiceEnabled: p.practiceEnabled,
        })),
        practiceNetworks: practiceNetworks(),
      },
      requestId
    ),
  };
});
