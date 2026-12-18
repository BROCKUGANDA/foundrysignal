// Report version diff: pure comparison of two immutable reports for one
// venture. Nothing is inferred beyond what the two snapshots contain.

import { describe, expect, test } from "bun:test";
import { diffReports, type ReportSnapshot } from "@/lib/domain/research/report-diff";

function snapshot(overrides: Partial<ReportSnapshot>): ReportSnapshot {
  return {
    id: "r1",
    createdAt: "2026-12-01T00:00:00.000Z",
    title: "Research",
    validationStatus: "VALID",
    sections: [],
    citationIds: [],
    ...overrides,
  };
}

describe("diffReports", () => {
  test("classifies added, removed, changed and unchanged sections and keeps both bodies", () => {
    const base = snapshot({
      id: "old",
      sections: [
        { id: "s1", heading: "Team", body: "Two founders." },
        { id: "s2", heading: "Product", body: "Waitlist only." },
        { id: "s3", heading: "Risks", body: "No audit." },
      ],
      citationIds: ["E1", "E2"],
    });
    const compare = snapshot({
      id: "new",
      sections: [
        { id: "t1", heading: "Team", body: "Two founders." },
        { id: "t2", heading: "Product", body: "Live product with docs." },
        { id: "t4", heading: "Market", body: "Liquidity is thin." },
      ],
      citationIds: ["E2", "E3"],
    });

    const diff = diffReports(base, compare);
    const byHeading = Object.fromEntries(diff.sections.map((s) => [s.heading, s]));

    expect(byHeading.Team.status).toBe("UNCHANGED");
    expect(byHeading.Product.status).toBe("CHANGED");
    expect(byHeading.Product.before).toBe("Waitlist only.");
    expect(byHeading.Product.after).toBe("Live product with docs.");
    expect(byHeading.Risks.status).toBe("REMOVED");
    expect(byHeading.Risks.after).toBeNull();
    expect(byHeading.Market.status).toBe("ADDED");
    expect(byHeading.Market.before).toBeNull();

    expect(diff.citations).toEqual({ added: ["E3"], removed: ["E1"], kept: ["E2"] });
    expect(diff.summary).toEqual({ added: 1, removed: 1, changed: 1, unchanged: 1 });
    expect(diff.base.id).toBe("old");
    expect(diff.compare.id).toBe("new");
  });

  test("identical reports produce an all-unchanged diff", () => {
    const report = snapshot({
      sections: [{ id: "s1", heading: "Summary", body: "Same." }],
      citationIds: ["E1"],
    });
    const diff = diffReports(report, report);
    expect(diff.summary.unchanged).toBe(1);
    expect(diff.summary.changed + diff.summary.added + diff.summary.removed).toBe(0);
    expect(diff.citations.added).toEqual([]);
    expect(diff.citations.removed).toEqual([]);
  });
});
