"use client";

// Persistent sandbox banner. Rendered only while demo mode is active so users
// can never mistake simulated data/orders for real ones.

import { Badge, Button, Glyph } from "@/components/fs";

export function DemoBanner({
  roleLabel,
  onSwitchRole,
  onExit,
}: {
  roleLabel: string;
  onSwitchRole: () => void;
  onExit: () => void;
}) {
  return (
    <div
      role="status"
      className="mb-5 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--fs-warning-border,var(--fs-border))] bg-[var(--fs-warning-bg,var(--fs-surface-2))] px-3 py-2"
    >
      <span aria-hidden="true" className="text-[var(--fs-warning-fg,var(--fs-accent-fg))]">
        <Glyph name="risk" size={14} />
      </span>
      <Badge tone="warning">Demo mode</Badge>
      <span className="text-xs text-ink-muted">
        Viewing as <strong className="font-medium text-ink">{roleLabel}</strong> · simulated data, no real sessions,
        no real trades, no backend calls.
      </span>
      <div className="ml-auto flex items-center gap-1.5">
        <Button variant="link" size="sm" onClick={onSwitchRole}>
          Switch role
        </Button>
        <Button variant="outline" size="sm" onClick={onExit}>
          Exit demo
        </Button>
      </div>
    </div>
  );
}
