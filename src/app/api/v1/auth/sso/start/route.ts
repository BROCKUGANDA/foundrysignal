import { NextResponse } from "next/server";
import { handler } from "@/lib/contracts/http";
import { startSso } from "@/lib/auth/sso";

/** Begins the OIDC SSO flow. State, PKCE verifier and nonce are stored
 * server-side (hashed state); nothing about the user is trusted from the URL
 * except an optional invitation token. */
export const GET = handler(async ({ req }) => {
  const inviteToken = req.nextUrl.searchParams.get("invite") ?? undefined;
  const { url } = await startSso({ inviteToken });
  return NextResponse.redirect(url, { status: 303 });
});
