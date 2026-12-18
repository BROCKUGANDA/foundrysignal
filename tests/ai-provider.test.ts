import { describe, it, expect } from "bun:test";
import { findZaiConfigPath, getAiProvider, isAiConfigured } from "@/lib/providers/ai";

describe("AI provider adapter", () => {
  it("reports configuration state consistently with the resolved config file", () => {
    expect(isAiConfigured()).toBe(findZaiConfigPath() !== null);
  });

  it("refuses to complete without configuration instead of calling the vendor SDK", async () => {
    if (isAiConfigured()) return; // on a configured machine the real call path is exercised by smoke runs
    await expect(getAiProvider().complete([{ role: "user", content: "ping" }])).rejects.toThrow(/not configured/);
  });

  it("never exposes a configured provider id that is empty", () => {
    expect(getAiProvider().id.length).toBeGreaterThan(0);
  });
});
