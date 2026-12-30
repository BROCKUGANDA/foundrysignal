import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { safeJsonParse } from "@/lib/contracts/guards";
import { hashShareToken, shareIsActive, toPublicReportPayload } from "@/lib/domain/research/report-share";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Shared research report · FoundrySignal",
  robots: { index: false, follow: false },
};

async function loadSharedReport(token: string) {
  if (!token || token.length < 20 || token.length > 200) return null;
  const share = await db.researchReportShare.findUnique({
    where: { tokenHash: hashShareToken(token) },
    include: { report: true },
  });
  if (!share || !shareIsActive(share)) return null;
  void db.researchReportShare
    .update({ where: { id: share.id }, data: { viewCount: { increment: 1 }, lastViewedAt: new Date() } })
    .catch(() => undefined);
  const r = share.report;
  const venture = await db.venture.findUnique({ where: { id: r.ventureId }, select: { name: true, slug: true } });
  return {
    payload: toPublicReportPayload({
      title: r.title,
      validationStatus: r.validationStatus,
      validationIssues: r.validationIssues ? safeJsonParse<string[]>(r.validationIssues, []) : [],
      createdAt: r.createdAt,
      venture,
      sections: safeJsonParse<Array<{ id: string; heading: string; body: string }>>(r.sectionsJson, []),
      citations: safeJsonParse<Record<string, unknown>>(r.citationsJson, {}),
    }),
    expiresAt: share.expiresAt?.toISOString() ?? null,
  };
}

export default async function SharedReportPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const data = await loadSharedReport(token);
  if (!data) notFound();
  const { payload } = data;
  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-6 px-5 py-10">
      <header className="border-b border-[var(--fs-border)] pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link href="/" className="fs-brand text-sm font-bold text-ink">
            FoundrySignal
          </Link>
          <span className="text-2xs text-ink-faint">Read-only shared report</span>
        </div>
        <h1 className="mt-4 text-2xl font-semibold text-ink">{payload.title}</h1>
        <div className="mt-2 flex flex-wrap gap-2 text-2xs text-ink-muted">
          {payload.venture && (
            <span>
              {payload.venture.name} · {payload.venture.slug}
            </span>
          )}
          <span>Citations {payload.validationStatus.toLowerCase()}</span>
          <span>{new Date(payload.createdAt).toLocaleDateString()}</span>
        </div>
        {payload.validationIssues.length > 0 && (
          <div className="mt-3 rounded-md border border-[var(--fs-warning-border)] bg-[var(--fs-warning-bg)] px-3 py-2 text-2xs text-ink-secondary">
            <strong>Citation validation issues:</strong>
            <ul className="ml-4 mt-1 list-disc">
              {payload.validationIssues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          </div>
        )}
      </header>
      <article className="flex flex-col gap-5">
        {payload.sections.map((section) => (
          <section key={section.id} className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-muted">{section.heading}</h2>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-secondary">{section.body}</p>
          </section>
        ))}
      </article>
      {payload.citations.length > 0 && (
        <section className="border-t border-[var(--fs-border)] pt-5">
          <h2 className="text-sm font-semibold text-ink">Citation ledger</h2>
          <ul className="mt-3 flex flex-col gap-2 text-2xs text-ink-muted">
            {payload.citations.map((c) => (
              <li key={c.id} className="rounded-md border border-[var(--fs-border)] p-2">
                <span className="fs-data text-ink">{c.id}</span> · {c.provider} · {c.verification} · collected{" "}
                {c.collectedAt ? new Date(c.collectedAt).toLocaleDateString() : "unknown"}
                {c.url && (
                  <>
                    {" "}
                    ·{" "}
                    <a href={c.url} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">
                      source
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <footer className="border-t border-[var(--fs-border)] pt-4 text-2xs leading-relaxed text-ink-faint">
        Shared with read-only access by a FoundrySignal workspace member. Research information, not investment advice.
        {data.expiresAt ? ` Link expires ${new Date(data.expiresAt).toLocaleDateString()}.` : ""}
      </footer>
    </main>
  );
}
