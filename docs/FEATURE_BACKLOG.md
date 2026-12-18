# FoundrySignal feature backlog

A prioritized program of work, not a wish list. Every item is a real capability
with an acceptance condition. Status legend: **[x] shipped**, **[~] partial**,
**[ ] planned**. Items marked *(external)* cannot be completed by engineering
alone.

## A. Research core
- [x] Venture intake with real collectors (website, GitHub, Solana mint, Jupiter market)
- [x] Evidence records with provider, timestamp, content hash and classification
- [x] Claim canonicalization and verification state machine
- [x] AI research analyst with citation validation against retrieved evidence
- [x] Research report history, versions and markdown export
- [x] Venture comparison by consistent dimensions
- [x] Watchlists, saved searches and alert rules
- [ ] Evidence freshness decay badges and auto-refresh rules
- [ ] Semantic retrieval (pgvector) over evidence passages
- [ ] Contradiction timeline view (when evidence flipped)
- [ ] Research templates per sector (DeFi, infra, gaming, RWA)

## B. Founder and developer intelligence
- [x] Founder profiles with explicit attribution confidence and disputes
- [x] Repository observations (releases, contributors, languages, commits)
- [x] Founder attribution never inferred from names
- [ ] Contributor identity resolution across repositories
- [ ] Commit-quality heuristics (test coverage files, docs churn)
- [ ] Package-registry publication tracking (npm, crates.io)

## C. Onchain and markets
- [x] SPL Token and Token-2022 mint decoding, authorities, supply, extensions
- [x] Stablecoin identity by canonical mint
- [x] Token-2022 feature explanations for tokenized assets
- [x] Jupiter price/liquidity snapshots with asOf provenance
- [x] Multi-cluster profiles (mainnet / devnet / testnet) with practice isolation
- [x] Wallet Standard connection and SIWS sign-in
- [x] Jupiter quote preview and gated order intents
- [x] Holder-distribution collection via indexed provider
- [ ] Liquidity-pool discovery across DEXs
- [ ] Token authority change alerts
- [ ] Trading execution *(external: four human review gates)*

## D. Attestations and issuer ecosystem
- [x] SAS credential/schema binding and attestation explorer
- [x] Optional EVM evidence mirror
- [x] Issuer portal with admin review
- [ ] Mainnet deployment of the evidence registry *(external: audit + upgrade authority)*
- [ ] Attestation revocation UI

## E. Collaboration and workspaces
- [x] Workspace roles (OWNER/ADMIN/ANALYST/VIEWER) and invitations
- [x] Research rooms with assignments, activity and members
- [ ] Room comment threads with mentions
- [ ] Approval workflow on shared reports
- [x] Diff view between report versions (API; UI pending)

## F. Enterprise identity and governance
- [x] TOTP MFA, OAuth sign-in, SIWS wallet sign-in
- [x] OIDC SSO with local id_token verification, domain allowlist, JIT provisioning
- [x] Platform audit-log export (JSON/CSV)
- [x] SCIM user provisioning (Users resource; Groups not supported)
- [ ] SAML SSO
- [ ] Workspace-scoped audit export (needs workspace scoping on AuditEvent)
- [ ] Data residency options *(external: infrastructure)*
- [ ] DPA and subprocessor documents *(external: legal)*

## G. Security and compliance
- [x] CSP nonce, SSRF guards, CSRF origin checks, write rate limiting
- [x] Secret scanning and dependency audit in CI
- [x] Terms clickwrap with server-enforced consent gate
- [x] Account data export and deletion
- [ ] External penetration test *(external)*
- [ ] SOC 2 Type I → II *(external: auditor)*
- [ ] WCAG 2.2 AA audit *(external)*
- [ ] SBOM generation per release

## H. Operations and reliability
- [x] Durable job queue with leases, retries, dead letters
- [x] Redis wake channel and verified standalone worker
- [x] Health, capabilities, ops status with AI/memory/disk checks
- [x] Backup script and executed restore drill
- [x] Prometheus metrics endpoint (`/api/v1/ops/metrics`)
- [x] Retention sweeper (sessions, tokens, jobs, deliveries, metering)
- [x] Incident runbooks (AI failure, auth compromise, data corruption, provider outage)
- [ ] SLA, status page and on-call rotation *(operator input)*
- [ ] APM/tracing backend *(external: vendor choice)*
- [ ] Load/soak test in the real deployment environment

## I. Commercial platform
- [x] Plans, entitlements, Stripe integration, USDC checkout with watcher
- [x] Developer API keys with scopes, metering and quotas
- [x] Signed outbound webhooks with retries and dead-letter
- [x] Explorer AI trial (2 runs / 30 days)
- [~] Seat management: enforcement on invites + seat-usage API (UI pending)
- [~] Usage dashboards per API key (aggregation API shipped; UI pending)
- [ ] Invoicing for enterprise deals *(external)*
- [ ] Public research publication program

## J. Product experience
- [x] Full state coverage (loading, empty, partial, stale, error, degraded)
- [x] Responsive shell with mobile tab bar and command palette
- [x] Demo role sandbox isolated from production state
- [x] Dark/light themes with contrast-verified tokens
- [ ] Visual regression harness
- [ ] Storybook for the design system
- [ ] PDF report export
- [ ] Onboarding checklist tied to first dossier

## K. Data quality
- [ ] Source reliability history per provider
- [ ] Automated stale-source reaping with owner notification
- [ ] Dedup jobs for repositories and founders across ventures
- [ ] Evidence quality report per venture
