import { NextResponse } from "next/server";
import { handler } from "@/lib/contracts/http";
import { completeSso } from "@/lib/auth/sso";
import { clientIp } from "@/lib/auth/client-ip";

const CHALLENGE_COOKIE = "fs_oauth_challenge";

function destination(pathAndQuery: string, fallbackOrigin: string): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "");
  return `${configured ?? fallbackOrigin}${pathAndQuery}`;
}

/** SSO callback. `code` and `state` are consumed once; no provider token or
 * identity data is ever placed in the redirect URL. */
export const GET = handler(async ({ req }) => {
  const origin = req.nextUrl.origin;
  const error = req.nextUrl.searchParams.get("error");
  const code = req.nextUrl.searchParams.get("code") ?? "";
  const state = req.nextUrl.searchParams.get("state") ?? "";

  if (error || !code || !state) {
    return NextResponse.redirect(destination("/auth?sso=denied", origin), { status: 303 });
  }

  let result;
  try {
    result = await completeSso({ code, state, ip: clientIp(req) });
  } catch {
    // Never reflect provider error details or tokens into a browser redirect.
    return NextResponse.redirect(destination("/auth?sso=error", origin), { status: 303 });
  }

  if (result.mfaRequired && result.challenge) {
    const response = NextResponse.redirect(destination("/auth?mode=mfa", origin), { status: 303 });
    response.cookies.set(CHALLENGE_COOKIE, result.challenge, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 300,
    });
    return response;
  }

  return NextResponse.redirect(destination(result.isNew ? "/?sso=registered" : "/?sso=signin", origin), {
    status: 303,
  });
});
