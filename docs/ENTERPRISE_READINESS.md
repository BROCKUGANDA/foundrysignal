# FoundrySignal — Enterprise Readiness

**Status:** living assessment · **Date:** 2026-12-18

An honest map of what an institutional buyer, security reviewer or procurement team
would ask for, what the product already provides, and what remains. Statuses are
evidence-based: **Available** means it exists in the repository and is covered by
tests or a runbook; **Partial** means the mechanism exists but the operational or
external half does not; **External** means it cannot be produced by engineering alone.

## 1. Identity and access

| Capability | Status | Evidence / gap |
| --- | --- | --- |
| Session auth (HttpOnly, SameSite, Secure in prod), revocation, password policy | Available | `src/lib/auth/`, session tests |
| TOTP MFA with encrypted secrets, recovery codes, replay protection | Available | `tests/mfa.test.ts`, `docs/SECURITY_MODEL.md` |
| OAuth sign-in (GitHub / Google, PKCE, hashed single-use state) | Available (needs provider callback registration) | `tests/oauth.test.ts` |
| Solana wallet sign-in (SIWS: domain-bound, nonce, expiry, single use) | Available | `tests/wallet-auth*.test.ts` |
| Workspace roles OWNER/ADMIN/ANALYST/VIEWER, platform roles, server-side checks | Available | `src/lib/auth/context.ts`, tenant-isolation probes |
| SSO (SAML / OIDC) and SCIM provisioning | Partial | **OIDC SSO is implemented** (`src/lib/auth/sso.ts`: PKCE + nonce, local RS256 id_token verification against JWKS, issuer/audience/expiry/nonce checks, domain allowlist, JIT workspace provisioning, MFA step-up; 10 tests). Requires IdP registration (`SSO_ISSUER_URL/CLIENT_ID/CLIENT_SECRET`). **SCIM provisioning is not built.** |
| Team invitations and membership management | Available | `/api/v1/workspaces/[id]/invitations` |

## 2. Governance, audit and compliance

| Capability | Status | Evidence / gap |
| --- | --- | --- |
| Append-only audit trail of security-relevant actions | Available | `AuditEvent` + admin console |
| Audit log export (JSON / CSV, filters, RFC 4180) | Available | `/api/v1/admin/audit/export`, `tests/audit-export-db.test.ts` |
| Terms clickwrap with versioning and a server-enforced consent gate | Available | `requireAuth` terms gate, `tests/terms-consent-db.test.ts` |
| Account data export and deletion workflows | Available | `/api/v1/account/export`, `tests/account-export-db.test.ts` |
| Workspace-scoped audit export | Partial | `AuditEvent` is platform-scoped today; a per-workspace export needs a schema field and a migration. |
| Retention automation | **Not built** | Policies are documented; no scheduled deletion job exists. |
| SOC 2 / ISO 27001 attestations | External | Requires an accredited auditor and an operating period. |
| Independent penetration test | External | None performed. Security docs are internal reviews. |
| DPA, subprocessor list, regional data residency | External / Operator | Legal documents; see `docs/COMMERCIALIZATION_LEGAL_PACK.md`. |

## 3. Platform and reliability

| Capability | Status | Evidence / gap |
| --- | --- | --- |
| Versioned REST API with request IDs and a documented error taxonomy | Available | `/api/v1/*`, `src/lib/contracts/http.ts` |
| Scoped API keys, metering, quotas | Available | Developer API + `tests/developer-api.test.ts` |
| Signed outbound webhooks (HMAC, retries, dead-letter, auto-disable) | Available | `src/lib/domain/webhooks/`, delivery loop |
| Durable job queue with leases, retries, dead-letter, cross-process workers | Available | `src/lib/jobs/queue.ts`, optional Redis wake channel |
| Health, capabilities and ops status; alertable `ops:check` | Available | `/api/v1/health`, `/api/v1/ops/status`, `scripts/ops-check.ts` |
| Backup script + documented restore procedure | Available | Drill executed 2026-12-18 (dump 1.9 s, restore 2.2 s); full test suite passed against the restored database. Procedure in `OPERATIONS_READINESS.md` §3. |
| SLA, status page, on-call rotation, support tiers | **Not built** | `OPERATOR INPUT REQUIRED`. |
| Load / soak testing evidence | Partial | `scripts/load-test.ts` measured on the production build (local single node): 309 req/s at concurrency 50, 0 errors, p50 ≈ 100 ms, p95 ≈ 200–360 ms. These are local numbers, not a VPS SLA. |
| APM / distributed tracing | Partial | Structured logs and request IDs; no APM backend. |

## 4. Security engineering

| Capability | Status | Evidence / gap |
| --- | --- | --- |
| CSP with per-request nonce, `strict-dynamic`, security headers | Available | `src/proxy.ts`, verified live |
| SSRF guard on user-supplied URLs (IPv4/IPv6, redirects re-validated) | Available | `tests/ssrf` suite |
| CSRF origin enforcement on mutations, rate limiting | Available | `verifyMutationOrigin`, `src/lib/rate-limit.ts` |
| Server-only secrets; no keys in `NEXT_PUBLIC_*` | Available | `.env.example` conventions |
| Dependency audit and secret scanning in CI | Available | `.github/workflows/ci.yml` |
| Onchain program review | Partial | Unit tests green; no external audit, not deployed. |

## 5. Money movement: mainnet vs devnet/testnet

Mainnet is **not only for staking or paying for the platform**. Staking is not a product
here at all. The three clusters have distinct jobs:

| Cluster | Purpose in FoundrySignal | Real funds |
| --- | --- | --- |
| **mainnet-beta** | Real USDC subscription payments; real token/market data for dossiers (mint metadata, authorities, supply, Jupiter prices/liquidity); trading execution (gated); SAS / evidence attestations when configured | **Yes** |
| **devnet** | Practice transfers, attestation experiments, wallet-flow testing | Faucet only |
| **testnet** | Practice transfers (SAS program is not on testnet) | Faucet only |

### How money actually moves

- **Payments in:** the buyer pays USDC on Solana to the platform payout wallet. The
  checkout creates a payment intent with an exact amount and a binding memo, the payer
  signs with their own wallet, and the server verifies the transfer onchain before
  granting entitlement (idempotent, watched server-side so a closed tab does not lose
  a payment). Stripe is the alternative card/portal path.
- **Payments out / trading:** never custodial. The platform builds a transaction
  (Jupiter quote → order → transaction), the user reviews the exact details and signs
  in their own wallet, and the server only submits and reconciles the signature.
  There is no seed phrase or private key on the server, ever.
- **Practice transfers:** the same flow against devnet/testnet with faucet funds,
  isolated by configuration so a devnet key can never silently become a mainnet key.

### How it stays fast (and honest about it)

Solana produces a block roughly every 400 ms and a transaction is typically confirmed
in a few seconds. The product does the things that matter for speed and correctness:
dedicated RPC with a monitored fallback, priority-fee ceilings
(`SOLANA_MAX_PRIORITY_FEE_MICROLAMPORTS`), quote-expiry handling, and signature
reconciliation for uncertain submissions. An UNCERTAIN transaction is checked against
the chain before any retry, because a network timeout does not prove failure.

### Stablecoins and tokenized assets

- USDC is the settlement asset for subscriptions and the unit shown in markets.
- Tokenized assets (RWAs), stablecoins and every SPL/Token-2022 asset are handled
  generically: canonical identity by mint address, token-program detection, extension
  decoding (transfer fees, permanent delegates, transfer hooks, freezes), authority
  history, and explicit "unknown/unsupported" states instead of guesses.
- Attestations anchor a 32-byte digest, never personal data or documents.

## 6. Trading execution gate (current state)

**Do not flip this as a configuration trick.** As of this audit the database holds:

| Gate | State |
| --- | --- |
| PRODUCT_REVIEW | NOT_STARTED |
| LEGAL_JURISDICTION_REVIEW | NOT_STARTED |
| PROVIDER_INTEGRATION_REVIEW | NOT_STARTED |
| SECURITY_REVIEW | NOT_STARTED |
| EXECUTION_KILL_SWITCH | ENGAGED |

Execution requires **all four gates APPROVED by a platform administrator with written
decision notes**, the kill switch **CLEAR**, and `TRADING_ENABLED=true`. The last one is
already armed in the deploy workflow by an explicit operator decision. The reviews are
human judgments (counsel, security reviewer, provider agreement); they cannot be
approved by an AI on the operator's behalf. The exact path is in
`docs/OPERATIONS_READINESS.md` §7 and `docs/gate-reviews/`.

## 7. Priority list to reach enterprise grade

1. **Identity:** SSO (OIDC first, SAML second) and SCIM provisioning.
2. **Assurance:** external penetration test, then SOC 2 Type I → Type II.
3. **Operations:** restore drill, load test, APM, status page, SLA and on-call.
4. **Compliance:** DPA/subprocessors, retention automation, workspace-scoped audit export.
5. **Product:** accessibility audit, legal sign-off for paid research, trading gate reviews.
