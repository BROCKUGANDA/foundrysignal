/**
 * Probe mainnet, devnet and testnet. Read-only: no transactions, no keys.
 *
 *   bun run check:networks
 *
 * Exits 1 when mainnet is unreachable or serves the wrong genesis hash.
 * Practice clusters only warn: they are for practice, not production.
 */
import { allNetworkProfiles, probeNetwork } from "../src/lib/solana/networks";

const profiles = allNetworkProfiles();
const probes = await Promise.all(profiles.map((profile) => probeNetwork(profile.network)));

let mainnetOk = true;
for (const probe of probes) {
  const ok = probe.reachable && probe.clusterOk;
  if (probe.network === "mainnet-beta" && !ok) mainnetOk = false;
  console.log(
    `[${ok ? "PASS" : probe.network === "mainnet-beta" ? "FAIL" : "WARN"}] ${probe.network} · ${probe.host} · ${probe.latencyMs}ms` +
      (probe.slot ? ` · slot ${probe.slot}` : "") +
      (probe.error ? ` · ${probe.error}` : ""),
  );
}

for (const profile of profiles) {
  console.log(`${profile.network}: ${profile.rpcHost} (fallback ${profile.fallbackHost ?? "none"})`);
}

if (!mainnetOk) process.exit(1);
