// Safe internal redirect target shared by client auth flows and server OAuth/SSO routes.
// Accepts only same-origin app paths; rejects protocol-relative, absolute, control,
// whitespace, and auth-route targets that would loop or enable open redirects.

const MAX_NEXT_LENGTH = 512;

export function safeNextPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_NEXT_LENGTH) return null;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  if (/[\u0000-\u001f\u007f\s\\"]/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed, "https://localhost");
  } catch {
    return null;
  }
  if (url.origin !== "https://localhost") return null;
  if (url.pathname === "/auth" || url.pathname.startsWith("/auth/")) return null;
  if (url.pathname.startsWith("/api/")) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

export const AUTH_NEXT_COOKIE = "fs_auth_next";
export const AUTH_NEXT_COOKIE_PATH = "/api/v1/auth";

/** Opaque cookie encoding so arbitrary validated paths survive cookie parsing. */
export function encodeNextCookieValue(path: string): string {
  return Buffer.from(path, "utf8").toString("base64url");
}

export function decodeNextCookieValue(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return safeNextPath(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}
