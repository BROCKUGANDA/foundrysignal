"use client";

// Demo role catalog. This is presentation/simulation data ONLY — it never
// grants a real session, writes to the database, or changes server-side
// authorization. Every role maps to a synthetic AccountState so the existing
// RBAC-aware views render exactly as they would for a real account of that
// role. The landing section is where the user is taken after one-click login.

import type { AccountState } from "@/lib/client/api";
import type { Section } from "@/lib/client/routes";

export type DemoRoleId =
  | "PLATFORM_ADMIN"
  | "MODERATOR"
  | "OWNER"
  | "ADMIN"
  | "ANALYST"
  | "VIEWER"
  | "FOUNDER"
  | "LP";

export interface DemoRole {
  id: DemoRoleId;
  label: string;
  group: "Platform" | "Workspace" | "Persona";
  description: string;
  platformRole: string;
  workspaceRole: string;
  userType: string;
  landing: Section;
  /** Explicit RBAC capabilities for the simulated controls. */
  permissions: {
    editWorkspace: boolean;
    manageWorkspace: boolean;
    moderate: boolean;
    runSession: boolean;
    trade: boolean;
  };
}

export const DEMO_ROLES: DemoRole[] = [
  {
    id: "PLATFORM_ADMIN",
    label: "Platform administrator",
    group: "Platform",
    description: "Full platform access: governance, release gates, users and every workspace view.",
    platformRole: "PLATFORM_ADMIN",
    workspaceRole: "OWNER",
    userType: "OTHER",
    landing: "admin",
    permissions: { editWorkspace: true, manageWorkspace: true, moderate: true, runSession: true, trade: true },
  },
  {
    id: "MODERATOR",
    label: "Moderator",
    group: "Platform",
    description: "Cross-workspace review and moderation, without platform administration.",
    platformRole: "MODERATOR",
    workspaceRole: "ADMIN",
    userType: "RESEARCH_ANALYST",
    landing: "admin",
    permissions: { editWorkspace: true, manageWorkspace: true, moderate: true, runSession: true, trade: false },
  },
  {
    id: "OWNER",
    label: "Workspace owner",
    group: "Workspace",
    description: "Owns the workspace: members, billing, settings and all research actions.",
    platformRole: "USER",
    workspaceRole: "OWNER",
    userType: "VENTURE_INVESTOR",
    landing: "dashboard",
    permissions: { editWorkspace: true, manageWorkspace: true, moderate: false, runSession: true, trade: true },
  },
  {
    id: "ADMIN",
    label: "Workspace admin",
    group: "Workspace",
    description: "Manages members and research operations but cannot transfer or delete the workspace.",
    platformRole: "USER",
    workspaceRole: "ADMIN",
    userType: "VENTURE_INVESTOR",
    landing: "dashboard",
    permissions: { editWorkspace: true, manageWorkspace: true, moderate: false, runSession: true, trade: true },
  },
  {
    id: "ANALYST",
    label: "Analyst",
    group: "Workspace",
    description: "Runs evidence reviews and can change watchlists and alerts, but not workspace settings.",
    platformRole: "USER",
    workspaceRole: "ANALYST",
    userType: "RESEARCH_ANALYST",
    landing: "research",
    permissions: { editWorkspace: true, manageWorkspace: false, moderate: false, runSession: true, trade: false },
  },
  {
    id: "VIEWER",
    label: "Viewer",
    group: "Workspace",
    description: "Read-only access to dossiers, research and markets. No changes or simulated trades.",
    platformRole: "USER",
    workspaceRole: "VIEWER",
    userType: "LIMITED_PARTNER",
    landing: "watchlists",
    permissions: { editWorkspace: false, manageWorkspace: false, moderate: false, runSession: false, trade: false },
  },
  {
    id: "FOUNDER",
    label: "Founder (viewer)",
    group: "Persona",
    description: "A founder persona with viewer permissions — the persona never implies ownership of a venture.",
    platformRole: "USER",
    workspaceRole: "VIEWER",
    userType: "FOUNDER",
    landing: "discover",
    permissions: { editWorkspace: false, manageWorkspace: false, moderate: false, runSession: false, trade: false },
  },
  {
    id: "LP",
    label: "Limited partner (viewer)",
    group: "Persona",
    description: "An LP persona with viewer permissions — watchlists are not verified fund holdings.",
    platformRole: "USER",
    workspaceRole: "VIEWER",
    userType: "LIMITED_PARTNER",
    landing: "markets",
    permissions: { editWorkspace: false, manageWorkspace: false, moderate: false, runSession: false, trade: false },
  },
];

export const DEMO_ROLE_BY_ID: Record<DemoRoleId, DemoRole> = Object.fromEntries(
  DEMO_ROLES.map((role) => [role.id, role]),
) as Record<DemoRoleId, DemoRole>;

export const DEMO_WORKSPACE_ID = "demo-workspace";

/** Build a synthetic account — no server call, no session, no database row. */
export function demoAccountFor(role: DemoRole): AccountState {
  return {
    email: `demo.${role.id.toLowerCase()}@example.invalid`,
    name: `${role.label} (demo)`,
    platformRole: role.platformRole,
    userType: role.userType,
    emailVerified: true,
    termsAccepted: true,
    termsVersion: null,
    workspaceRole: role.workspaceRole,
    activeWorkspaceId: DEMO_WORKSPACE_ID,
    workspaces: [
      {
        id: DEMO_WORKSPACE_ID,
        name: "Demo workspace",
        role: role.workspaceRole,
        kind: "DEMO",
      },
    ],
  };
}
