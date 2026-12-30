import { afterEach, describe, expect, test } from "bun:test";
import { decodeNextCookieValue, encodeNextCookieValue, safeNextPath } from "@/lib/contracts/redirect";
import { sendContactEmail } from "@/lib/domain/email/service";
import { hasPaidIntegrationAccess } from "@/lib/domain/billing/entitlements";

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_RESEND = process.env.RESEND_API_KEY;
const ORIGINAL_INBOX = process.env.CONTACT_INBOX;

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_RESEND === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = ORIGINAL_RESEND;
  if (ORIGINAL_INBOX === undefined) delete process.env.CONTACT_INBOX;
  else process.env.CONTACT_INBOX = ORIGINAL_INBOX;
});

describe("next redirect safety", () => {
  test("accepts same-origin app paths with query and preserves them", () => {
    expect(safeNextPath("/settings?checkout=TEAM")).toBe("/settings?checkout=TEAM");
    expect(safeNextPath("/ventures/demo?tab=evidence")).toBe("/ventures/demo?tab=evidence");
    expect(safeNextPath("/compare?slugs=a,b")).toBe("/compare?slugs=a,b");
  });

  test("cookie encoding round-trips validated paths", () => {
    const encoded = encodeNextCookieValue("/settings?checkout=TEAM");
    expect(encoded).not.toContain("?");
    expect(decodeNextCookieValue(encoded)).toBe("/settings?checkout=TEAM");
    expect(decodeNextCookieValue("not-base64-!!")).toBeNull();
  });

  test("rejects open redirects and loops", () => {
    for (const bad of [
      "https://evil.example/",
      "//evil.example/path",
      "/\\evil.example",
      "/auth",
      "/auth?next=/settings",
      "/api/v1/account",
      "/settings\nLocation:https://evil.example",
      "",
      null,
      undefined,
    ]) {
      expect(safeNextPath(bad as string | null | undefined)).toBeNull();
    }
  });
});

describe("paid integration entitlement", () => {
  test("boolean apiAccess is recognized with a positive call quota", () => {
    expect(hasPaidIntegrationAccess({ apiAccess: true, apiMonthlyCalls: 50000 })).toBe(true);
    expect(hasPaidIntegrationAccess({ apiAccess: false, apiMonthlyCalls: 0 })).toBe(false);
    expect(hasPaidIntegrationAccess({ apiAccess: true, apiMonthlyCalls: 0 })).toBe(false);
  });
});

describe("contact email delivery", () => {
  test("sends an escaped message to the support inbox with a single-line subject", async () => {
    process.env.RESEND_API_KEY = "re_test_contact";
    process.env.CONTACT_INBOX = "support@test.invalid";
    let captured: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: "email_contact_1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof globalThis.fetch;

    const result = await sendContactEmail({
      name: "Ada <script>",
      email: "ada@example.com",
      topic: "ENTERPRISE",
      subject: "Line one\r\nLine two",
      message: "Hello\n<b>world</b>",
    });
    expect(result.delivered).toBe(true);
    expect(result.provider).toBe("resend");
    expect(captured).not.toBeNull();
    expect(captured!.to).toEqual(["support@test.invalid"]);
    expect(String(captured!.subject)).toContain("Line one Line two");
    expect(String(captured!.subject)).not.toContain("\n");
    expect(String(captured!.html)).toContain("Ada &lt;script&gt;");
    expect(String(captured!.html)).toContain("&lt;b&gt;world&lt;/b&gt;");
    expect(String(captured!.html)).not.toContain("<script>");
  });

  test("reports honest failure when email is not configured", async () => {
    delete process.env.RESEND_API_KEY;
    const result = await sendContactEmail({
      name: "Ada",
      email: "ada@example.com",
      topic: "GENERAL",
      subject: "Hello",
      message: "This is a test message.",
    });
    expect(result.delivered).toBe(false);
    expect(result.provider).toBe("none");
    expect(result.reason).toBe("EMAIL_NOT_CONFIGURED");
  });
});
