// Report version diffing.
//
// Reports are immutable per research run, so "versions" means comparing two
// successive reports for the same venture: which sections were added, removed,
// changed (with both bodies preserved), which citations gained or lost.
// Pure functions: no IO, no database.

export interface ReportSectionLite {
  id: string;
  heading: string;
  body: string;
}

export interface ReportSnapshot {
  id: string;
  createdAt: string;
  title: string;
  validationStatus: string;
  sections: ReportSectionLite[];
  citationIds: string[];
}

export type SectionChangeStatus = "ADDED" | "REMOVED" | "CHANGED" | "UNCHANGED";

export interface SectionDiff {
  heading: string;
  status: SectionChangeStatus;
  before: string | null;
  after: string | null;
}

export interface ReportDiff {
  base: { id: string; createdAt: string; title: string; validationStatus: string };
  compare: { id: string; createdAt: string; title: string; validationStatus: string };
  sections: SectionDiff[];
  citations: { added: string[]; removed: string[]; kept: string[] };
  summary: { added: number; removed: number; changed: number; unchanged: number };
}

/** Sections are matched by heading (ids are per-run and not meaningful across runs). */
export function diffReports(base: ReportSnapshot, compare: ReportSnapshot): ReportDiff {
  const baseByHeading = new Map(base.sections.map((s) => [s.heading, s]));
  const compareByHeading = new Map(compare.sections.map((s) => [s.heading, s]));
  const headings: string[] = [];
  for (const h of [...baseByHeading.keys(), ...compareByHeading.keys()]) {
    if (!headings.includes(h)) headings.push(h);
  }

  const sections: SectionDiff[] = headings.map((heading) => {
    const before = baseByHeading.get(heading);
    const after = compareByHeading.get(heading);
    if (before && !after) return { heading, status: "REMOVED", before: before.body, after: null };
    if (!before && after) return { heading, status: "ADDED", before: null, after: after.body };
    const status: SectionChangeStatus = before!.body.trim() === after!.body.trim() ? "UNCHANGED" : "CHANGED";
    return { heading, status, before: before!.body, after: after!.body };
  });

  const baseCitations = new Set(base.citationIds);
  const compareCitations = new Set(compare.citationIds);
  const citations = {
    added: [...compareCitations].filter((c) => !baseCitations.has(c)).sort(),
    removed: [...baseCitations].filter((c) => !compareCitations.has(c)).sort(),
    kept: [...compareCitations].filter((c) => baseCitations.has(c)).sort(),
  };

  return {
    base: { id: base.id, createdAt: base.createdAt, title: base.title, validationStatus: base.validationStatus },
    compare: { id: compare.id, createdAt: compare.createdAt, title: compare.title, validationStatus: compare.validationStatus },
    sections,
    citations,
    summary: {
      added: sections.filter((s) => s.status === "ADDED").length,
      removed: sections.filter((s) => s.status === "REMOVED").length,
      changed: sections.filter((s) => s.status === "CHANGED").length,
      unchanged: sections.filter((s) => s.status === "UNCHANGED").length,
    },
  };
}
