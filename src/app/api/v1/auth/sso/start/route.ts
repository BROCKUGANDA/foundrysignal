import { NextResponse } from "next/server";
import { ApiHttpError, handler } from "@/lib/contracts/http";
import { startSso } from "@/lib/auth/sso";
import { clientIp } from "@/lib/auth/client-ip";
import { rateLimit } from "@/lib/rate-limit";

export const SSO_STATE_COOKIE = "fs_sso_state";
export const SSO_STATE_COOKIE_PATH = "/api/v1/auth/sso";

/** Begins the OIDC SSO flow. State, PKCE verifier and nonce are stored
 * server-side (hashed state) and bound to this browser by an HttpOnly cookie. */
export const GET = handler(async ({ req }) => {
  const inviteToken = req.nextUrl.searchParams.get("invite") ?? undefined;
  if (inviteToken && inviteToken.length > 512) {
    throw new ApiHttpError("VALIDATION_FAILED", "Invitation token is too long.", false);
  }
  const quota = await rateLimit({ key: `sso-start:${clientIp(req)}`, limit: 30, windowMs: 60_000 });
  if (!quota.allowed) throw new ApiHttpError("RATE_LIMITED", "Too many sign-in attempts. Try again later.", true);
  const { url, state } = await startSso({ inviteToken });
  const response = NextResponse.redirect(url, { status: 303 });
  response.cookies.set(SSO_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: SSO_STATE_COOKIE_PATH,
    maxAge: 600,
  });
  return response;
});
