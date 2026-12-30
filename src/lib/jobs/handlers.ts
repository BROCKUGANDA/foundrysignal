import { enqueue, registerJob } from "@/lib/jobs/queue";
import { executeResearchRun } from "@/lib/domain/research/engine";
import { collectChainAsset } from "@/lib/domain/chain-assets/collector";
import { db } from "@/lib/db";
import { getEntitlements, isEntitled } from "@/lib/domain/billing/entitlements";
import { safeJsonParse } from "@/lib/contracts/guards";
import { emitWebhookEvent } from "@/lib/domain/webhooks/service";

// Research generation worker — user-triggered, bounded retries (2), long timeout.
registerJob("research_run", async (ctx) => {
  const { runId } = ctx.payload as { runId: string };
  ctx.log("executing research run", { runId });
  await executeResearchRun(runId);
});

registerJob("collect_chain_asset", async (ctx) => {
  const { chainAssetId } = ctx.payload as { chainAssetId?: unknown };
  if (typeof chainAssetId !== "string" || chainAssetId.length === 0) {
    throw new Error("Invalid collect_chain_asset payload");
  }
  ctx.log("collecting qualified chain asset observation", { chainAssetId });
  const result = await collectChainAsset(chainAssetId);
  ctx.log(result.duplicate ? "chain asset observation already recorded" : "chain asset observation recorded", {
    chainAssetId,
    observationId: result.observationId,
  });
});

async function evaluateAlertsForVenture(
  ventureId: string,
  log: (msg: string, data?: Record<string, unknown>) => void
): Promise<void> {
  const alerts = await db.alert.findMany({ where: { ventureId, active: true } });
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const entitlementCache = new Map<string, boolean>();
  for (const alert of alerts) {
    try {
      if (!entitlementCache.has(alert.workspaceId)) {
        const entitlements = await getEntitlements(alert.workspaceId);
        entitlementCache.set(alert.workspaceId, isEntitled(entitlements, "alerts"));
      }
      if (!entitlementCache.get(alert.workspaceId)) continue;
      let summary: string | null = null;
      if (alert.kind === "RELEASE_PUBLISHED") {
        const release = await db.releaseObservation.findFirst({
          where: { repository: { ventureId }, publishedAt: { gte: since } },
          orderBy: { publishedAt: "desc" },
        });
        if (release) summary = `New release ${release.tagName} published`;
      } else if (alert.kind === "EVIDENCE_CONTRADICTED") {
        const contradicted = await db.claim.findFirst({
          where: { ventureId, status: "CONTRADICTED", updatedAt: { gte: since } },
        });
        if (contradicted) summary = `Claim contradicted: ${contradicted.statement.slice(0, 120)}`;
      } else if (alert.kind === "REPO_ACTIVITY") {
        const repo = await db.repositoryObservation.findFirst({
          where: { repository: { ventureId }, pushedAt: { gte: since } },
          orderBy: { pushedAt: "desc" },
        });
        if (repo?.pushedAt) summary = `Repository activity detected (last push ${repo.pushedAt.toISOString().slice(0, 10)})`;
      } else if (alert.kind === "MARKET_MOVE") {
        const snap = await db.marketSnapshot.findFirst({
          where: { ventureId, asOf: { gte: since }, priceChange24h: { not: null } },
          orderBy: { asOf: "desc" },
        });
        const thresholdObj = safeJsonParse<Record<string, unknown>>(alert.thresholdJson, {});
        const rawThreshold = thresholdObj.priceChangePct;
        const threshold =
          typeof rawThreshold === "number" && Number.isFinite(rawThreshold) && rawThreshold > 0 && rawThreshold <= 1000
            ? rawThreshold
            : 20;
        if (snap && snap.priceChange24h !== null && Math.abs(snap.priceChange24h) >= threshold) {
          summary = `24h price change ${snap.priceChange24h.toFixed(1)}% exceeds ${threshold}% threshold`;
        }
      } else if (alert.kind === "AUTHORITY_CHANGED") {
        const obs = await db.onchainObservation.findFirst({
          where: { ventureId, kind: "MINT_METADATA", observationTime: { gte: since } },
          orderBy: { observationTime: "desc" },
        });
        if (obs) {
          const prev = await db.onchainObservation.findFirst({
            where: { ventureId, kind: "MINT_METADATA", observationTime: { lt: obs.observationTime } },
            orderBy: { observationTime: "desc" },
          });
          if (prev) {
            const a = safeJsonParse<Record<string, unknown> | null>(String(obs.payload), null);
            const b = safeJsonParse<Record<string, unknown> | null>(String(prev.payload), null);
            if (a && b && (a.mintAuthority !== b.mintAuthority || a.freezeAuthority !== b.freezeAuthority)) {
              summary = "Token authority change detected between observations";
            }
          }
        }
      }
      if (summary) {
        const dedupeSince = alert.lastEvaluatedAt ?? since;
        const duplicate = await db.alertEvent.findFirst({
          where: { alertId: alert.id, summary, createdAt: { gte: dedupeSince } },
          select: { id: true },
        });
        if (!duplicate) {
          const created = await db.alertEvent.create({
            data: { alertId: alert.id, summary, payloadJson: null },
          });
          void emitWebhookEvent(
            alert.workspaceId,
            "alert.triggered",
            { alertId: alert.id, ventureId, kind: alert.kind, summary, eventId: created.id },
            `alert.triggered:${created.id}`
          ).catch(() => undefined);
        }
      }
      await db.alert.update({ where: { id: alert.id }, data: { lastEvaluatedAt: new Date() } });
    } catch (err) {
      log("alert evaluation failed", {
        alertId: alert.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

// Alert evaluation worker — event-driven over recent deltas.
registerJob("evaluate_alerts", async (ctx) => {
  const { ventureId } = ctx.payload as { ventureId: string };
  ctx.log("evaluating alerts", { ventureId });
  await evaluateAlertsForVenture(ventureId, (msg, data) => ctx.log(msg, data));
});

export async function ensureAlertSweepScheduled(): Promise<void> {
  const bucket = new Date().toISOString().slice(0, 16); // minute bucket
  const delayMs = 15 * 60 * 1000;
  await enqueue({
    kind: "alert_sweep",
    idempotencyKey: `alert_sweep:${bucket}`,
    payload: {},
    delayMs,
    timeoutMs: 5 * 60_000,
    maxAttempts: 2,
  }).catch(() => undefined);
}

registerJob("alert_sweep", async (ctx) => {
  await ensureAlertSweepScheduled();
  const ventures = await db.alert.findMany({
    where: { active: true },
    select: { ventureId: true },
    distinct: ["ventureId"],
    take: 200,
  });
  ctx.log("alert sweep", { ventures: ventures.length });
  for (const row of ventures) {
    try {
      await evaluateAlertsForVenture(row.ventureId, (msg, data) => ctx.log(msg, data));
    } catch (err) {
      ctx.log("alert sweep venture failed", { ventureId: row.ventureId, error: err instanceof Error ? err.message : String(err) });
    }
  }
});
