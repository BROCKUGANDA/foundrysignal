// Documentation/integrity artifacts the product points at must actually exist.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

describe("security disclosure artifacts", () => {
  test("security.txt is RFC 9116 shaped and not expired", () => {
    const path = join(ROOT, "public/.well-known/security.txt");
    expect(existsSync(path)).toBe(true);
    const text = readFileSync(path, "utf8");
    expect(text).toMatch(/^Contact: mailto:/m);
    const expires = text.match(/^Expires:\s*(.+)$/m)?.[1];
    expect(expires).toBeTruthy();
    expect(new Date(expires as string).getTime()).toBeGreaterThan(Date.now());
  });

  test("every runbook named in the security model exists", () => {
    for (const name of ["README", "auth-compromise", "provider-outage", "data-corruption", "ai-failure"]) {
      expect(existsSync(join(ROOT, "docs/runbooks", `${name}.md`))).toBe(true);
    }
  });
});
