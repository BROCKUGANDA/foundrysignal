import { describe, expect, it } from "bun:test";
import { publicRequestOrigin, resolveAllowedOrigin } from "@/lib/domain/billing/origin";

describe("billing redirect origin", () => {
  it("uses the public Host header behind a proxy", () => {
    const req = {
      url: "http://localhost:10000/api/v1/billing/checkout",
      headers: new Headers({ host: "foundrysignal.onrender.com", "x-forwarded-proto": "https" }),
    };
    expect(publicRequestOrigin(req)).toBe("https://foundrysignal.onrender.com");
  });

  it("accepts a same-origin request on the deployed Render hostname", () => {
    const origin = publicRequestOrigin({
      url: "http://localhost:10000/api/v1/billing/checkout",
      headers: new Headers({ host: "foundrysignal.onrender.com", "x-forwarded-proto": "https" }),
    });
    expect(resolveAllowedOrigin("https://foundrysignal.onrender.com", origin)).toBe("https://foundrysignal.onrender.com");
  });

  it("rejects a cross-site Origin even when the Host header is public", () => {
    const origin = publicRequestOrigin({
      url: "http://localhost:10000/api/v1/billing/checkout",
      headers: new Headers({ host: "foundrysignal.onrender.com", "x-forwarded-proto": "https" }),
    });
    expect(() => resolveAllowedOrigin("https://evil.example", origin)).toThrow(/Origin is not allowed/);
  });

  it("keeps the configured canonical origin as the no-Origin fallback", () => {
    const previous = process.env.NEXT_PUBLIC_SITE_URL;
    process.env.NEXT_PUBLIC_SITE_URL = "https://foundrysignal.aiazimara.com";
    try {
      expect(resolveAllowedOrigin(null, "https://foundrysignal.onrender.com")).toBe("https://foundrysignal.aiazimara.com");
    } finally {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = previous;
    }
  });
});
