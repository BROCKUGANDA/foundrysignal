// Audit text must survive clients that cannot represent Unicode.
import { describe, expect, test } from "bun:test";
import { asciiSafe } from "@/lib/domain/shared/audit";

describe("asciiSafe", () => {
  test("transliterates common typographic characters", () => {
    expect(asciiSafe("APPROVED → REJECTED")).toBe("APPROVED -> REJECTED");
    expect(asciiSafe("a · b — c…")).toBe("a - b - c...");
    expect(asciiSafe("“quoted” ‘single’")).toBe('"quoted" \'single\'');
  });

  test("leaves plain ASCII untouched", () => {
    const text = "Membership role changed ANALYST -> ADMIN (user@example.com)";
    expect(asciiSafe(text)).toBe(text);
  });

  test("replaces characters it cannot transliterate instead of dropping them", () => {
    expect(asciiSafe("تجربة")).toBe("?????");
  });
});
