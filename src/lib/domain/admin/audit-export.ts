// Audit log export for compliance evidence (SOC 2 / ISO style requests).
//
// Read-only: selects AuditEvent rows by filters and renders JSON or RFC 4180
// CSV. Platform-admin scoped at the route; nothing here mutates state.

import { db } from "@/lib/db";

export interface AuditExportFilter {
  workspaceId?: string;
  since?: Date;
  until?: Date;
  /** Exact action match, e.g. AUTH_LOGIN or VENTURE_CREATE. */
  action?: string;
  /** Case-insensitive substring of the actor's email. */
  actorEmail?: string;
  limit?: number;
}

export interface AuditExportRow {
  id: string;
  createdAt: string;
  action: string;
  actor: string;
  targetType: string | null;
  targetId: string | null;
  summary: string;
}

const MAX_LIMIT = 10_000;
const DEFAULT_LIMIT = 1_000;

export async function exportAuditEvents(filter: AuditExportFilter = {}): Promise<AuditExportRow[]> {
  const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const rows = await db.auditEvent.findMany({
    where: {
      workspaceId: filter.workspaceId,
      action: filter.action ? filter.action : undefined,
      createdAt: {
        gte: filter.since,
        lte: filter.until,
      },
      actor: filter.actorEmail
        ? { email: { contains: filter.actorEmail, mode: "insensitive" } }
        : undefined,
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    include: { actor: { select: { email: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    action: r.action,
    actor: r.actor?.email ?? "system",
    targetType: r.targetType,
    targetId: r.targetId,
    summary: r.summary,
  }));
}

/** RFC 4180 CSV: quote fields containing comma, quote or newline; double inner quotes. */
export function toCsv(rows: AuditExportRow[]): string {
  const header = ["id", "createdAt", "action", "actor", "targetType", "targetId", "summary"];
  const escape = (value: string | null): string => {
    const raw = value ?? "";
    // Neutralize spreadsheet formula triggers before RFC 4180 quoting.
    const v = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const lines = [header.join(",")];
  for (const row of rows) {
    lines.push(header.map((key) => escape(String(row[key as keyof AuditExportRow] ?? ""))).join(","));
  }
  // Trailing CRLF per RFC 4180; a spreadsheet and `diff` both prefer it.
  return lines.join("\r\n") + "\r\n";
}
