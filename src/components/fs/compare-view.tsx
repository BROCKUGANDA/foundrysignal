"use client";

// Compare — side-by-side venture table driven entirely by the dossier API.
// The URL (`?slugs=a,b`) is the source of truth so comparisons are shareable.

import * as React from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CopyLinkButton,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  Input,
  LoadingState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  TableScroll,
  formatCompact,
} from "@/components/fs";
import { api, type Dossier, type VentureSummary } from "@/lib/client/api";
import { sectionToPath } from "@/lib/client/routes";
import { useApp } from "@/lib/client/store";
import {
  buildVentureComparison,
  MAX_COMPARE_VENTURES,
  parseCompareSlugs,
} from "@/lib/client/venture-compare";

export function CompareView() {
  const raw = useApp((s) => s.params.slugs);
  const slugs = React.useMemo(() => parseCompareSlugs(raw), [raw]);
  const navigate = useApp((s) => s.navigate);
  const [query, setQuery] = React.useState("");
  const trimmed = query.trim();

  const queries = useQueries({
    queries: slugs.map((slug) => ({
      queryKey: ["dossier", slug],
      queryFn: () => api.get<Dossier>(`/api/v1/ventures/${encodeURIComponent(slug)}`),
    })),
  });

  const picker = useQuery({
    queryKey: ["ventures", "compare-picker", trimmed],
    queryFn: () => {
      const sp = new URLSearchParams();
      if (trimmed) sp.set("q", trimmed);
      sp.set("sort", "NAME");
      sp.set("limit", "8");
      return api.get<{ items: VentureSummary[] }>(`/api/v1/ventures?${sp.toString()}`);
    },
    enabled: slugs.length < MAX_COMPARE_VENTURES,
  });

  const available = (picker.data?.items ?? []).filter((v) => !slugs.includes(v.slug));
  const failedSlugs = slugs.filter((_, i) => queries[i]?.isError);
  const dossiers =
    slugs.length > 0 && queries.every((q) => q.data) ? queries.map((q) => q.data as Dossier) : [];
  const comparisonRows = dossiers.length === slugs.length && dossiers.length > 0
    ? buildVentureComparison(dossiers)
    : [];

  const addSlug = (slug: string) => {
    const next = [...slugs, slug].slice(0, MAX_COMPARE_VENTURES);
    setQuery("");
    navigate("compare", next.length ? { slugs: next.join(",") } : {});
  };

  const removeSlug = (slug: string) => {
    const next = slugs.filter((s) => s !== slug);
    navigate("compare", next.length ? { slugs: next.join(",") } : {});
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="fs-brand text-xl font-bold text-ink">Compare ventures</h1>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            Side-by-side evidence, development, token, and market signals from real dossiers. Up to four
            ventures.
          </p>
        </div>
        {slugs.length > 0 ? (
          <CopyLinkButton
            path={sectionToPath("compare", { slugs: slugs.join(",") })}
            label="Copy comparison link"
            successMessage="Comparison link copied"
            variant="outline"
            size="sm"
            showLabel
          />
        ) : null}
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Add ventures</CardTitle>
          <CardDescription>Search the registry by name and add up to four ventures to compare.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {slugs.length >= MAX_COMPARE_VENTURES ? (
            <p className="text-sm text-ink-muted">
              Maximum of 4 ventures selected. Remove a column to add another.
            </p>
          ) : (
            <>
              <Field id="compare-search" label="Search ventures">
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Name, category, ecosystem…"
                    type="search"
                    maxLength={200}
                  />
                )}
              </Field>
              {picker.isLoading ? (
                <p role="status" className="text-xs text-ink-muted">
                  Searching ventures…
                </p>
              ) : picker.isError ? (
                <ErrorState
                  title="Venture search unavailable"
                  message={picker.error instanceof Error ? picker.error.message : "Ventures could not be loaded."}
                  onRetry={() => void picker.refetch()}
                />
              ) : available.length === 0 ? (
                <p className="text-xs text-ink-muted">No ventures match.</p>
              ) : (
                <ul className="divide-y divide-[var(--fs-border)]" aria-label="Ventures available to add">
                  {available.map((v) => (
                    <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm text-ink">{v.name}</p>
                        <p className="fs-data text-2xs text-ink-faint">
                          {v.category} · {v.ecosystem} · {formatCompact(v.evidenceCount)} evidence
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Add ${v.name} to comparison`}
                        onClick={() => addSlug(v.slug)}
                      >
                        Add
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {slugs.length === 0 ? (
        <EmptyState
          glyph="venture"
          title="Nothing to compare yet"
          description="Add ventures above to see their evidence, development, token, and market records side by side."
        />
      ) : queries.some((q) => q.isPending) ? (
        <LoadingState kind="table" rows={6} label="Loading comparison" />
      ) : queries.some((q) => q.isError) ? (
        <div className="flex flex-col gap-3">
          <ErrorState
            title="Comparison unavailable"
            message={`Could not load: ${failedSlugs.join(", ")}`}
            onRetry={() => {
              queries.forEach((q) => {
                if (q.isError) void q.refetch();
              });
            }}
          />
          <div className="flex flex-wrap gap-2">
            {failedSlugs.map((slug) => (
              <Button key={slug} variant="outline" size="sm" onClick={() => removeSlug(slug)}>
                Remove {slug}
              </Button>
            ))}
          </div>
        </div>
      ) : dossiers.length === slugs.length && dossiers.length > 0 ? (
        <div className="flex flex-col gap-3">
          {slugs.length === 1 ? (
            <p className="text-sm text-ink-muted">Add another venture to compare side by side.</p>
          ) : null}
          <div className="fs-panel overflow-hidden">
            <TableScroll>
              <Table>
                <caption className="fs-sr-only">Venture comparison</caption>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell className="w-44">Metric</TableHeaderCell>
                    {dossiers.map((d) => (
                      <TableHeaderCell key={d.venture.id} className="min-w-[220px]">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => navigate("dossier", { slug: d.venture.slug })}
                              className="fs-brand block max-w-full truncate text-left text-sm font-semibold text-ink hover:underline"
                            >
                              {d.venture.name}
                            </button>
                            <span className="fs-data mt-0.5 block truncate text-2xs text-ink-faint">
                              {d.venture.slug}
                            </span>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Remove ${d.venture.name} from comparison`}
                            onClick={() => removeSlug(d.venture.slug)}
                          >
                            <Icon name="close" size={14} />
                          </Button>
                        </div>
                      </TableHeaderCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {comparisonRows.map((row) => (
                    <TableRow key={row.key}>
                      <TableHeaderCell scope="row" className="text-ink-muted">
                        {row.label}
                      </TableHeaderCell>
                      {row.values.map((value, i) => (
                        <TableCell key={`${row.key}:${dossiers[i].venture.slug}`} numeric={row.numeric}>
                          {value}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableScroll>
          </div>
        </div>
      ) : null}
    </div>
  );
}
