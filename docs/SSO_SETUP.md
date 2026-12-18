# SSO setup (OpenID Connect)

FoundrySignal supports enterprise single sign-on through any OIDC-compliant
identity provider (Okta, Microsoft Entra ID, Google Workspace, Auth0, Keycloak,
OneLogin, ...). The implementation lives in `src/lib/auth/sso.ts`.

## 1. Register the application with your IdP

- Application type: **Web application**
- Redirect / callback URI: `<NEXT_PUBLIC_SITE_URL>/api/v1/auth/sso/callback`
- Grant type: authorization code
- Scopes: `openid email profile`
- Signing: RS256 (the platform verifies the id_token against your JWKS)

Copy the issuer URL, client id and client secret.

## 2. Configure the environment

```dotenv
SSO_ISSUER_URL=https://your-idp.example.com
SSO_CLIENT_ID=...
SSO_CLIENT_SECRET=...
# Optional: only these email domains may sign in through SSO
SSO_ALLOWED_DOMAINS=yourcompany.com
# Optional: just-in-time provisioning into a workspace
SSO_DEFAULT_WORKSPACE_ID=<workspace id>
SSO_DEFAULT_ROLE=ANALYST   # OWNER | ADMIN | ANALYST | VIEWER
```

`/api/v1/capabilities` reports `sso.available: true` once the first three are
set, and the sign-in page then shows **Single sign-on (SSO)**.

## 3. Security properties (enforced in code and tests)

- State is 256-bit, stored hashed, single-use, 10-minute TTL.
- PKCE S256 and an OIDC `nonce` are bound to the state server-side.
- The id_token is verified locally: RS256 signature against the IdP JWKS,
  `iss`, `aud`, `exp`, `iat` and `nonce`. No unverified claims are trusted.
- Only a provider-asserted **verified** email identifies the account; domain
  allowlisting is applied when configured.
- Accounts with TOTP MFA still receive a second-factor challenge.
- `SSO_DEFAULT_ROLE` defaults to `ANALYST` when unset or invalid; `OWNER` must
  be configured deliberately.

## 4. Verify

1. `bun test tests/sso.test.ts` (10 tests, real RSA-signed tokens).
2. Start the app and click **Single sign-on (SSO)** on `/auth`.
3. Confirm the user lands signed in, the membership exists in the configured
   workspace, and `AUTH_SSO_SIGNIN` / `AUTH_SSO_REGISTER` appears in the audit log.

## 5. SCIM provisioning and what is not included

- **SCIM 2.0 Users provisioning is available** at `/api/v1/scim/v2/Users`
  (GET list with `userName eq` filter, POST create, GET/PATCH/PUT/DELETE by id).
  Authenticate with `Authorization: Bearer $SCIM_TOKEN`. New users join
  `SSO_DEFAULT_WORKSPACE_ID` (role `SSO_DEFAULT_ROLE`, default ANALYST).
  `active=false` and DELETE **suspend** the account and revoke its sessions;
  research records are never destroyed by an IdP.
- **SAML** is not supported (OIDC only).
- **SCIM Groups** are not supported: role changes are made in the workspace,
  and deprovisioning is driven by the IdP disabling the user.
