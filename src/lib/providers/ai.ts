// AI inference provider adapter.
//
// The research engine depends on this interface, never on a vendor SDK
// directly, so the inference provider is replaceable (directive: "keep AI
// inference providers replaceable"). The z-ai driver is the only
// implementation today; adding another is one class in this file.
//
// Server-only: never import this from client components.

import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

export interface ChatMessage {
  role: "assistant" | "user";
  content: string;
}

export interface AiProvider {
  readonly id: string;
  /** Whether the provider has everything it needs to serve a completion. */
  isConfigured(): boolean;
  /** Returns the model's raw text answer. Throws with an honest reason on failure. */
  complete(messages: ChatMessage[]): Promise<string>;
}

/**
 * The z-ai SDK reads a JSON `.z-ai-config` from the project, the home
 * directory or /etc (in that order) and supports no environment override.
 * A file counts only when it parses and carries both `baseUrl` and `apiKey`.
 */
export function findZaiConfigPath(): string | null {
  const candidates = [
    join(process.cwd(), ".z-ai-config"),
    join(homedir(), ".z-ai-config"),
    ...(process.platform === "win32" ? [] : [join("/etc", ".z-ai-config")]),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as { baseUrl?: unknown; apiKey?: unknown };
      if (typeof parsed.baseUrl === "string" && parsed.baseUrl && typeof parsed.apiKey === "string" && parsed.apiKey) {
        return path;
      }
    } catch {
      // Unreadable or invalid JSON: keep looking, the SDK would skip it too.
    }
  }
  return null;
}

class ZaiProvider implements AiProvider {
  readonly id = "z-ai-web-dev-sdk";

  isConfigured(): boolean {
    return findZaiConfigPath() !== null;
  }

  async complete(messages: ChatMessage[]): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error(
        "AI provider is not configured: no valid .z-ai-config (baseUrl + apiKey) in the project, home directory or /etc."
      );
    }
    // Dynamic import keeps the vendor SDK out of every route bundle that
    // merely reads capability state.
    const { default: ZAI } = await import("z-ai-web-dev-sdk");
    const zai = await ZAI.create();
    const completion = await zai.chat.completions.create({
      messages,
      thinking: { type: "disabled" },
    });
    return completion.choices[0]?.message?.content ?? "";
  }
}

const providers: AiProvider[] = [new ZaiProvider()];

/** The active provider: the first configured one, else the first (unconfigured) one. */
export function getAiProvider(): AiProvider {
  return providers.find((p) => p.isConfigured()) ?? providers[0];
}

/** True when any AI provider can serve a completion. Safe to call from a route handler. */
export function isAiConfigured(): boolean {
  return providers.some((p) => p.isConfigured());
}
