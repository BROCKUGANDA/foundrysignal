import { NextResponse } from "next/server";
import { handler } from "@/lib/contracts/http";
import { completeSaml, completeSso } from "@/lib/auth/sso";
import { clientIp } from "@/lib/auth/client-ip";
import { constantTimeEqual } from "@/lib/auth/session";
import { AUTH_NEXT_COOKIE, AUTH_NEXT_COOKIE_PATH, decodeNextCookieValue } from "@/lib/contracts/redirect";

const CHALLENGE_COOKIE = "fs_oauth_challenge";
const WORKSPACE_COOKIE = "fs_mfa_workspace";
const INVITE_COOKIE = "fs_pending_invite";
const STATE_COOKIE = "fs_sso_state";
const STATE_COOKIE_PATH = "/api/v1/auth/sso";

interface SsoResult {
  userId: string;
  workspaceId: string | null;
  isNew: boolean;
  mfaRequired: boolean;
  challenge: string | null;
  inviteToken: string | null;
}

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

function finishResult(result: SsoResult, origin: string, nextPath: string | null, protocol: "OIDC" | "SAML"): NextResponse {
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
  void protocol;
  return redirect(nextPath ?? (result.isNew ? "/dashboard?sso=registered" : "/dashboard?sso=signin"), origin);
}

/** OIDC callback (GET) plus optional GET SAML response. */
export const GET = handler(async ({ req }) => {
  const origin = req.nextUrl.origin;
  const error = req.nextUrl.searchParams.get("error");
  const code = req.nextUrl.searchParams.get("code") ?? "";
  const state = req.nextUrl.searchParams.get("state") ?? "";
  const samlResponse = req.nextUrl.searchParams.get("SAMLResponse") ?? "";
  const relayState = req.nextUrl.searchParams.get("RelayState") ?? "";
  const stateCookie = req.cookies.get(STATE_COOKIE)?.value ?? "";
  const nextPath = decodeNextCookieValue(req.cookies.get(AUTH_NEXT_COOKIE)?.value);

  if (samlResponse) {
    if (!relayState || !stateCookie || !constantTimeEqual(stateCookie, relayState)) {
      return redirect("/auth?sso=error", origin);
    }
    try {
      const result = await completeSaml({ samlResponse, relayState, ip: clientIp(req) });
      return finishResult(result, origin, nextPath, "SAML");
    } catch {
      return redirect("/auth?sso=error", origin);
    }
  }

  if (error || !code || !state) {
    return redirect("/auth?sso=denied", origin);
  }
  if (!stateCookie || !constantTimeEqual(stateCookie, state)) {
    return redirect("/auth?sso=error", origin);
  }

  let result: SsoResult;
  try {
    result = await completeSso({ code, state, ip: clientIp(req) });
  } catch {
    // Never reflect provider error details or tokens into a browser redirect.
    return redirect("/auth?sso=error", origin);
  }
  return finishResult(result, origin, nextPath, "OIDC");
});

/** SAML 2.0 HTTP-POST binding callback (form fields SAMLResponse + RelayState). */
export const POST = handler(async ({ req }) => {
  const origin = req.nextUrl.origin;
  const stateCookie = req.cookies.get(STATE_COOKIE)?.value ?? "";
  const nextPath = decodeNextCookieValue(req.cookies.get(AUTH_NEXT_COOKIE)?.value);
  let samlResponse = "";
  let relayState = "";
  try {
    const form = await req.formData();
    samlResponse = String(form.get("SAMLResponse") ?? "");
    relayState = String(form.get("RelayState") ?? "");
  } catch {
    return redirect("/auth?sso=error", origin);
  }
  if (!samlResponse || !relayState || !stateCookie || !constantTimeEqual(stateCookie, relayState)) {
    return redirect("/auth?sso=error", origin);
  }
  try {
    const result = await completeSaml({ samlResponse, relayState, ip: clientIp(req) });
    return finishResult(result, origin, nextPath, "SAML");
  } catch {
    return redirect("/auth?sso=error", origin);
  }
});
