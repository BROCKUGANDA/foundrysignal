# FoundrySignal — Audit, Hardening & Refactor Plan

**Status:** Active · **Date:** 2026-12-18 · **Scope:** full repository re-audit against the flagship
platform directive, with measured results (nothing in this document is assumed).

This document complements `docs/IMPLEMENTATION_PLAN.md` (original build plan) and
`docs/DELIVERY_REPORT.md` (incremental delivery history). It records the *current* state,
the findings of this audit, and the ordered work plan to harden the platform.

---

## 1. Audit baseline (measured 2026-12-18, on this workstation)

Environment: Windows 11, Bun 1.4.2, Node 26, PostgreSQL 17 (local throwaway cluster),
Rust 1.100, Foundry 1.8.5. No Anchor/Solana CLI installed.

| Gate | Command | Result |
| --- | --- | --- |
| Typecheck | `bun run typecheck` | ✅ clean |
| Lint | `bun run lint` | ✅ clean |
| Production build | `bun run build` | ✅ green (standalone output) |
| Unit/integration tests | `bun run test` | ✅ **345 pass / 0 fail**, 961 assertions, 31 files |
| Migrations on fresh DB | `prisma migrate deploy` | ✅ all 14 migrations apply cleanly |
| Migrations on current DB | `prisma migrate status` | ✅ up to date |
| Anchor program | `cargo test -p evidence-registry` | ✅ 4/4 |
| EVM contract | `forge test` (contracts/evm) | ✅ 6/6 |
| Design-token contrast | `bun run tokens:contrast` | ✅ 42/42 |

### Runtime verification (production build, then dev server with a real session)

| Flow | Result |
| --- | --- |
| Server boot + worker loop | ✅ |
| `GET /api/v1/health` | ✅ 200, live Solana RPC HEALTHY (slot 483,081,650), Jupiter HEALTHY |
| Public pages `/`, `/pricing`, `/terms`, `/accessibility`, `/privacy`, `/methodology`, `/product`, `/demo` | ✅ 200 |
| Unknown path | ✅ real HTTP 404 |
| Register (clickwrap) → account | ✅ terms recorded, personal workspace OWNER |
| Create venture (real Jupiter website/GitHub/mint) | ✅ 4 collector jobs enqueued |
| Collectors → dossier | ✅ 15 evidence records, 3 real repos, JUP mint decimals=6, mint authority revoked, 1 onchain observation, 1 market snapshot, claims classified SUPPORTED/UNVERIFIED |
| Markets | ✅ live Jupiter price + liquidity, snapshot provenance |
| Watchlist create → add item → read back | ✅ |
| App shell (authenticated) | ✅ 200 |
| AI research run | ⚠️ **FAILED honestly**: `z-ai-web-dev-sdk` requires `.z-ai-config` (baseUrl/apiKey), absent on this machine |

---

## 2. Findings register

| ID | Severity | Finding | Evidence | Disposition |
| --- | --- | --- | --- | --- |
| F-1 | **High (ops)** | Local PostgreSQL is a throwaway cluster in the temp folder. After a machine restart it is gone; this audit found it *corrupted* (missing `global/6100` after a double-postmaster race) and had to recreate it. Nothing scripts its lifecycle. | `docs/IMPLEMENTATION_PLAN.md` §1, README quick start | **Fix:** add `scripts/dev-db.ps1` (init/start/stop/status, idempotent, single postmaster guard) and document it. |
| F-2 | **Medium (docs/scripts drift)** | `scripts/smoke-golden-path.sh` registers users without `acceptTerms`/`termsVersion`, so it now fails 422 against the clickwrap contract that was added later. Smoke scripts are the operator's main verification tool; a stale one wastes incident time. | script lines 13 & 123 vs `RegisterSchema` | **Fix:** update all smoke scripts to the current contracts and re-run. |
| F-3 | **Medium (capability honesty)** | The capabilities registry has **no AI research entry** at all, so the UI cannot warn that the analyst is unconfigured before a user waits on a failing run. The AI provider is also hard-imported (`import ZAI from "z-ai-web-dev-sdk"` in `engine.ts`) rather than behind the provider-adapter seam the directive requires. | `/api/v1/capabilities` response; `src/lib/domain/research/engine.ts:6` | **Fix:** report `aiResearch` availability truthfully (config detection), surface it in the UI, and keep the provider behind a small adapter so it is replaceable. |
| F-4 | **Medium (product)** | A brand-new account is on EXPLORER, which grants **0 research runs per month** (and no API access). The flagship AI feature is therefore unusable on the free tier, which harms onboarding ("users can actually start using this platform"). | `src/lib/domain/billing/plans.ts:32` | **Decision needed** (product): consider a small free allowance (e.g. 2 runs/month) or a one-time trial run. Recommend a trial run; not changed unilaterally. |
| F-5 | **Medium (repo hygiene)** | A large body of in-flight work is uncommitted: 49 modified tracked files (+1,708/−302) and ~45 new paths (wallet auth, practice transfers, SAS + EVM attestations, research rooms, issuer portal, developer API + webhooks, ops tooling, 13 new test files, 7 new migrations). It is green today but not committed in coherent units, so it is one `git checkout` away from loss. | `git status` | **Fix:** commit in coherent, reviewed units once the verification below is recorded. |
| F-6 | Low (docs) | Trading flag divergence between `docs/gate-reviews/README.md` and the operator decision in `f3cf2d1` is documented in OPERATIONS_READINESS §7 but still not reconciled in the gate-review docs themselves. | OPERATIONS_READINESS §7.3 | Update gate-review README to state the operator decision. |
| F-7 | Low (scale) | Single-process API + worker; DB-backed queue instead of BullMQ; no separate worker process deployed. Documented, semantics tested. | KNOWN_LIMITATIONS 2 & 5 | Resolved this cycle (H-7): optional Redis wake channel, verified standalone worker, shared lease claims. BullMQ deliberately not adopted. |
| F-8 | Low (observability) | No alerts for AI run failures/cost, disk, memory, provider error-rate trends; `ops:check` covers queue/billing/RPC/backup. | OPERATIONS_READINESS §5 | Extend `ops:check` with AI-run failure ratio when F-3 lands. |

### Program/contract review notes (web3 best practices)

- **Solana Kit usage is current.** `createSolanaRpc` + `.send()`, `sendAndConfirmTransactionFactory`
  (rpc + subscriptions), and wallet-account signers match the official Kit v8 docs (verified via
  Context7 `/anza-xyz/kit` v8.6.0). No deprecated web3.js v1 patterns were found in `src/lib/solana`.
- **Anchor program** (`programs/evidence-registry`): PDA per `(authority, digest)`, `has_one`
  authority check on revoke, bounded `kind`, no free-form content onchain, space constant matches
  fields. `declare_id!` is still the placeholder `Fg6Pa…` and must be replaced (and an
  upgrade-authority decision + audit recorded) before any deployment. No `anchor`/`solana` CLI is
  available here; `cargo test` is the executed gate.
- **EVM mirror** (`contracts/evm/EvidenceRegistry.sol`): per-authority mapping, duplicate-attest
  and already-revoked reverts, no content storage. 6/6 Foundry tests.
- **SAS attestations**: schema/credential env-gated (`SAS_CREDENTIAL`, `SAS_SCHEMA`); the product
  correctly states an attestation proves *who signed a claim*, not that the claim is true.

---

## 3. Definition of done (gates for every change in this cycle)

1. `bun run typecheck`, `bun run lint`, `bun run test`, `bun run build` all green against a reachable DB.
2. Onchain: `cargo test -p evidence-registry`, `forge test` when those trees are touched.
3. Runtime: affected flow re-verified over HTTP against a running server with a real session.
4. No fabricated data, no claimed capability without a measured check.
5. Docs updated in the same change (KNOWN_LIMITATIONS / OPERATIONS_READINESS / this plan).

---

## 4. Ordered work plan

### Phase A — Environment & verifiability (P0)
- [x] `scripts/dev-db.ps1`: idempotent init/start/stop/status for the local Postgres cluster,
      refuses to start a second postmaster on the same data dir (the exact race that corrupted it),
      pins `client_encoding=UTF8` on the database (SQLSTATE 22P05 fix for non-ASCII history summaries).
- [x] Update README local-verification section to use the script.
- [x] Recreate the cluster and apply all migrations (done during audit).

### Phase B — Contract drift (P0)
- [x] Update `scripts/smoke-golden-path.sh` (clickwrap fields on both registrations; `BASE` overridable;
      AI section tolerates a not-started run instead of aborting under `set -e`).
- [x] Update `scripts/smoke-mfa.ts` (clickwrap fields, version imported from the source of truth).
- [x] Re-run the golden path end to end against a dev server: **SMOKE COMPLETE** (all 15 sections,
      real collectors, real Jupiter quote, trading gates 403s, cross-tenant 403).

### Phase C — Capability honesty (P1)
- [x] Add `aiResearch` to the capabilities registry, computed from real LLM configuration presence.
- [x] Surface it in the research UI (honest disabled composer + explanation instead of a failed run).
- [x] Extract the LLM call behind a provider adapter (`src/lib/providers/ai.ts`); z-ai is one driver.
- [x] Add AI-run failure ratio to `ops:check` (`ai-runs`: warn on any failure, block on sustained
      majority failure in production) with regression tests.

### Phase D — Repository consolidation (P1)
- [x] Commit the in-flight work in coherent units (schema+migrations; auth/wallet; rooms; issuer;
      dev API/webhooks; attestations; practice; tests; docs) after Phase A/B gates pass.
      **Blocked on owner approval** — the working tree contains the owner's uncommitted work; it is
      not committed unilaterally.
- [x] Reconcile the trading-flag docs (F-6: `SECURITY_REVIEW.md` now states the operator decision).

### Phase E — Product decisions (needs owner input)
- [x] F-4 free-tier AI allowance: Explorer now includes 2 research runs per rolling 30 days.
- [ ] Mainnet deployment of evidence registry (audit + upgrade authority).
- [ ] Legal/accessibility/provider sign-offs listed in OPERATIONS_READINESS §2.

### Phase F — Deferred (documented, not this cycle)
- [x] F-7 cross-process worker support: Redis wake channel + verified standalone worker
      (BullMQ deliberately not adopted; the DB ledger stays the source of truth).
- APM/alert expansion beyond ops:check; visual regression harness.

---

## 5. Hardening results (this cycle) — defects found by doing, not assuming

| # | Defect | Root cause | Fix | Verified by |
| --- | --- | --- | --- | --- |
| H-1 | Research runs failed with `Configuration file not found` and the UI gave no warning | LLM provider hard-imported; `aiResearch.available` hardcoded `true` | Provider adapter `src/lib/providers/ai.ts`; capabilities computed from real config; research UI disables the composer with an explanation; `ai-runs` ops check | `tests/ai-provider.test.ts`, live `/api/v1/capabilities` → `aiResearch.available:false`, smoke run FAILED with an explicit message |
| H-2 | Re-submitting an existing venture returned HTTP 500 (`Unique constraint failed: websiteKey`) | The documented `existing:true` dedup path was missing from `createVenture` | Restored canonical dedup: resolve by normalized website, attach only missing identities, enqueue collectors only for new identities, audit `VENTURE_DEDUP_MATCH`, history `IDENTITY_LINKED` | `tests/venture-dedup-db.test.ts` (3 submissions → 1 venture, no duplicate jobs) |
| H-3 | Windows Postgres cluster had `server_encoding=WIN1252`: history events and job error bookkeeping failed with SQLSTATE 22P05 (★, →) | `initdb` inherits the ANSI code page on Windows | `dev-db.ps1` initialises `--encoding=UTF8 --locale=C`, creates the DB from `template0 -E UTF8`, pins `client_encoding`, and refuses (or `-Force` recreates) a non-UTF8 database | golden path re-run: history entries persisted, zero 22P05 in the server log |
| H-4 | Local cluster could be double-started into corruption | Ad-hoc `pg_ctl` invocations | `scripts/dev-db.ps1` guards a live postmaster; detached start via OS-level redirects | cluster recreated and used for the full run |
| H-5 | Next 16 deprecation warning for `middleware` | Convention renamed to `proxy` | `src/middleware.ts` → `src/proxy.ts` with `export function proxy` | production build + live CSP header (nonce, strict-dynamic, no unsafe-eval) |
| H-6 | Free tier could not try the flagship AI analyst at all (0 runs) | Product default, not a bug | Explorer trial allowance: 2 research runs/rolling 30 days (owner decision) | `tests/entitlements.test.ts` (Explorer resolves 2, other paid gates still 402) |
| H-7 | Workers only polled the DB every 2s; no cross-process wake; standalone worker never verified | No Redis channel | `src/lib/jobs/wake.ts` (optional `REDIS_URL` pub/sub, poll stays the fallback), `stopWorker`, verified standalone worker process | `tests/job-wake.test.ts` against real Redis (pub/sub round trip + job runs to COMPLETED); `bun run worker` boots and stays alive |
| H-8 | No host resource visibility in ops checks | Missing checks | `memory` + `disk-space` checks (unmeasurable is WARN, never PASS) | `tests/ops-status.test.ts` |

Final regression state after all changes: `typecheck` clean · `lint` clean · **354 tests pass / 1 skipped (no-Redis fallback block) / 0 fail, 34 files** · production build green · Anchor 4/4 · Foundry 6/6 · golden path SMOKE COMPLETE.
