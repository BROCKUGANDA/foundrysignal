import { NextResponse } from "next/server";
import { ApiHttpError, handler } from "@/lib/contracts/http";
import { startSso } from "@/lib/auth/sso";
import { clientIp } from "@/lib/auth/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import { AUTH_NEXT_COOKIE, AUTH_NEXT_COOKIE_PATH, encodeNextCookieValue, safeNextPath } from "@/lib/contracts/redirect";

export const SSO_STATE_COOKIE = "fs_sso_state";
export const SSO_STATE_COOKIE_PATH = "/api/v1/auth/sso";

/** Begins the OIDC SSO flow. State, PKCE verifier and nonce are stored
 * server-side (hashed state) and bound to this browser by an HttpOnly cookie. */
export const GET = handler(async ({ req }) => {
  const inviteToken = req.nextUrl.searchParams.get("invite") ?? undefined;
  if (inviteToken && inviteToken.length > 512) {
    throw new ApiHttpError("VALIDATION_FAILED", "Invitation token is too long.", false);
  }
  const nextPath = safeNextPath(req.nextUrl.searchParams.get("next"));
  const quota = await rateLimit({ key: `sso-start:${clientIp(req)}`, limit: 30, windowMs: 60_000 });
  if (!quota.allowed) throw new ApiHttpError("RATE_LIMITED", "Too many sign-in attempts. Try again later.", true);
  const { url, state, protocol } = await startSso({ inviteToken });
  const response = NextResponse.redirect(url, { status: 303 });
  response.cookies.set(SSO_STATE_COOKIE, state, {
    httpOnly: true,
    // SAML HTTP-POST callbacks are cross-site POSTs; OIDC uses a top-level redirect.
    sameSite: protocol === "SAML" ? "none" : "lax",
    secure: process.env.NODE_ENV === "production",
    path: SSO_STATE_COOKIE_PATH,
    maxAge: 600,
  });
  if (nextPath) {
    response.cookies.set(AUTH_NEXT_COOKIE, encodeNextCookieValue(nextPath), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: AUTH_NEXT_COOKIE_PATH,
      maxAge: 600,
    });
  }
  return response;
});
