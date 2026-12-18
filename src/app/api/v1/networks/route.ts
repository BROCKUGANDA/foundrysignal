import { handler, ok } from "@/lib/contracts/http";
import { allNetworkProfiles, practiceNetworks } from "@/lib/solana/networks";

/**
 * Public network inventory: cluster names, RPC hosts (never keys) and whether
 * practice transfers are enabled. Mainnet is always listed as production.
 */
export const GET = handler(async ({ requestId }) => {
  const profiles = allNetworkProfiles().map((profile) => ({
    network: profile.network,
    label: profile.label,
    isProduction: profile.isProduction,
    rpcHost: profile.rpcHost,
    fallbackHost: profile.fallbackHost,
    practiceEnabled: profile.practiceEnabled,
    genesisHash: profile.genesisHash,
  }));
  return {
    payload: ok(
      {
        networks: profiles,
        practiceNetworks: practiceNetworks(),
        defaultPracticeNetwork: practiceNetworks()[0] ?? null,
      },
      requestId,
    ),
  };
});
