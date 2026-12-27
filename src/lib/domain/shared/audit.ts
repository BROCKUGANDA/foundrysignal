import { db } from "@/lib/db";

/**
 * Transliterates typographic punctuation to ASCII. Some hosts (Windows /
 * WIN1252 client encoding) cannot represent it, and an audit write must never
 * be lost because of a dash or an arrow. Used only as a fallback.
 */
const ASCII_EQUIVALENTS: Record<string, string> = {
  "→": "->",
  "←": "<-",
  "↔": "<->",
  "·": "-",
  "•": "-",
  "—": "-",
  "–": "-",
  "…": "...",
  "✓": "[ok]",
  "✗": "[x]",
  "“": '"',
  "”": '"',
  "‘": "'",
  "’": "'",
  "\u00a0": " ",
};

export function asciiSafe(value: string): string {
  let out = "";
  for (const char of value) {
    if (char.charCodeAt(0) < 128) {
      out += char;
      continue;
    }
    out += ASCII_EQUIVALENTS[char] ?? "?";
  }
  return out;
}

export interface AuditInput {
  actorId?: string | null;
  workspaceId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

async function writeAudit(input: AuditInput, summary: string, metadata: string | null): Promise<void> {
  await db.auditEvent.create({
    data: {
      actorId: input.actorId ?? null,
      workspaceId: input.workspaceId ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      summary,
      metadata,
    },
  });
}

export async function recordAudit(input: AuditInput): Promise<void> {
  const metadata = input.metadata ? JSON.stringify(input.metadata) : null;
  try {
    await writeAudit(input, input.summary, metadata);
  } catch (err) {
    // A non-UTF8 client encoding rejects typographic characters. Retry once
    // with ASCII equivalents rather than dropping the audit row.
    const summary = asciiSafe(input.summary);
    const safeMetadata = metadata === null ? null : asciiSafe(metadata);
    if (summary === input.summary && safeMetadata === metadata) {
      console.error(JSON.stringify({ level: "error", component: "audit", message: String(err), action: input.action }));
      return;
    }
    try {
      await writeAudit(input, summary, safeMetadata);
      console.warn(JSON.stringify({ level: "warn", component: "audit", message: "Audit row stored with ASCII fallback", action: input.action }));
    } catch (retryErr) {
      console.error(JSON.stringify({ level: "error", component: "audit", message: String(retryErr), action: input.action }));
    }
  }
}
