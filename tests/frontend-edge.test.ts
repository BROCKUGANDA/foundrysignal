import { afterEach, describe, expect, test } from "bun:test";
import { api, ApiClientError } from "@/lib/client/api";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockFetch(status: number, body: string) {
  globalThis.fetch = (async () =>
    new Response(body, { status, headers: { "Content-Type": "text/html" } })) as unknown as typeof fetch;
}

async function captureError(promise: Promise<unknown>): Promise<ApiClientError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiClientError);
    return err as ApiClientError;
  }
  throw new Error("Expected request to reject");
}

describe("API client non-JSON responses", () => {
  test("5xx HTML response becomes retryable UPSTREAM", async () => {
    mockFetch(500, "<html>upstream down</html>");
    const err = await captureError(api.get("/api/v1/test"));
    expect(err.code).toBe("UPSTREAM");
    expect(err.retryable).toBe(true);
    expect(err.status).toBe(500);
  });

  test("429 HTML response becomes retryable UPSTREAM", async () => {
    mockFetch(429, "slow down");
    const err = await captureError(api.get("/api/v1/test"));
    expect(err.code).toBe("UPSTREAM");
    expect(err.retryable).toBe(true);
  });

  test("4xx HTML response becomes non-retryable INVALID_RESPONSE", async () => {
    mockFetch(404, "not found");
    const err = await captureError(api.get("/api/v1/test"));
    expect(err.code).toBe("INVALID_RESPONSE");
    expect(err.retryable).toBe(false);
  });
});
