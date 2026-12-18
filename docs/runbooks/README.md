# Incident runbooks

Short, actionable procedures for the incidents named in `docs/SECURITY_MODEL.md`.
They assume access to the deployment host and its environment. Commands that
change data are marked; when in doubt, stop and preserve logs before acting.

| Runbook | Use when |
| --- | --- |
| [auth-compromise.md](auth-compromise.md) | A session, password, wallet, MFA secret or API token may be stolen. |
| [provider-outage.md](provider-outage.md) | Solana RPC, Jupiter, GitHub, Helius or the AI provider is down or degraded. |
| [data-corruption.md](data-corruption.md) | Bad writes, a failed migration, or a database that will not start. |
| [ai-failure.md](ai-failure.md) | The analyst produces wrong, unsafe or fabricated-looking output. |

## First five minutes, any incident

1. Note the time, the symptom and who is affected (`GET /api/v1/ops/status` or `bun run ops:check`).
2. Do not delete logs, restart blindly, or "fix" data before capturing the state.
3. If money or credentials may be involved, prefer containing access over keeping the service up.
4. Write down each action you take, with timestamps. `AuditEvent` records application
   actions, but operator actions on the host are only in your notes and the shell history.

The ops check is read-only. `OPS_ALERT_WEBHOOK_URL`, when set, notifies the
webhook on a FAIL. Warnings do not fail the command.
