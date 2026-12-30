import { createHash, randomBytes } from "node:crypto";

export const SHARE_EXPIRY_DAYS_DEFAULT = 30;
export const SHARE_EXPIRY_DAYS_MAX = 90;

export function hashShareToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createShareToken(): { token: string; tokenHash: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, tokenHash: hashShareToken(token) };
}

export function shareIsActive(share: { revokedAt: Date | null; expiresAt: Date | null }, now = new Date()): boolean {
  if (share.revokedAt) return false;
  if (share.expiresAt && share.expiresAt.getTime() <= now.getTime()) return false;
  return true;
}

export interface PublicReportCitation {
  id: string;
  provider: string;
  url: string | null;
  collectedAt: string;
  verification: string;
}

export interface PublicReportSection {
  id: string;
  heading: string;
  body: string;
}

export interface PublicReportPayload {
  title: string;
  validationStatus: string;
  validationIssues: string[];
  createdAt: string;
  venture: { name: string; slug: string } | null;
  sections: PublicReportSection[];
  citations: PublicReportCitation[];
}

/** Public projection deliberately omits internal workspace, user and evidence ids. */
export function toPublicReportPayload(input: {
  title: string;
  validationStatus: string;
  validationIssues: string[];
  createdAt: Date;
  venture: { name: string; slug: string } | null;
  sections: PublicReportSection[];
  citations: Record<string, unknown>;
}): PublicReportPayload {
  return {
    title: input.title,
    validationStatus: input.validationStatus,
    validationIssues: input.validationIssues,
    createdAt: input.createdAt.toISOString(),
    venture: input.venture,
    sections: input.sections,
    citations: Object.entries(input.citations).map(([id, raw]) => {
      const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      return {
        id,
        provider: String(c.provider ?? "unknown"),
        url: typeof c.url === "string" ? c.url : null,
        collectedAt: typeof c.collectedAt === "string" ? c.collectedAt : "",
        verification: String(c.verification ?? "UNKNOWN"),
      };
    }),
  };
}
