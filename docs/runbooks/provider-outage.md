# Runbook: provider outage

A dependency is down or degraded: Solana RPC, Jupiter, GitHub, Helius, Resend,
Stripe, or the AI provider.

## Detect

- `bun run ops:check` / `GET /api/v1/ops/status` for platform-level checks.
- `GET /api/v1/networks` (Solana probes: reachable, clusterOk, latency).
- `GET /api/v1/ops/solana-readiness` for the onchain configuration state.
- User reports of a specific feature, or provider errors in the structured logs
  (`component`, `provider`, `kind` fields).

## Triage

1. **Is it us or them?** Check the provider status page and the same endpoint
   from the host (`curl`, `bun run bench:rpc` for RPC latency). A DNS/TLS error
   on the host is usually ours to fix.
2. **Which cluster?** Confirm the request is on the intended network. Practice
   transfers must be devnet/testnet; production reads/writes are mainnet.
   `SOLANA_DEVNET_RPC_URL` and `SOLANA_TESTNET_RPC_URL` are separate on purpose.
3. **Credentials?** A 401/403 is a key problem, not an outage: check the env var
   is present and not revoked.

## Mitigate

- Solana RPC: set `SOLANA_RPC_FALLBACK_URL` (and the per-cluster fallback vars)
  to a healthy endpoint, then restart the web process. Keep the same cluster.
- GitHub: `GITHUB_TOKEN` raises quota; without it, collection reports
  `RATE_LIMITED` and dossiers show provider-degraded states. Do not fabricate data.
- Helius: without `HELIUS_API_KEY` the app falls back to public RPC reads.
- Email (Resend): missing key surfaces `EMAIL_NOT_CONFIGURED`; verification and
  reset links are stored but not delivered. Users can retry later.
- AI provider: the analyst fails honestly; do not enable a "cached answer" that
  was not generated from current evidence.
- Jupiter/Stripe: billing and trading surfaces report the provider state. Do not
  mark an unconfirmed payment or swap as complete.

## After

- Confirm the affected surface recovered with a real request (not just a health check).
- Record the provider, window, impact and config changes. Revert temporary
  fallbacks once the primary is healthy.
