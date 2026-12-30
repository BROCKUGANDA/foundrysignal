"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Command as CommandPrimitive } from "cmdk";
import {
  Dialog,
  DialogContent,
  Glyph,
  Icon,
  toast,
  type GlyphName,
} from "@/components/fs";
import { api, type VentureSummary } from "@/lib/client/api";
import { writeClipboard } from "@/lib/client/clipboard";
import type { Section } from "@/lib/client/routes";
import { useApp } from "@/lib/client/store";

export interface CommandPaletteEntry {
  section: Section;
  label: string;
  hint?: string;
  glyph: GlyphName;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: ReadonlyArray<CommandPaletteEntry>;
  onNavigate: (section: Section) => void;
  onOpenVenture: (slug: string) => void;
}

const GROUP_CLASS =
  "[&_[cmdk-group-heading]]:fs-label [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2";
const ITEM_CLASS =
  "flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm text-ink-muted data-[selected=true]:bg-surface-2 data-[selected=true]:text-ink";
const STATUS_CLASS = "flex items-center gap-2 rounded-md px-2.5 py-2 text-sm text-ink-faint";

export function CommandPalette({
  open,
  onOpenChange,
  entries,
  onNavigate,
  onOpenVenture,
}: CommandPaletteProps) {
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const [query, setQuery] = React.useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);
  const trimmed = query.trim();

  React.useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  const ventureQuery = useQuery({
    queryKey: ["ventures", "palette", trimmed],
    queryFn: () => {
      const sp = new URLSearchParams();
      sp.set("q", trimmed);
      sp.set("limit", "8");
      return api.get<{ items: VentureSummary[] }>(`/api/v1/ventures?${sp.toString()}`);
    },
    enabled: open && trimmed.length >= 2,
  });

  const closeAndRun = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  const copyPageLink = () => {
    closeAndRun(() => {
      const url = window.location.href;
      void writeClipboard(url).then((ok) => {
        if (ok) toast.success("Link copied");
        else toast.error("Clipboard unavailable", { description: "Copy the address from your browser bar." });
      });
    });
  };

  const toggleTheme = () => {
    closeAndRun(() => setTheme(theme === "dark" ? "light" : "dark"));
  };

  const ventures = ventureQuery.data?.items ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="xl"
        title="Command palette"
        description="Jump to a page, search ventures, or run an action."
      >
        <CommandPrimitive label="Command palette" className="flex flex-col gap-2">
          <div className="flex items-center gap-2 rounded-md border border-[var(--fs-border-strong)] bg-surface px-3 focus-within:border-[var(--fs-accent)] focus-within:ring-2 focus-within:ring-[var(--fs-focus-ring)]">
            <Icon name="search" size={14} className="shrink-0 text-ink-faint" />
            <CommandPrimitive.Input
              ref={inputRef}
              value={query}
              onValueChange={setQuery}
              placeholder="Search pages, ventures, and actions…"
              aria-label="Command search"
              className="h-10 w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-faint"
            />
          </div>

          <CommandPrimitive.List className="fs-scroll max-h-[min(400px,60dvh)] overflow-y-auto">
            <CommandPrimitive.Empty className="py-6 text-center text-sm text-ink-muted">
              No matches. Try “discover”, “compare”, or a venture name.
            </CommandPrimitive.Empty>

            <CommandPrimitive.Group heading="Pages" className={GROUP_CLASS}>
              {entries.map((entry) => (
                <CommandPrimitive.Item
                  key={entry.section}
                  value={entry.label}
                  keywords={[entry.section]}
                  onSelect={() => closeAndRun(() => onNavigate(entry.section))}
                  className={ITEM_CLASS}
                >
                  <Glyph name={entry.glyph} size={15} />
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  {entry.hint ? (
                    <span className="fs-data hidden truncate text-2xs text-ink-faint sm:inline">
                      {entry.hint}
                    </span>
                  ) : null}
                </CommandPrimitive.Item>
              ))}
            </CommandPrimitive.Group>

            {trimmed.length >= 2 ? (
              <CommandPrimitive.Group heading="Ventures" className={GROUP_CLASS}>
                {ventureQuery.isLoading ? (
                  <CommandPrimitive.Item disabled value={`${trimmed} searching ventures`} className={STATUS_CLASS}>
                    Searching ventures…
                  </CommandPrimitive.Item>
                ) : ventureQuery.isError ? (
                  <CommandPrimitive.Item
                    value={`${trimmed} venture search unavailable retry`}
                    onSelect={() => void ventureQuery.refetch()}
                    className={ITEM_CLASS}
                  >
                    Venture search unavailable — press Enter to retry
                  </CommandPrimitive.Item>
                ) : ventures.length === 0 ? (
                  <CommandPrimitive.Item disabled value={`${trimmed} no matching ventures`} className={STATUS_CLASS}>
                    No matching ventures.
                  </CommandPrimitive.Item>
                ) : (
                  ventures.map((v) => (
                    <CommandPrimitive.Item
                      key={v.id}
                      value={v.name}
                      keywords={[v.slug, v.category, v.ecosystem, "venture"]}
                      onSelect={() => closeAndRun(() => onOpenVenture(v.slug))}
                      className={ITEM_CLASS}
                    >
                      <Glyph name="venture" size={15} />
                      <span className="min-w-0 flex-1 truncate">{v.name}</span>
                      <span className="fs-data text-2xs text-ink-faint">
                        {v.category} · {v.ecosystem}
                      </span>
                    </CommandPrimitive.Item>
                  ))
                )}
              </CommandPrimitive.Group>
            ) : null}

            <CommandPrimitive.Group heading="Actions" className={GROUP_CLASS}>
              <CommandPrimitive.Item
                value="Copy link to this page"
                keywords={["copy", "link", "clipboard", "url", "page"]}
                onSelect={copyPageLink}
                className={ITEM_CLASS}
              >
                <Icon name="copy" size={14} />
                Copy link to this page
              </CommandPrimitive.Item>
              <CommandPrimitive.Item
                value={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
                keywords={["theme", "toggle", "dark", "light"]}
                onSelect={toggleTheme}
                className={ITEM_CLASS}
              >
                <Icon name={theme === "dark" ? "sun" : "moon"} size={14} />
                {theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              </CommandPrimitive.Item>
            </CommandPrimitive.Group>
          </CommandPrimitive.List>

          <div className="fs-data flex flex-wrap items-center gap-3 border-t border-[var(--fs-border)] pt-2 text-2xs text-ink-faint">
            <span>↑↓ navigate</span>
            <span>↵ select</span>
            <span>esc close</span>
          </div>
        </CommandPrimitive>
      </DialogContent>
    </Dialog>
  );
}
