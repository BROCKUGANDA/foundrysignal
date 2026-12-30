// AI inference provider adapter.
//
// The research engine depends on this interface, never on a vendor SDK
// directly, so the inference provider is replaceable (directive: "keep AI
// inference providers replaceable"). Supported drivers:
//   1. Any OpenAI-compatible chat-completions endpoint (AI_BASE_URL + AI_API_KEY)
//   2. Cloudflare Workers AI (reuses CLOUDFLARE_API_TOKEN; no extra secret)
//   3. GitHub Models (reuses GITHUB_TOKEN; no extra secret)
//   4. z-ai-web-dev-sdk (.z-ai-config file)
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

const COMPLETION_TIMEOUT_MS = 60_000;

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
}

async function requestChatCompletion(input: {
  endpoint: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  maxTokens?: number;
}): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), COMPLETION_TIMEOUT_MS);
  try {
    const response = await fetch(input.endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model: input.model,
        messages: input.messages,
        temperature: 0.1,
        max_tokens: input.maxTokens ?? 4096,
      }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`AI provider returned HTTP ${response.status}: ${text.slice(0, 240)}`);
    }
    let parsed: ChatCompletionResponse;
    try {
      parsed = JSON.parse(text) as ChatCompletionResponse;
    } catch {
      throw new Error("AI provider returned a non-JSON response.");
    }
    const content = parsed.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("AI provider returned an empty completion.");
    }
    return content;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("AI provider request timed out.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeChatEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  return `${trimmed}/chat/completions`;
}

class OpenAiCompatibleProvider implements AiProvider {
  readonly id = "openai-compatible";

  isConfigured(): boolean {
    return !!(process.env.AI_BASE_URL?.trim() && process.env.AI_API_KEY?.trim());
  }

  async complete(messages: ChatMessage[]): Promise<string> {
    const baseUrl = process.env.AI_BASE_URL?.trim();
    const apiKey = process.env.AI_API_KEY?.trim();
    const model = process.env.AI_MODEL?.trim() || "gpt-4o-mini";
    if (!baseUrl || !apiKey) {
      throw new Error("AI provider is not configured: set AI_BASE_URL and AI_API_KEY.");
    }
    return requestChatCompletion({ endpoint: normalizeChatEndpoint(baseUrl), apiKey, model, messages });
  }
}

class CloudflareWorkersAiProvider implements AiProvider {
  readonly id = "cloudflare-workers-ai";

  isConfigured(): boolean {
    return !!process.env.CLOUDFLARE_API_TOKEN?.trim();
  }

  private async accountId(token: string): Promise<string> {
    const configured = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    if (configured) return configured;
    const response = await fetch("https://api.cloudflare.com/client/v4/accounts", {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Cloudflare account lookup returned HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    let parsed: { success?: boolean; result?: Array<{ id?: string }> };
    try {
      parsed = JSON.parse(text) as { success?: boolean; result?: Array<{ id?: string }> };
    } catch {
      throw new Error("Cloudflare account lookup returned invalid JSON.");
    }
    const id = parsed.result?.find((a) => typeof a.id === "string" && a.id)?.id;
    if (!id) throw new Error("Cloudflare account lookup returned no account; set CLOUDFLARE_ACCOUNT_ID.");
    return id;
  }

  async complete(messages: ChatMessage[]): Promise<string> {
    const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
    if (!token) throw new Error("Cloudflare Workers AI is not configured: set CLOUDFLARE_API_TOKEN.");
    const account = await this.accountId(token);
    const model = process.env.CLOUDFLARE_AI_MODEL?.trim() || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), COMPLETION_TIMEOUT_MS);
    try {
      const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/${model}`, {
        method: "POST",
        signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ messages, temperature: 0.1, max_tokens: 4096 }),
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`Cloudflare Workers AI returned HTTP ${response.status}: ${text.slice(0, 240)}`);
      }
      let parsed: {
        success?: boolean;
        result?: { choices?: Array<{ message?: { content?: unknown } }>; response?: unknown };
      };
      try {
        parsed = JSON.parse(text) as typeof parsed;
      } catch {
        throw new Error("Cloudflare Workers AI returned a non-JSON response.");
      }
      if (parsed.success === false) {
        throw new Error(`Cloudflare Workers AI failed: ${text.slice(0, 240)}`);
      }
      const choice = parsed.result?.choices?.[0]?.message?.content;
      const fallback = parsed.result?.response;
      const content = typeof choice === "string" ? choice : typeof fallback === "string" ? fallback : "";
      if (!content.trim()) throw new Error("Cloudflare Workers AI returned an empty completion.");
      return content;
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error("Cloudflare Workers AI request timed out.");
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

class GitHubModelsProvider implements AiProvider {
  readonly id = "github-models";

  isConfigured(): boolean {
    return !!process.env.GITHUB_TOKEN?.trim();
  }

  async complete(messages: ChatMessage[]): Promise<string> {
    const token = process.env.GITHUB_TOKEN?.trim();
    if (!token) {
      throw new Error("GitHub Models provider is not configured: set GITHUB_TOKEN.");
    }
    const model = process.env.GITHUB_MODEL?.trim() || "openai/gpt-4o-mini";
    // GitHub Models uses an OpenAI-compatible chat completions endpoint. Per-
    // request max_tokens is capped lower than some models' defaults to keep
    // the 11-section research report comfortably within the free tier.
    return requestChatCompletion({
      endpoint: "https://models.github.ai/inference/chat/completions",
      apiKey: token,
      model,
      messages,
      maxTokens: 4096,
    });
  }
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

const providers: AiProvider[] = [
  new OpenAiCompatibleProvider(),
  new CloudflareWorkersAiProvider(),
  new GitHubModelsProvider(),
  new ZaiProvider(),
];

/** The active provider: the first configured one, else the first (unconfigured) one. */
export function getAiProvider(): AiProvider {
  return providers.find((p) => p.isConfigured()) ?? providers[0];
}

/** True when any AI provider can serve a completion. Safe to call from a route handler. */
export function isAiConfigured(): boolean {
  return providers.some((p) => p.isConfigured());
}
