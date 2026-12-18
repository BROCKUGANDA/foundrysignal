# Solana Mainnet Readiness

**Purpose.** What this repository now does to make the devnet → mainnet move
safer, what it deliberately leaves to the operator, and how to check the
current state in one command. Read-only by design: nothing here deploys a
program, signs a transfer or moves funds.

Primary references: Solana's [Production Readiness](https://solana.com/docs/tools/production-readiness),
[Transaction Landing](https://solana.com/docs/tools/transaction-landing) and
[Sign Messages & Authenticate Users](https://solana.com/docs/developers/docs/frontend/messages-and-auth)
guides, plus the [SIWS specification](https://github.com/phantom/sign-in-with-solana).
Devnet/testnet practice, RPC vendor choice and the optional evidence-registry
programs are covered in `docs/DEVNET_TESTNET_AND_PROGRAMS.md`.

---

## 1. Wallet sign-in (SIWS)

Wallets are now a second sign-in method for an existing account — not a new
account type. The account keeps its email/password recovery path.

| Surface | Behavior |
| --- | --- |
| `POST /api/v1/auth/wallet-challenge` | Accepts `{ address }`. Issues a single-use nonce, the exact SIWS message (domain, URI, chain id, nonce, issued-at, 5-minute expiry) and stores it server-side. A signed-in caller gets a `LINK` challenge; an anonymous caller gets `SIGN_IN`. |
| `POST /api/v1/auth/wallet-verify` | Accepts `{ nonce, address, signature, signedMessage? }` (base64). Verifies Ed25519 locally, consumes the nonce atomically, then links the wallet (when signed in) or starts a session for the wallet's owner. |
| `GET /api/v1/account/wallets` | Lists addresses linked to the signed-in account. |
| `DELETE /api/v1/account/wallets` | Unlinks by `{ id }`; password sign-in remains. |
| Login UI | Lists only wallets the browser actually exposes through Wallet Standard; no fabricated availability. |
| Settings → Security | Link/unlink wallets, with creation and last-used dates. |

Security properties:

- The verifier compares the wallet's returned bytes to the **server-stored**
  message. A client-supplied message cannot substitute for the challenge.
- The challenge is bound to one address, one domain, one chain id and an
  expiry; `usedAt` is the replay guard and is consumed with a conditional
  update (`updateMany` where `usedAt IS NULL`) so concurrent verifications
  cannot both win.
- Signing is a message signature (`solana:signMessage`), never a transaction:
  no blockhash, no fee, no RPC call.
- A wallet that is not already linked cannot create an account. This is
  deliberate: synthetic email addresses would break invitation, reset and
  deletion flows.
- `NEXT_PUBLIC_SITE_URL` is mandatory in production; wallet sign-in fails
  closed with `CONFIGURATION_REQUIRED` rather than trusting a Host header.
- Accounts with TOTP enabled still need the second factor: the wallet proof
  returns `mfaRequired` plus a single-use challenge, and no session is created
  until `/api/v1/auth/mfa-verify` succeeds.

**Limitation.** Wallets that support neither `solana:signOffchainMessage` v1 nor
`solana:signMessage` cannot sign in. Current software wallets use raw messages;
newer/hardware wallets use the offchain envelope. No transaction-signing
fallback is offered for login.

---

## 2. Mainnet readiness report

Two surfaces, one implementation (`src/lib/solana/mainnet.ts`):

```bash
bun run check:solana-mainnet   # exits 1 on any FAIL
```

- `GET /api/v1/ops/solana-readiness` — platform admin only, 30-second cache,
  `?fresh=1` bypasses it. Returns every check with `PASS`/`WARN`/`FAIL`,
  the probe latency, genesis hash and cluster name, payout assessment, fee
  percentiles, blockhash and rent-exempt minimum.

Checks that block (`FAIL`):

| Check | Why it matters |
| --- | --- |
| `rpc-primary-reachable` | No RPC, no reads, no payment verification. |
| `rpc-cluster-mainnet` | Cluster is identified by **genesis hash**, not by a URL that says "mainnet". Devnet mints/balances are worthless. |
| `rpc-production-provider` (production only) | The public endpoint has no SLA and aggressive rate limits. |
| `payout-wallet-configured` / `-valid` / `-onchain` | Checkout cannot create an intent without a destination; an unfunded address does not exist onchain. |
| `usdc-mint-canonical` | A devnet/test mint would silently accept worthless tokens as payment. The canonical mint is `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`. |
| `usdc-token-account` | The payout wallet needs a USDC token account; payment scanning reads token balances owned by the destination. |

Warnings (`WARN`) do not block a read-only launch but should be resolved before
taking money: missing/unreachable fallback RPC, public endpoint outside
production, no priority-fee samples, fee above
`SOLANA_MAX_PRIORITY_FEE_MICROLAMPORTS`, missing rent-exempt answer, signing
keys in the web process environment, `SOLANA_CLUSTER` disagreeing with the RPC.

The same report also covers non-mainnet surfaces: an enabled practice cluster
that is unreachable (`practice-devnet`/`practice-testnet`), an unconfigured
Anchor program (`evidence-registry-solana`), an unconfigured EVM mirror
(`evidence-registry-evm`), and primary/fallback labelled with the same vendor
(`rpc-provider-split`). These warn rather than block: practice and attestations
are optional, but the report must not imply they are ready when they are not.

### Configuration

```dotenv
SOLANA_RPC_PROVIDER=helius
SOLANA_RPC_URL=https://mainnet.helius-rpc.com/?api-key=<HELIUS_KEY>
SOLANA_RPC_FALLBACK_PROVIDER=alchemy
SOLANA_RPC_FALLBACK_URL=https://solana-mainnet.g.alchemy.com/v2/<ALCHEMY_KEY>
SOLANA_DEVNET_RPC_URL=https://api.devnet.solana.com
SOLANA_TESTNET_RPC_URL=https://api.testnet.solana.com
SOLANA_PRACTICE_ENABLED=true
SOLANA_PRACTICE_NETWORKS=devnet,testnet
SOLANA_CLUSTER=mainnet
SOLANA_MAX_PRIORITY_FEE_MICROLAMPORTS=100000
PAYOUT_WALLET=<treasury address>
USDC_MINT=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v
EVIDENCE_REGISTRY_PROGRAM_ID=<deployed program id or empty>
```

Never put an RPC key in `NEXT_PUBLIC_*`; it ships to every browser. The report
prints only endpoint hosts, never the full URL, so a key cannot leak through
the admin response or logs.

### RPC failover

`SolanaAdapter` now accepts `SOLANA_RPC_FALLBACK_URL` and tries endpoints in
order for health, slot, mint/account reads, signature history and signature
status. An outage costs latency, not correctness. Billing's payment scanner is
still single-endpoint; a failed scan is retried by the client, and the deploy
check keeps billing readiness honest.

---

## 3. What is still an operator action

These are not code gaps and cannot be closed from this repository:

1. **Acquire mainnet SOL** for rent and fees, and fund the payout wallet so the
   account exists.
2. **Create the USDC associated token account** for the payout wallet.
3. **Procure a production RPC and a second provider**, each with a separate key
   and a rotation procedure. Keep both server-side.
4. **Custody review.** Treasury/owner keys belong in auditable signing
   infrastructure (hardware wallet, Squads/Safe, KMS), never in the web
   process. The readiness check warns when signing variables appear in the app
   environment.
5. **Write down the commitment level your books treat as settled.** Billing
   scanning uses `confirmed`; reconciliation should agree.
6. **Monitoring and reconciliation.** Alert on RPC health, checkout intents
   that stay pending, and transfers observed but not granted. The report is a
   point-in-time check, not a monitor.
7. **Load test** at expected volume, with the same RPC keys and fee policy.
8. **Rehearse recovery**: restore the database, rotate the RPC key, and
   re-point the fallback.

If a custom Solana program is added later, the program-specific gates apply:
program keypair and vanity address, buffer accounts, upgrade authority custody,
verified build, and a deployed-program-id check. This repository currently
deploys no Solana program, so those gates are not represented as passing.
