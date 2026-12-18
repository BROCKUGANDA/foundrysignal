"use client";

// Demo report export. The real export endpoints stream markdown from the
// server; in the sandbox we generate a local blob so no fetch reaches the
// backend and no authentication is involved.

const DEMO_MARKDOWN = (reportId: string) =>
  [
    `# ${reportId}`,
    "",
    "> Demo export — generated locally in the sandbox. No server call was made and no real report data is included.",
    "",
    "## Summary",
    "",
    "This file demonstrates the export flow only. It contains fabricated sample content.",
    "",
    "## Evidence",
    "",
    "- Example source snapshot (not collected).",
  ].join("\n");

export function downloadDemoReport(reportId: string): void {
  const blob = new Blob([DEMO_MARKDOWN(reportId)], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `demo-report-${reportId}.md`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
