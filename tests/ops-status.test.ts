// Ops checklist evaluation — pure, no database and no network.

import { describe, expect, test } from "bun:test";
import { evaluateOps, type OpsSnapshot } from "@/lib/ops/status";

const now = new Date().toISOString();

const good: OpsSnapshot = {
  generatedAt: now,
  environment: "production",
  deploymentId: "fs-test",
  uptimeSeconds: 3_600,
  dbLatencyMs: 8,
  queue: { COMPLETED: 120 },
  deadLetters: 0,
  oldestQueuedMinutes: null,
  stuckPayments: 0,
  uncertainTrades: 0,
  staleAttestations: 0,
  aiRunsTotal24h: 10,
  aiRunsFailed24h: 0,
  backup: { path: "/backups/last-backup.json", completedAt: now, failedAt: null, ageHours: 2, error: null },
  rpc: { host: "mainnet.helius-rpc.com", healthy: true, latencyMs: 120, error: null },
  solanaProgram: { configured: true, found: true, executable: true, owner: "BPFLoaderUpgradeab1e11111111111111111111111", error: null },
  evmContract: { configured: true, found: true, executable: true, owner: null, error: null },
  host: { rssMb: 200, heapUsedMb: 80, totalMemoryMb: 8_000, diskFreeGb: 50, diskTotalGb: 500, diskError: null },
};

function statusOf(snapshot: OpsSnapshot, id: string) {
  return evaluateOps(snapshot).checks.find((check) => check.id === id)?.status;
}

describe("evaluateOps", () => {
  test("a healthy deployment is ready", () => {
    const report = evaluateOps(good);
    expect(report.ready).toBe(true);
    expect(report.blockers).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  test("dead letters block", () => {
    const report = evaluateOps({ ...good, deadLetters: 2, queue: { DEAD: 2 } });
    expect(report.ready).toBe(false);
    expect(report.blockers).toContain("queue-dead-letters");
  });

  test("a queue older than an hour blocks; ten minutes only warns", () => {
    expect(statusOf({ ...good, oldestQueuedMinutes: 15 }, "queue-age")).toBe("WARN");
    const blocked = evaluateOps({ ...good, oldestQueuedMinutes: 61 });
    expect(blocked.ready).toBe(false);
    expect(blocked.blockers).toContain("queue-age");
  });

  test("stuck payments and uncertain trades warn", () => {
    expect(statusOf({ ...good, stuckPayments: 1 }, "billing-stuck")).toBe("WARN");
    expect(statusOf({ ...good, uncertainTrades: 1 }, "trading-uncertain")).toBe("WARN");
    expect(evaluateOps({ ...good, stuckPayments: 1 }).ready).toBe(true);
  });

  test("isolated AI run failures warn, sustained production failures block", () => {
    // A single failure among many runs is noise: warn only.
    expect(statusOf({ ...good, aiRunsFailed24h: 1 }, "ai-runs")).toBe("WARN");
    // Majority-failing pipeline with meaningful volume in production blocks.
    expect(statusOf({ ...good, aiRunsTotal24h: 8, aiRunsFailed24h: 6 }, "ai-runs")).toBe("FAIL");
    // The same ratio in development (e.g. unconfigured provider) only warns.
    expect(
      statusOf({ ...good, environment: "development", aiRunsTotal24h: 8, aiRunsFailed24h: 6 }, "ai-runs"),
    ).toBe("WARN");
    // Low volume never blocks on a fluke.
    expect(statusOf({ ...good, aiRunsTotal24h: 2, aiRunsFailed24h: 2 }, "ai-runs")).toBe("WARN");
    expect(statusOf({ ...good, aiRunsTotal24h: 0 }, "ai-runs")).toBe("PASS");
  });

  test("a missing backup fails production and warns development", () => {
    expect(statusOf({ ...good, backup: null }, "backup-fresh")).toBe("FAIL");
    expect(statusOf({ ...good, environment: "development", backup: null }, "backup-fresh")).toBe("WARN");
  });

  test("an old backup fails", () => {
    const report = evaluateOps({
      ...good,
      backup: { path: "/backups/last-backup.json", completedAt: now, failedAt: null, ageHours: 30, error: null },
    });
    expect(report.ready).toBe(false);
    expect(report.blockers).toContain("backup-fresh");
  });

  test("a failed backup after a success fails", () => {
    const report = evaluateOps({
      ...good,
      backup: {
        path: "/backups/last-backup.json",
        completedAt: "2026-11-26T00:00:00.000Z",
        failedAt: "2026-11-27T00:00:00.000Z",
        ageHours: 30,
        error: "failed",
      },
    });
    expect(report.blockers).toContain("backup-fresh");
  });

  test("an unreachable RPC blocks", () => {
    const report = evaluateOps({
      ...good,
      rpc: { host: "mainnet.helius-rpc.com", healthy: false, latencyMs: 8_000, error: "timed out" },
    });
    expect(report.ready).toBe(false);
    expect(report.blockers).toContain("rpc-mainnet");
  });

  test("a configured but missing program blocks; unconfigured only warns", () => {
    expect(
      statusOf(
        { ...good, solanaProgram: { configured: true, found: false, executable: false, owner: null, error: null } },
        "solana-program",
      ),
    ).toBe("FAIL");
    expect(
      statusOf(
        { ...good, solanaProgram: { configured: false, found: false, executable: false, owner: null, error: null } },
        "solana-program",
      ),
    ).toBe("WARN");
  });

  test("a configured EVM address with no code blocks", () => {
    expect(
      statusOf(
        { ...good, evmContract: { configured: true, found: false, executable: false, owner: null, error: null } },
        "evm-contract",
      ),
    ).toBe("FAIL");
  });

  test("host resources: high memory warns, low disk warns then blocks, unmeasurable disk never passes", () => {
    expect(statusOf({ ...good, host: { ...good.host, rssMb: 7_600 } }, "memory")).toBe("WARN");
    expect(statusOf({ ...good, host: { ...good.host, diskFreeGb: 1 } }, "disk-space")).toBe("WARN");
    expect(statusOf({ ...good, host: { ...good.host, diskFreeGb: 0.2 } }, "disk-space")).toBe("FAIL");
    expect(statusOf({ ...good, host: { ...good.host, diskFreeGb: null, diskError: "EACCES" } }, "disk-space")).toBe("WARN");
  });
});
