// Venture visibility and plan-aware dossier access.
//
// PUBLIC ventures are readable by guests and any plan (Explorer gets the
// PUBLIC dossier view; Researcher+ gets FULL). WORKSPACE-visible ventures are
// readable only by members of the owning workspace whose plan grants FULL.
// Invisible resources always return NOT_FOUND so existence is not leaked.

import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import type { AuthContext } from "@/lib/auth/context";
import { dossierAccessLevel, getEntitlements } from "@/lib/domain/billing/entitlements";

export interface VentureAccessShape {
  id: string;
  visibility: string;
  workspaceId: string | null;
}

export type VentureAccess = "PUBLIC" | "FULL" | "NONE";

export async function resolveVentureAccess(
  ctx: Pick<AuthContext, "workspaceId"> | null,
  venture: VentureAccessShape
): Promise<VentureAccess> {
  if (venture.visibility === "PUBLIC") {
    if (!ctx) return "PUBLIC";
    const entitlements = await getEntitlements(ctx.workspaceId);
    return dossierAccessLevel(entitlements) === "FULL" ? "FULL" : "PUBLIC";
  }
  if (!ctx || venture.workspaceId !== ctx.workspaceId) return "NONE";
  const entitlements = await getEntitlements(ctx.workspaceId);
  return dossierAccessLevel(entitlements) === "FULL" ? "FULL" : "NONE";
}

export async function assertVentureVisible<T extends VentureAccessShape>(
  ctx: Pick<AuthContext, "workspaceId"> | null,
  venture: T
): Promise<"PUBLIC" | "FULL"> {
  const access = await resolveVentureAccess(ctx, venture);
  if (access === "NONE") throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
  return access;
}

export async function findVisibleVenture(
  ctx: Pick<AuthContext, "workspaceId"> | null,
  identifier: string
): Promise<{ venture: VentureAccessShape & { slug: string; name: string }; access: "PUBLIC" | "FULL" } | null> {
  const venture = await db.venture.findFirst({
    where: { OR: [{ id: identifier }, { slug: identifier }] },
    select: { id: true, slug: true, name: true, visibility: true, workspaceId: true },
  });
  if (!venture) return null;
  const access = await resolveVentureAccess(ctx, venture);
  if (access === "NONE") return null;
  return { venture, access };
}
