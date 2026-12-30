import { describe, expect, it } from "bun:test";
import { isBootstrapAdminEmail } from "@/lib/auth/bootstrap-admin";

describe("ADMIN_BOOTSTRAP_EMAIL matching", () => {
  it("matches the configured address case-insensitively and ignores whitespace", () => {
    const previous = process.env.ADMIN_BOOTSTRAP_EMAIL;
    process.env.ADMIN_BOOTSTRAP_EMAIL = " Owner@Example.com ";
    try {
      expect(isBootstrapAdminEmail("owner@example.com")).toBe(true);
      expect(isBootstrapAdminEmail("  OWNER@example.com ")).toBe(true);
      expect(isBootstrapAdminEmail("someone@example.com")).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.ADMIN_BOOTSTRAP_EMAIL;
      else process.env.ADMIN_BOOTSTRAP_EMAIL = previous;
    }
  });

  it("never matches when the bootstrap address is unset or empty", () => {
    const previous = process.env.ADMIN_BOOTSTRAP_EMAIL;
    try {
      delete process.env.ADMIN_BOOTSTRAP_EMAIL;
      expect(isBootstrapAdminEmail("owner@example.com")).toBe(false);
      process.env.ADMIN_BOOTSTRAP_EMAIL = "   ";
      expect(isBootstrapAdminEmail("owner@example.com")).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.ADMIN_BOOTSTRAP_EMAIL;
      else process.env.ADMIN_BOOTSTRAP_EMAIL = previous;
    }
  });
});
