# Devnet, Testnet, Programs and Node Providers

**Purpose.** How FoundrySignal isolates practice traffic on devnet/testnet, what
the optional onchain programs are for, and which RPC vendors to buy. Production
users stay on mainnet; practice clusters never touch billing or real funds.

---

## 1. Network matrix

| Network | Purpose | RPC env | Practice transfers | Real money |
| --- | --- | --- | --- | --- |
| `mainnet-beta` | Production reads, USDC billing, wallet sign-in | `SOLANA_RPC_URL`, `SOLANA_RPC_FALLBACK_URL` | **Never** | Yes |
| `devnet` | Practice transactions, program rehearsal | `SOLANA_DEVNET_RPC_URL`, `SOLANA_DEVNET_RPC_FALLBACK_URL` | Yes | No |
| `testnet` | Validator/feature rehearsal; less stable than devnet | `SOLANA_TESTNET_RPC_URL`, `SOLANA_TESTNET_RPC_FALLBACK_URL` | Yes | No |

Public endpoints (`api.devnet.solana.com`, `api.testnet.solana.com`) are defaults
for local work only. They are rate-limited and carry no SLA; use a provider key
for anything shared.

Faucets: [faucet.solana.com](https://faucet.solana.com) (devnet/testnet).
Practice wallets need test SOL; the platform never funds them.

**Isolation guarantees**

- `practiceNetworks()` filters out `mainnet-beta` even if it is requested.
- `preparePracticeTransfer` rejects mainnet before any RPC call; the cap is
  0.05 SOL per transfer.
- The server builds the unsigned transfer and submits only wallet-signed bytes.
  It holds no key.
- Practice rows are tagged with the cluster and are never read by billing or
  production scoring code.
- `SOLANA_PRACTICE_ENABLED=false` disables the whole surface.

Endpoints:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/networks` | Cluster inventory, RPC hosts (never keys), practice allowlist |
| GET | `/api/v1/practice/transfers` | Recent practice transfers + cap |
| POST | `/api/v1/practice/transfers` | Build unsigned devnet/testnet transfer |
| POST | `/api/v1/practice/transfers/submit` | Submit wallet-signed bytes, confirm |
| GET | `/api/v1/ops/solana-readiness` | Admin checks, including practice probes |

Settings → Practice transactions is the UI. It reports "no wallets detected"
honestly when the browser has none.

---

## 2. RPC vendors: Helius and Alchemy

Buy **both**, not one: primary and fallback from different vendors. Their
failure modes and rate-limit buckets are not correlated.

| | Helius | Alchemy |
| --- | --- | --- |
| Focus | Solana-native | Multichain (EVM-first) |
| Published starting paid plan | $49/mo, 10M credits, 50 RPS | ~$104/mo, 10M requests, 300 RPS |
| Priority-fee API | Yes | Standard fees; no equivalent Solana fee product |
| DAS / parsed history / webhooks | Yes | Standard RPC |
| Transaction landing | Sender | Standard `sendTransaction` |
| Streaming | LaserStream gRPC/WSS | Standard WSS |
| Best role here | **Primary** (fees, indexed reads, webhooks, landing) | **Fallback** (standard reads, separate vendor) |

Source: [Helius's 2026 comparison](https://www.helius.dev/compare/alchemy) and
[Helius plans](https://www.helius.dev/docs/billing/plans). The comparison is a
vendor page — confirm current prices and quotas before signing. Independent
benchmarks generally agree that Helius is faster and Alchemy is cheaper on
standard reads; neither substitutes for measuring your own workload.

Configuration:

```dotenv
SOLANA_RPC_PROVIDER=helius
SOLANA_RPC_URL=https://mainnet.helius-rpc.com/?api-key=<HELIUS_KEY>
SOLANA_RPC_FALLBACK_PROVIDER=alchemy
SOLANA_RPC_FALLBACK_URL=https://solana-mainnet.g.alchemy.com/v2/<ALCHEMY_KEY>
SOLANA_DEVNET_RPC_URL=https://devnet.helius-rpc.com/?api-key=<DEVNET_KEY>
SOLANA_TESTNET_RPC_URL=https://api.testnet.solana.com
```

Rules:

- One key per cluster and per environment; rotate independently.
- Keys are server-side only. Never `NEXT_PUBLIC_*`.
- The readiness report prints hosts, not URLs, so keys cannot leak through it.
- `rpc-provider-split` warns when primary and fallback are labelled the same
  vendor.

---

## 3. Do you need smart contracts?

For the core product (research, evidence, scoring, USDC billing) **no**. USDC
transfers are plain SPL transfers; there is no custom settlement contract.

A program is justified only for **public attestations**: proving that a report
or evidence digest existed at a point in time, signed by a wallet. That is what
this repository implements:

| Contract | Chain | Purpose | Tests |
| --- | --- | --- | --- |
| `programs/evidence-registry` | Solana (Anchor/Rust) | PDA per `(authority, digest)`; `attest`, `revoke`; events | `cargo test -p evidence-registry` |
| `contracts/evm` | EVM (Foundry) | Mirror registry keyed by `(authority, digest)` | `forge test` in `contracts/evm` |

Both store only a 32-byte digest, a bounded `kind` (0–3) and a 32-byte URI hash.
Content stays offchain (IPFS/object storage); the chain stores the commitment.

### Solana program

```bash
# Toolchain (Rust is already required; Solana CLI + Anchor are not installed here)
curl -sSfL https://release.anza.xyz/stable/install | sh
cargo install --git https://github.com/coral-xyz/anchor avm --locked
avm install 0.32.3 && avm use 0.32.3

anchor build
anchor keys list                     # copy the program id
anchor keys sync                     # updates declare_id! + Anchor.toml
anchor deploy --provider.cluster devnet
anchor deploy --provider.cluster mainnet-beta   # only after audit + upgrade-authority decision
```

Set `EVIDENCE_REGISTRY_PROGRAM_ID` and `SOLANA_ATTESTATION_NETWORK` to the
deployed cluster. Without the id, `/api/v1/onchain/attestations` answers
`CONFIGURATION_REQUIRED`; it never fabricates a program.

**Program gates (operator):** audited source, reproducible/verified build,
upgrade authority held in a Squads/multisig or frozen deliberately, program
keypair backed up, buffer rent funded, and a devnet rehearsal of deploy +
attest + revoke. This repository verifies `cargo check`/`cargo test`, not a
deployment.

### EVM mirror (optional)

```bash
cd contracts/evm
# This machine has the Atlassian `forge` shim ahead of Foundry on PATH:
"C:/Users/HP/.foundry/bin/forge.exe" test
"C:/Users/HP/.foundry/bin/forge.exe" script script/Deploy.s.sol \
  --rpc-url $EVM_RPC_URL --broadcast --verify
```

Set `EVM_RPC_URL`, `EVM_CHAIN_ID` and `EVM_EVIDENCE_REGISTRY_ADDRESS`. The API
prepares an unsigned `attest` call; the user's EVM wallet signs it; the server
submits the raw transaction. If EVM is not a product requirement, leave the env
empty and the EVM surface stays `CONFIGURATION_REQUIRED`.

### Why not put full reports onchain?

Cost and mutability. A report can be revised, removed for legal reasons, or be
large; a digest is cheap, immutable evidence that a specific byte sequence
existed. The offchain store remains authoritative for content, the chain for
the commitment.

---

## 4. Operational checklist additions

1. Devnet/testnet RPC keys provisioned; public endpoints only for local work.
2. Practice wallets funded from the faucet; no production key ever used there.
3. `SOLANA_PRACTICE_ENABLED/NETWORKS` reviewed per environment.
4. Program deployed to devnet, attested and revoked once, then mainnet only
   after audit/authority decision.
5. `EVIDENCE_REGISTRY_PROGRAM_ID` set; readiness check shows
   `evidence-registry-solana` PASS.
6. EVM mirror deployed or explicitly deferred; readiness shows the warning.
7. Provider split verified: Helius primary, Alchemy fallback, separate keys.
8. Monitoring covers practice RPC health separately from mainnet; practice
   failures must not page as production incidents.
