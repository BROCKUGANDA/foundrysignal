// Shared JSON-shape guard for untrusted object payloads.
// Field-level validation remains the caller's responsibility.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
