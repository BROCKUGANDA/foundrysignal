import { NextResponse } from "next/server";
import { handler } from "@/lib/contracts/http";
import { completeOAuth } from "@/lib/auth/oauth";
import { clientIp } from "@/lib/auth/client-ip";
import { constantTimeEqual } from "@/lib/auth/session";
import { AUTH_NEXT_COOKIE, AUTH_NEXT_COOKIE_PATH, decodeNextCookieValue } from "@/lib/contracts/redirect";

const CHALLENGE_COOKIE = "fs_oauth_challenge";
const WORKSPACE_COOKIE = "fs_mfa_workspace";
const INVITE_COOKIE = "fs_pending_invite";
const STATE_COOKIE = "fs_oauth_state";
const STATE_COOKIE_PATH = "/api/v1/auth/oauth";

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
  response.cookies.set(AUTH_NEXT_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: AUTH_NEXT_COOKIE_PATH,
    maxAge: 0,
  });
  return response;
}

/** Provider callback. The `code` and `state` are consumed once; no provider
 * token or user data is ever placed in the redirect URL. */
export const GET = handler(async ({ req }) => {
  const parts = req.nextUrl.pathname.split("/").filter(Boolean);
  const provider = parts.slice(-2, -1)[0] ?? "";
  const origin = req.nextUrl.origin;
  const error = req.nextUrl.searchParams.get("error");
  const code = req.nextUrl.searchParams.get("code") ?? "";
  const state = req.nextUrl.searchParams.get("state") ?? "";
  const stateCookie = req.cookies.get(STATE_COOKIE)?.value ?? "";
  const nextPath = decodeNextCookieValue(req.cookies.get(AUTH_NEXT_COOKIE)?.value);

  if (error || !code || !state) {
    return redirect("/auth?oauth=denied", origin);
  }
  if (!stateCookie || !constantTimeEqual(stateCookie, state)) {
    return redirect("/auth?oauth=error", origin);
  }

  let result;
  try {
    result = await completeOAuth({ provider, code, state, ip: clientIp(req) });
  } catch {
    // Never reflect provider error details or tokens into a browser redirect.
    return redirect("/auth?oauth=error", origin);
  }

  if (result.mfaRequired && result.challenge) {
    const mfaPath = `/auth?mode=mfa${nextPath ? `&next=${encodeURIComponent(nextPath)}` : ""}`;
    const response = redirect(mfaPath, origin);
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

  return redirect(nextPath ?? (result.isNew ? "/dashboard?oauth=registered" : "/dashboard?oauth=signin"), origin);
});
