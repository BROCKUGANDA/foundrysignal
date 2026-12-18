// Metrics exposition format: Prometheus text 0.0.4 must be parseable and
// stable. DB-backed gauges run against the real database.

import { afterAll, describe, expect, test } from "bun:test";
import { collectMetrics } from "@/lib/ops/metrics";
import { db } from "@/lib/db";

afterAll(async () => {
  await db.$disconnect();
});

describe("metrics exposition", () => {
  test("emits valid Prometheus text with HELP/TYPE pairs", async () => {
    const text = await collectMetrics();
    expect(text.endsWith("\n")).toBe(true);
    expect(text).toContain("# HELP foundrysignal_up ");
    expect(text).toContain("# TYPE foundrysignal_up gauge");
    expect(text).toContain("foundrysignal_up 1");
    expect(text).toContain("# TYPE foundrysignal_jobs gauge");
    expect(text).toMatch(/foundrysignal_jobs\{status="[A-Z]+"\} \d+/);
    expect(text).toContain("foundrysignal_db_up 1");
  });

  test("every sample line parses as name{labels} value", async () => {
    const text = await collectMetrics();
    const sampleLines = text.split("\n").filter((l) => l && !l.startsWith("#"));
    for (const l of sampleLines) {
      expect(l).toMatch(/^[a-zA-Z_:][a-zA-Z0-9_:]*(\{[^}]*\})? -?\d+(\.\d+)?(e[+-]?\d+)?$/);
    }
    expect(sampleLines.length).toBeGreaterThan(5);
  });
});
