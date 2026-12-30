import { describe, expect, it } from "bun:test";
import { findZaiConfigPath, getAiProvider, isAiConfigured } from "@/lib/providers/ai";

describe("AI provider adapter", () => {
  it("reports configured only when a usable driver exists", () => {
    const hasEnvProvider = !!(process.env.AI_BASE_URL && process.env.AI_API_KEY);
    const hasCloudflareAi = !!process.env.CLOUDFLARE_API_TOKEN;
    const hasGithubModels = !!process.env.GITHUB_TOKEN;
    expect(isAiConfigured()).toBe(
      findZaiConfigPath() !== null || hasEnvProvider || hasCloudflareAi || hasGithubModels,
    );
  });

  it("fails clearly when unconfigured", async () => {
    if (isAiConfigured()) return; // on a configured machine the real call path is exercised by smoke runs
    await expect(getAiProvider().complete([{ role: "user", content: "ping" }])).rejects.toThrow(/not configured/);
  });

  it("exposes a stable provider id", () => {
    expect(getAiProvider().id.length).toBeGreaterThan(0);
  });
});
