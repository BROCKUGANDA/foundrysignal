// Shared JSON-shape guard for untrusted object payloads.
// Field-level validation remains the caller's responsibility.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses stored JSON without throwing; returns undefined for malformed/empty input. */
export function tryParseJson<T = unknown>(raw: string | null | undefined): T | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

/** Parses stored JSON and falls back when the row is empty or malformed. */
export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  const parsed = tryParseJson<T>(raw);
  return parsed === undefined ? fallback : parsed;
}
