"use client";

// Demo sign-in. One click enters an isolated sandbox as a chosen role. This is
// NOT authentication: it sets a sessionStorage flag, builds a synthetic
// account, and routes to that role's landing view. No password, no cookie, no
// API call, no database row, no audit event.

import { Badge, Button, Icon, LogoLockup } from "@/components/fs";
import { DEMO_ROLES, type DemoRole, type DemoRoleId } from "@/lib/demo/roles";

const GROUP_COPY: Record<DemoRole["group"], string> = {
  Platform: "Platform-wide permissions",
  Workspace: "Workspace-scoped permissions",
  Persona: "Persona with viewer permissions",
};

const GROUP_ORDER: DemoRole["group"][] = ["Platform", "Workspace", "Persona"];

export function DemoLogin({ onLogin, onBack }: { onLogin: (role: DemoRole) => void; onBack: () => void }) {
  return (
    <div className="flex min-h-screen flex-col bg-bg">
      <div className="flex h-14 items-center px-4 sm:px-6">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <Icon name="chevronRight" size={13} className="rotate-180" />
          Back
        </Button>
      </div>

      <main id="fs-main" className="flex flex-1 items-start justify-center px-4 py-10">
        <div className="w-full max-w-3xl space-y-7">
          <div className="space-y-3 text-center">
            <div className="flex justify-center">
              <LogoLockup size={30} />
            </div>
            <h1 className="text-2xl font-semibold text-ink">Explore the platform as any role</h1>
            <p className="mx-auto max-w-xl text-xs leading-relaxed text-ink-muted">
              Choose a role to enter the demo sandbox. Each role lands on its own dashboard and sees only the
              navigation and controls its permissions allow. Everything you see is simulated — no real sign-in,
              no real data, no real trades.
            </p>
            <Badge tone="warning">Demonstration environment</Badge>
          </div>

          {GROUP_ORDER.map((group) => (
            <section key={group} className="space-y-2">
              <div className="flex items-baseline gap-2">
                <h2 className="text-sm font-medium text-ink">{group}</h2>
                <span className="text-2xs text-ink-faint">{GROUP_COPY[group]}</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {DEMO_ROLES.filter((role) => role.group === group).map((role) => (
                  <button
                    key={role.id}
                    type="button"
                    onClick={() => onLogin(role)}
                    className="fs-press flex flex-col gap-1.5 rounded-lg border border-[var(--fs-border)] bg-surface-2 p-3.5 text-start hover:border-[var(--fs-accent)]"
                  >
                    <span className="flex items-center gap-2">
                      <span className="font-medium text-ink">{role.label}</span>
                      <span className="fs-data ms-auto text-2xs text-ink-faint">{role.id}</span>
                    </span>
                    <span className="text-2xs leading-relaxed text-ink-muted">{role.description}</span>
                    <span className="fs-data text-2xs text-ink-faint">
                      Lands on {role.landing} · {role.workspaceRole} workspace role
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ))}

          <p className="text-center text-2xs text-ink-faint">
            Demo mode is isolated from authentication and backend processes. Exiting clears all simulated state.
          </p>
        </div>
      </main>
    </div>
  );
}

export type { DemoRoleId };
