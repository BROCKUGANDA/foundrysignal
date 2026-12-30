import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";

export function isBootstrapAdminEmail(email: string): boolean {
  const configured = process.env.ADMIN_BOOTSTRAP_EMAIL?.trim().toLowerCase();
  return !!configured && configured === email.trim().toLowerCase();
}

/**
 * Bootstrap platform administrator promotion.
 *
 * ADMIN_BOOTSTRAP_EMAIL names the one address that may become PLATFORM_ADMIN.
 * Promotion requires an authenticated or inbox-verified identity: registration
 * alone is never enough (an unverified registration with the bootstrapped
 * address must not grant admin). Called after email verification, successful
 * password login for a verified account, OAuth/SSO sign-in, and at boot for an
 * already-verified account.
 */
export async function promoteBootstrapAdminIfEligible(user: {
  id: string;
  email: string;
  emailVerifiedAt: Date | null;
  platformRole: string;
  status?: string;
}): Promise<boolean> {
  if (user.status && user.status !== "ACTIVE") return false;
  if (!user.emailVerifiedAt) return false;
  if (user.platformRole === "PLATFORM_ADMIN") return false;
  if (!isBootstrapAdminEmail(user.email)) return false;
  await db.user.update({ where: { id: user.id }, data: { platformRole: "PLATFORM_ADMIN" } });
  await recordAudit({
    actorId: user.id,
    action: "AUTH_ROLE_BOOTSTRAP",
    targetType: "USER",
    targetId: user.id,
    summary: "PLATFORM_ADMIN granted via ADMIN_BOOTSTRAP_EMAIL after identity verification",
    metadata: { source: "ADMIN_BOOTSTRAP_EMAIL", verified: true },
  });
  return true;
}
