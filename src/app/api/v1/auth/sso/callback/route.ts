import { NextResponse } from "next/server";
import { handler } from "@/lib/contracts/http";
import { completeSso } from "@/lib/auth/sso";
import { clientIp } from "@/lib/auth/client-ip";
import { constantTimeEqual } from "@/lib/auth/session";

const CHALLENGE_COOKIE = "fs_oauth_challenge";
const WORKSPACE_COOKIE = "fs_mfa_workspace";
const INVITE_COOKIE = "fs_pending_invite";
const STATE_COOKIE = "fs_sso_state";
const STATE_COOKIE_PATH = "/api/v1/auth/sso";

function destination(pathAndQuery: string, fallbackOrigin: string): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "");
  return `${configured ?? fallbackOrigin}${pathAndQuery}`;
}

function redirect(pathAndQuery: string, origin: string): NextResponse {
  const response = NextResponse.redirect(destination(pathAndQuery, origin), { status: 303 });
  response.cookies.set(STATE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: STATE_COOKIE_PATH,
    maxAge: 0,
  });
  return response;
}

/** SSO callback. `code` and `state` are consumed once; no provider token or
 * identity data is ever placed in the redirect URL. */
export const GET = handler(async ({ req }) => {
  const origin = req.nextUrl.origin;
  const error = req.nextUrl.searchParams.get("error");
  const code = req.nextUrl.searchParams.get("code") ?? "";
  const state = req.nextUrl.searchParams.get("state") ?? "";
  const stateCookie = req.cookies.get(STATE_COOKIE)?.value ?? "";

  if (error || !code || !state) {
    return redirect("/auth?sso=denied", origin);
  }
  if (!stateCookie || !constantTimeEqual(stateCookie, state)) {
    return redirect("/auth?sso=error", origin);
  }

  let result;
  try {
    result = await completeSso({ code, state, ip: clientIp(req) });
  } catch {
    // Never reflect provider error details or tokens into a browser redirect.
    return redirect("/auth?sso=error", origin);
  }

  if (result.mfaRequired && result.challenge) {
    const response = redirect("/auth?mode=mfa", origin);
    response.cookies.set(CHALLENGE_COOKIE, result.challenge, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 300,
    });
    if (result.workspaceId) {
      response.cookies.set(WORKSPACE_COOKIE, result.workspaceId, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 300,
      });
    }
    if (result.inviteToken) {
      response.cookies.set(INVITE_COOKIE, result.inviteToken, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 600,
      });
    }
    return response;
  }

  return redirect(result.isNew ? "/dashboard?sso=registered" : "/dashboard?sso=signin", origin);
});
