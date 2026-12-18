# Demo mode (role sandbox)

Demo mode is an **isolated preview environment** for exploring the platform as any
RBAC role. It is not authentication and it is not connected to production state.

## Entry points

- `/demo` — role picker (one click per role)
- "Explore the platform in demo mode" link on the sign-in page

## Isolation guarantees

| Concern | Demo behaviour |
| --- | --- |
| Authentication | No password, no cookie, no session row, no `fs:unauthorized` handling. Role is a `sessionStorage` flag only. |
| Database | No reads or writes. All data comes from `src/lib/demo/data.ts`. |
| Provider APIs | No fetch at all while demo is active (`src/lib/demo/api.ts` answers every `/api/v1/*` request locally). |
| Jobs / email / audit | Nothing is queued, nothing is sent, no audit event is written. |
| Trading | Order intents and trades are fabricated in-memory; nothing is signed by a wallet or broadcast. |
| Report export | Markdown is generated locally as a blob; the streaming export endpoint is never called. |
| Real account state | Real queries are disabled while the sandbox is active; exiting clears React Query state. |

The one client boundary is `request()` in `src/lib/client/api.ts`: when demo is
active it delegates to `demoRequest()` and never calls `fetch`. There is no
server-side demo route, no seed account and no privileged credential.

## Roles and landing views

| Demo role | Platform role | Workspace role | Lands on |
| --- | --- | --- | --- |
| Platform administrator | `PLATFORM_ADMIN` | `OWNER` | Administration |
| Moderator | `MODERATOR` | `ADMIN` | Administration |
| Workspace owner | `USER` | `OWNER` | Workspace dashboard |
| Workspace admin | `USER` | `ADMIN` | Workspace dashboard |
| Analyst | `USER` | `ANALYST` | AI analyst |
| Viewer | `USER` | `VIEWER` | Watchlists |
| Founder (viewer) | `USER` | `VIEWER` | Discover |
| Limited partner (viewer) | `USER` | `VIEWER` | Markets |

Navigation, dashboard copy and the simulations controls follow
`getRoleWorkspace(account)` plus the explicit permission flags in
`src/lib/demo/roles.ts`, so viewers cannot start sessions or record trades.
Server-side authorization is unchanged; these permissions only gate the
simulated UI.

## Simulations

The **Simulations** view (available only in demo mode) offers:

- a simulated research session runner backed by in-memory session records;
- a simulated trade blotter backed by in-memory order intents and trades.

Every page in demo mode carries a persistent "Demo mode" banner with the active
role, a **Switch role** action and an **Exit demo** action. Exiting resets all
simulated state and returns to the role picker; it does not sign anything out,
because no sign-in ever occurred.
