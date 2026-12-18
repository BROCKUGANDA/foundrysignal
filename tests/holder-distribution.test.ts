// Holder-concentration summary: pure arithmetic over observed largest
// accounts. Percentages are relative to raw supply; unknown supply is null,
// never zero.

import { describe, expect, test } from "bun:test";
import { summarizeHolderDistribution } from "@/lib/providers/solana";

describe("summarizeHolderDistribution", () => {
  test("computes per-account and top-10 percentages", () => {
    const summary = summarizeHolderDistribution(
      [
        { address: "a", amount: "25" },
        { address: "b", amount: "25" },
        { address: "c", amount: "50" },
      ],
      "200",
    );
    expect(summary.topHolders.map((h) => h.percent)).toEqual([12.5, 12.5, 25]);
    expect(summary.top10Percent).toBe(50);
  });

  test("top-10 caps at ten accounts", () => {
    const accounts = Array.from({ length: 15 }, (_, i) => ({ address: `a${i}`, amount: "10" }));
    const summary = summarizeHolderDistribution(accounts, "150");
    expect(summary.topHolders.length).toBe(15);
    expect(summary.top10Percent).toBeCloseTo(66.67, 1);
  });

  test("unknown or zero supply yields null percentages, never zero", () => {
    expect(summarizeHolderDistribution([{ address: "a", amount: "5" }], null).topHolders[0].percent).toBeNull();
    expect(summarizeHolderDistribution([{ address: "a", amount: "5" }], "0").top10Percent).toBeNull();
  });

  test("a malformed amount never throws", () => {
    const summary = summarizeHolderDistribution([{ address: "a", amount: "not-a-number" }], "100");
    expect(summary.topHolders[0].percent).toBeNull();
  });
});
