# Runbook: auth compromise

Suspected stolen session cookie, password, wallet key, MFA secret or API token.

## Contain

1. **Revoke sessions.** Sessions are rows in `Session` (`revokedAt`). For one user:
   `UPDATE "Session" SET "revokedAt" = now() WHERE "userId" = '<id>' AND "revokedAt" IS NULL;`
   For everyone (last resort): the same statement without the user filter.
2. **Force a credential change.** A password reset revokes all sessions for the
   account (`POST /api/v1/auth/request-reset` → emailed link → `POST /api/v1/auth/reset`).
3. **Disable MFA if the secret is stolen** (Settings → Security, or admin action).
   Re-enrollment is required. Enrolled accounts fail closed without the key.
4. **Rotate host secrets** the attacker could reach: `DATABASE_URL`,
   `RESEND_API_KEY`, `GITHUB_TOKEN`, `HELIUS_API_KEY`, `SOLANA_RPC_URL`,
   `MFA_ENCRYPTION_KEY`, OAuth client secrets, Stripe keys, `PAYOUT_WALLET`
   (a new destination requires an operator decision and a config change).
   Remember: rotating `MFA_ENCRYPTION_KEY` invalidates every enrolled MFA secret.
5. If a signing wallet is compromised, move funds with the wallet owner. The
   platform never holds signing material.

## Investigate

- `AuditEvent` for `AUTH_LOGIN`, `AUTH_PASSWORD_RESET`, `AUTH_REGISTER`,
  `ADMIN_ACTION`, `TRADING_EXECUTION` around the suspected time.
- The proxy/access logs for the source IPs. Client IP comes from the trusted
  proxy; do not trust `X-Forwarded-For` when the API is exposed directly.
- `VerificationToken` rows issued for the account (password resets, MFA challenges).

## Recover

- Confirm the owner can sign in, MFA is re-enrolled, and no unknown sessions remain.
- Record the incident, scope, rotated credentials and follow-up actions in the
  audit log via an admin note where the product supports it, and in `docs/`.

## Do not

- Do not email a password or token.
- Do not keep the compromised session alive "to watch the attacker" without a
  written plan and legal guidance.
