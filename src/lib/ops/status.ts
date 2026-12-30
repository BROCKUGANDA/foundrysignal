/**
 * Operational status — read-only checks over the job queue, payments, trading
 * records, backups, RPC health and deployed programs.
 *
 * This is the machine half of the runbook: the endpoint and CLI answer "is
 * anything stuck or unmonitored right now?" without mutating state. Thresholds
 * are deliberately conservative; a FAIL is a release/incident signal.
 */

import { readFile, statfs } from "node:fs/promises";
import os from "node:os";
import { createPublicClient, http } from "viem";
import { address, createSolanaRpc } from "@solana/kit";
import { db } from "@/lib/db";
import { probeEndpoint } from "@/lib/solana/mainnet";
import { networkProfile } from "@/lib/solana/networks";
import { attestationConfig } from "@/lib/solana/attestation";

export type OpsStatus = "PASS" | "WARN" | "FAIL";

export interface OpsCheck {
  id: string;
  title: string;
  status: OpsStatus;
  detail: string;
  remediation?: string;
}

export interface BackupState {
  path: string;
  completedAt: string | null;
  failedAt: string | null;
  ageHours: number | null;
  error: string | null;
}

export interface ProgramState {
  configured: boolean;
  found: boolean;
  executable: boolean;
  owner: string | null;
  error: string | null;
  missingEnv?: string[];
}

/** Host/process resource snapshot. Null values mean "could not be measured", never zero. */
export interface HostState {
  rssMb: number;
  heapUsedMb: number;
  totalMemoryMb: number;
  diskFreeGb: number | null;
  diskTotalGb: number | null;
  diskError: string | null;
}

export interface OpsSnapshot {
  generatedAt: string;
  environment: string;
  deploymentId: string | null;
  uptimeSeconds: number;
  dbLatencyMs: number | null;
  queue: Record<string, number>;
  deadLetters: number;
  oldestQueuedMinutes: number | null;
  stuckPayments: number;
  uncertainTrades: number;
  staleAttestations: number;
  /** Research runs created in the last 24h, and how many of those ended FAILED. */
  aiRunsTotal24h: number;
  aiRunsFailed24h: number;
  backup: BackupState | null;
  rpc: {
    host: string | null;
    healthy: boolean;
    latencyMs: number | null;
    error: string | null;
  } | null;
  solanaProgram: ProgramState | null;
  evmContract: ProgramState | null;
  host: HostState;
}

export interface OpsEvaluation {
  checks: OpsCheck[];
  ready: boolean;
  blockers: string[];
  warnings: string[];
}

const BACKUP_MAX_AGE_HOURS = 26;
const QUEUE_WARN_MINUTES = 10;
const QUEUE_FAIL_MINUTES = 60;
const DB_LATENCY_WARN_MS = 750;
const RPC_LATENCY_WARN_MS = 2_500;

export function evaluateOps(snapshot: OpsSnapshot): OpsEvaluation {
  const checks: OpsCheck[] = [];
  const add = (check: OpsCheck) => checks.push(check);

  add({
    id: "db-reachable",
    title: "Database reachable",
    status: snapshot.dbLatencyMs === null ? "FAIL" : "PASS",
    detail:
      snapshot.dbLatencyMs === null
        ? "A trivial query did not complete."
        : `SELECT 1 in ${snapshot.dbLatencyMs}ms.`,
    remediation: snapshot.dbLatencyMs === null ? "Check DATABASE_URL, connections and disk." : undefined,
  });
  if (snapshot.dbLatencyMs !== null && snapshot.dbLatencyMs > DB_LATENCY_WARN_MS) {
    add({
      id: "db-latency",
      title: "Database latency",
      status: "WARN",
      detail: `${snapshot.dbLatencyMs}ms is above the ${DB_LATENCY_WARN_MS}ms warning threshold.`,
      remediation: "Check connections, slow queries and host load.",
    });
  }

  add({
    id: "queue-dead-letters",
    title: "No dead-letter jobs",
    status: snapshot.deadLetters === 0 ? "PASS" : "FAIL",
    detail:
      snapshot.deadLetters === 0
        ? "No DEAD jobs."
        : `${snapshot.deadLetters} DEAD job(s) require inspection.`,
    remediation:
      snapshot.deadLetters === 0
        ? undefined
        : "Inspect JobRecord.lastError and replay or drop deliberately; do not silently retry forever.",
  });

  if (snapshot.oldestQueuedMinutes !== null && snapshot.oldestQueuedMinutes > QUEUE_WARN_MINUTES) {
    add({
      id: "queue-age",
      title: "Oldest queued job",
      status: snapshot.oldestQueuedMinutes > QUEUE_FAIL_MINUTES ? "FAIL" : "WARN",
      detail: `Oldest queued job is ${Math.round(snapshot.oldestQueuedMinutes)} minutes old.`,
      remediation: "Confirm the worker loop is alive and not blocked; check lease expiry.",
    });
  } else {
    add({
      id: "queue-age",
      title: "Oldest queued job",
      status: "PASS",
      detail:
        snapshot.oldestQueuedMinutes === null
          ? "Queue is empty."
          : `Oldest queued job is ${Math.round(snapshot.oldestQueuedMinutes)} minutes old.`,
    });
  }

  add({
    id: "billing-stuck",
    title: "No stuck checkout intents",
    status: snapshot.stuckPayments === 0 ? "PASS" : "WARN",
    detail:
      snapshot.stuckPayments === 0
        ? "No pending intents older than 30 minutes."
        : `${snapshot.stuckPayments} pending intent(s) older than 30 minutes; the watcher or payer needs attention.`,
    remediation:
      snapshot.stuckPayments === 0
        ? undefined
        : "Check the checkout watcher, the memo, and whether the transfer landed without being verified.",
  });

  add({
    id: "trading-uncertain",
    title: "No uncertain trades",
    status: snapshot.uncertainTrades === 0 ? "PASS" : "WARN",
    detail:
      snapshot.uncertainTrades === 0
        ? "No UNCERTAIN transaction records."
        : `${snapshot.uncertainTrades} UNCERTAIN transaction(s); reconcile against the chain.`,
    remediation:
      snapshot.uncertainTrades === 0 ? undefined : "Resolve each signature against RPC; never assume success.",
  });

  add({
    id: "attestations-stale",
    title: "No stale attestations",
    status: snapshot.staleAttestations === 0 ? "PASS" : "WARN",
    detail:
      snapshot.staleAttestations === 0
        ? "No attestation intent older than 15 minutes remains PREPARED/SUBMITTED."
        : `${snapshot.staleAttestations} attestation intent(s) older than 15 minutes.`,
    remediation:
      snapshot.staleAttestations === 0 ? undefined : "Confirm submission or expire the intent; check the configured cluster.",
  });

  // AI research is a flagship flow: a sustained failure ratio is a product
  // outage (usually an unconfigured or broken model provider), not noise.
  // One-off failures only warn; a majority-failing pipeline in production blocks.
  const aiFailureRatio = snapshot.aiRunsTotal24h > 0 ? snapshot.aiRunsFailed24h / snapshot.aiRunsTotal24h : 0;
  const aiSustainedFailure =
    snapshot.aiRunsFailed24h > 0 &&
    snapshot.aiRunsTotal24h >= 4 &&
    aiFailureRatio >= 0.5 &&
    snapshot.environment === "production";
  add({
    id: "ai-runs",
    title: "AI research runs succeeding",
    status:
      snapshot.aiRunsFailed24h === 0 ? "PASS" : aiSustainedFailure ? "FAIL" : "WARN",
    detail:
      snapshot.aiRunsTotal24h === 0
        ? "No research runs in the last 24h."
        : `${snapshot.aiRunsFailed24h}/${snapshot.aiRunsTotal24h} research run(s) failed in the last 24h (${Math.round(aiFailureRatio * 100)}%).`,
    remediation:
      snapshot.aiRunsFailed24h === 0
        ? undefined
        : "Inspect ResearchRun.failureReason; check the AI provider configuration (capabilities aiResearch) and the worker loop.",
  });

  // Host resources. Unmeasurable is WARN, never PASS: absence of evidence is
  // not evidence of headroom.
  const memoryRatio = snapshot.host.totalMemoryMb > 0 ? snapshot.host.rssMb / snapshot.host.totalMemoryMb : 0;
  add({
    id: "memory",
    title: "Process memory",
    status: memoryRatio > 0.85 ? "WARN" : "PASS",
    detail: `${snapshot.host.rssMb} MB RSS of ${snapshot.host.totalMemoryMb} MB host memory (heap ${snapshot.host.heapUsedMb} MB).`,
    remediation:
      memoryRatio > 0.85
        ? "Check for leaks and worker concurrency; a restart buys time, not a fix."
        : undefined,
  });

  const diskFree = snapshot.host.diskFreeGb;
  add({
    id: "disk-space",
    title: "Disk space",
    status: diskFree === null ? "WARN" : diskFree < 0.5 ? "FAIL" : diskFree < 2 ? "WARN" : "PASS",
    detail:
      diskFree === null
        ? `Disk usage could not be measured: ${snapshot.host.diskError ?? "unknown error"}.`
        : `${diskFree.toFixed(1)} GB free of ${snapshot.host.diskTotalGb?.toFixed(1) ?? "?"} GB on the working volume.`,
    remediation:
      diskFree !== null && diskFree < 2
        ? "Free space or move backups/logs off the volume before the next release."
        : diskFree === null
          ? "Check that the data directory is readable by the service account."
          : undefined,
  });

  if (!snapshot.backup) {
    add({
      id: "backup-fresh",
      title: "Backup freshness",
      status: snapshot.environment === "production" ? "FAIL" : "WARN",
      detail: "No backup status file was found.",
      remediation: "Run scripts/backup-postgres.mjs and set BACKUP_STATUS_FILE to its marker path.",
    });
  } else if (snapshot.backup.failedAt && (!snapshot.backup.completedAt || snapshot.backup.failedAt > snapshot.backup.completedAt)) {
    add({
      id: "backup-fresh",
      title: "Backup freshness",
      status: "FAIL",
      detail: `The last backup attempt failed at ${snapshot.backup.failedAt}.`,
      remediation: "Fix the backup failure and take a fresh dump before the next release.",
    });
  } else if (snapshot.backup.ageHours === null) {
    add({
      id: "backup-fresh",
      title: "Backup freshness",
      status: "WARN",
      detail: "The backup marker has no completedAt timestamp.",
    });
  } else if (snapshot.backup.ageHours > BACKUP_MAX_AGE_HOURS) {
    add({
      id: "backup-fresh",
      title: "Backup freshness",
      status: "FAIL",
      detail: `Last successful backup is ${snapshot.backup.ageHours.toFixed(1)}h old (limit ${BACKUP_MAX_AGE_HOURS}h).`,
      remediation: "Take a backup and run a restore drill before declaring readiness.",
    });
  } else {
    add({
      id: "backup-fresh",
      title: "Backup freshness",
      status: "PASS",
      detail: `Last successful backup ${snapshot.backup.ageHours.toFixed(1)}h ago.`,
    });
  }

  if (!snapshot.rpc) {
    add({
      id: "rpc-mainnet",
      title: "Mainnet RPC health",
      status: "FAIL",
      detail: "The configured RPC did not answer.",
      remediation: "Use a production provider and a second provider as fallback.",
    });
  } else if (!snapshot.rpc.healthy) {
    add({
      id: "rpc-mainnet",
      title: "Mainnet RPC health",
      status: "FAIL",
      detail: `${snapshot.rpc.host ?? "RPC"} is unhealthy${snapshot.rpc.error ? `: ${snapshot.rpc.error}` : ""}.`,
      remediation: "Check the provider status page and fail over to the secondary endpoint.",
    });
  } else if (snapshot.rpc.latencyMs !== null && snapshot.rpc.latencyMs > RPC_LATENCY_WARN_MS) {
    add({
      id: "rpc-mainnet",
      title: "Mainnet RPC health",
      status: "WARN",
      detail: `${snapshot.rpc.host} answered in ${snapshot.rpc.latencyMs}ms (warn above ${RPC_LATENCY_WARN_MS}ms).`,
      remediation: "Compare providers/regions; measure p95, not just this sample.",
    });
  } else {
    add({
      id: "rpc-mainnet",
      title: "Mainnet RPC health",
      status: "PASS",
      detail: `${snapshot.rpc.host} healthy in ${snapshot.rpc.latencyMs}ms.`,
    });
  }

  if (!snapshot.solanaProgram || !snapshot.solanaProgram.configured) {
    const missing = snapshot.solanaProgram?.missingEnv?.join(", ");
    add({
      id: "solana-program",
      title: "Solana attestation program deployed",
      status: "WARN",
      detail: missing
        ? `Attestation configuration incomplete: ${missing}.`
        : "EVIDENCE_REGISTRY_PROGRAM_ID / SAS configuration is not set; attestations fail closed.",
      remediation: "Set SAS_CREDENTIAL and SAS_SCHEMA (and SAS_PROGRAM_ID if overriding the default), or accept the disabled surface.",
    });
  } else if (!snapshot.solanaProgram.found || !snapshot.solanaProgram.executable) {
    add({
      id: "solana-program",
      title: "Solana program deployed",
      status: "FAIL",
      detail: snapshot.solanaProgram.error
        ? `Program read failed: ${snapshot.solanaProgram.error}`
        : "The configured program account is missing or not executable.",
      remediation: "Confirm the program id matches the deployed cluster and the account owner is the loader.",
    });
  } else {
    add({
      id: "solana-program",
      title: "Solana program deployed",
      status: "PASS",
      detail: `Executable program at ${snapshot.solanaProgram.owner ?? "loader"}.`,
    });
  }

  if (!snapshot.evmContract || !snapshot.evmContract.configured) {
    add({
      id: "evm-contract",
      title: "EVM contract deployed",
      status: "WARN",
      detail: "EVM_EVIDENCE_REGISTRY_ADDRESS is not set; the mirror is optional.",
    });
  } else if (!snapshot.evmContract.found) {
    add({
      id: "evm-contract",
      title: "EVM contract deployed",
      status: "FAIL",
      detail: snapshot.evmContract.error
        ? `Contract read failed: ${snapshot.evmContract.error}`
        : "No bytecode at the configured address.",
      remediation: "Verify EVM_RPC_URL/chain id and the deployed address.",
    });
  } else {
    add({
      id: "evm-contract",
      title: "EVM contract deployed",
      status: "PASS",
      detail: "Bytecode present at the configured address.",
    });
  }

  add({
    id: "process-uptime",
    title: "Process uptime",
    status: snapshot.uptimeSeconds > 120 ? "PASS" : "WARN",
    detail: `${Math.round(snapshot.uptimeSeconds)}s since start.`,
    remediation:
      snapshot.uptimeSeconds > 120 ? undefined : "A very recent restart: recheck after the worker and providers settle.",
  });

  const blockers = checks.filter((check) => check.status === "FAIL").map((check) => check.id);
  const warnings = checks.filter((check) => check.status === "WARN").map((check) => check.id);
  return { checks, ready: blockers.length === 0, blockers, warnings };
}

async function readBackupState(): Promise<BackupState | null> {
  const path = process.env.BACKUP_STATUS_FILE?.trim() || "/mnt/data/backups/foundrysignal/last-backup.json";
  try {
    // The marker lives outside the project (operator-configured absolute path),
    // so tracing it would pull the whole repository into the server bundle.
    const raw = await readFile(/*turbopackIgnore: true*/ path, "utf8");
    const parsed = JSON.parse(raw) as { completedAt?: string; failedAt?: string; error?: string };
    const completedAt = typeof parsed.completedAt === "string" ? parsed.completedAt : null;
    const ageHours = completedAt ? (Date.now() - new Date(completedAt).getTime()) / 3_600_000 : null;
    return {
      path,
      completedAt,
      failedAt: typeof parsed.failedAt === "string" ? parsed.failedAt : null,
      ageHours: ageHours !== null && Number.isFinite(ageHours) ? ageHours : null,
      error: typeof parsed.error === "string" ? parsed.error : null,
    };
  } catch {
    return null;
  }
}

async function probeSolanaProgram(): Promise<ProgramState | null> {
  const config = attestationConfig();
  if (!config.configured || !config.programId) {
    return {
      configured: false,
      found: false,
      executable: false,
      owner: null,
      error: null,
      missingEnv: config.missingEnv,
    };
  }
  const programId = config.programId;
  const network = config.network;
  const profile = network === "mainnet-beta" || network === "testnet" || network === "devnet"
    ? networkProfile(network)
    : networkProfile("devnet");
  try {
    const rpc = createSolanaRpc(profile.rpcUrl);
    const info = await rpc.getAccountInfo(address(programId), { encoding: "base64" }).send();
    return {
      configured: true,
      found: !!info.value,
      executable: !!info.value?.executable,
      owner: info.value ? String(info.value.owner) : null,
      error: null,
      missingEnv: [],
    };
  } catch (err) {
    return {
      configured: true,
      found: false,
      executable: false,
      owner: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function probeEvmContract(): Promise<ProgramState | null> {
  const contract = process.env.EVM_EVIDENCE_REGISTRY_ADDRESS?.trim();
  const rpcUrl = process.env.EVM_RPC_URL?.trim();
  // The EVM mirror is optional. With no address, report "not configured"
  // (WARN), even if an EVM RPC happens to be set for other purposes.
  if (!contract) return null;
  if (!rpcUrl) {
    return { configured: true, found: false, executable: false, owner: null, error: "EVM_RPC_URL is not set." };
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(contract)) {
    return { configured: true, found: false, executable: false, owner: null, error: "Invalid contract address." };
  }
  try {
    const client = createPublicClient({ transport: http(rpcUrl) });
    const code = await client.getCode({ address: contract as `0x${string}` });
    return {
      configured: true,
      found: !!code && code !== "0x",
      executable: !!code && code !== "0x",
      owner: null,
      error: null,
    };
  } catch (err) {
    return {
      configured: true,
      found: false,
      executable: false,
      owner: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function collectOpsStatus(opts?: { probeNetwork?: boolean }): Promise<OpsSnapshot> {
  const generatedAt = new Date().toISOString();
  const started = Date.now();
  let dbLatencyMs: number | null = null;
  let queue: Record<string, number> = {};
  let deadLetters = 0;
  let oldestQueuedMinutes: number | null = null;
  let stuckPayments = 0;
  let uncertainTrades = 0;
  let staleAttestations = 0;
  let aiRunsTotal24h = 0;
  let aiRunsFailed24h = 0;

  try {
    await db.$queryRaw`SELECT 1`;
    dbLatencyMs = Date.now() - started;
    const grouped = await db.jobRecord.groupBy({ by: ["status"], _count: { _all: true } });
    queue = Object.fromEntries(grouped.map((row) => [row.status, row._count._all]));
    deadLetters = queue.DEAD ?? 0;
    const oldest = await db.jobRecord.findFirst({
      where: { status: { in: ["QUEUED", "RUNNING"] } },
      orderBy: { runAt: "asc" },
      select: { runAt: true },
    });
    oldestQueuedMinutes = oldest ? Math.max(0, (Date.now() - oldest.runAt.getTime()) / 60_000) : null;
    stuckPayments = await db.billingCheckout.count({
      where: { status: "PENDING", createdAt: { lt: new Date(Date.now() - 30 * 60_000) } },
    });
    uncertainTrades = await db.transactionRecord.count({ where: { status: "UNCERTAIN" } });
    staleAttestations = await db.onchainAttestation.count({
      where: {
        status: { in: ["PREPARED", "SUBMITTED"] },
        createdAt: { lt: new Date(Date.now() - 15 * 60_000) },
      },
    });
    const since24h = new Date(Date.now() - 24 * 60 * 60_000);
    aiRunsTotal24h = await db.researchRun.count({ where: { createdAt: { gte: since24h } } });
    aiRunsFailed24h = await db.researchRun.count({ where: { createdAt: { gte: since24h }, status: "FAILED" } });
  } catch {
    dbLatencyMs = null;
  }

  const [backup, solanaProgram, evmContract] = await Promise.all([
    readBackupState(),
    probeSolanaProgram(),
    probeEvmContract(),
  ]);

  let rpc: OpsSnapshot["rpc"] = null;
  if (opts?.probeNetwork !== false) {
    const primaryUrl = process.env.SOLANA_RPC_URL?.trim();
    if (primaryUrl) {
      const probe = await probeEndpoint(primaryUrl, 8_000);
      rpc = {
        host: probe.host,
        healthy: probe.healthy && probe.cluster === "mainnet-beta",
        latencyMs: probe.latencyMs,
        error: probe.error,
      };
    }
  }

  // Host resources: cheap, always measurable enough to catch a runaway worker
  // or a full disk before they turn into an outage.
  const mem = process.memoryUsage();
  let diskFreeGb: number | null = null;
  let diskTotalGb: number | null = null;
  let diskError: string | null = null;
  try {
    const fsStat = await statfs(process.cwd());
    diskFreeGb = (Number(fsStat.bavail) * Number(fsStat.bsize)) / 1e9;
    diskTotalGb = (Number(fsStat.blocks) * Number(fsStat.bsize)) / 1e9;
  } catch (err) {
    diskError = err instanceof Error ? err.message : String(err);
  }
  const host: HostState = {
    rssMb: Math.round(mem.rss / 1e6),
    heapUsedMb: Math.round(mem.heapUsed / 1e6),
    totalMemoryMb: Math.round(os.totalmem() / 1e6),
    diskFreeGb,
    diskTotalGb,
    diskError,
  };

  return {
    generatedAt,
    environment: process.env.NODE_ENV ?? "development",
    deploymentId: process.env.DEPLOYMENT_ID?.trim() || null,
    uptimeSeconds: process.uptime(),
    dbLatencyMs,
    queue,
    deadLetters,
    oldestQueuedMinutes,
    stuckPayments,
    uncertainTrades,
    staleAttestations,
    aiRunsTotal24h,
    aiRunsFailed24h,
    backup,
    rpc,
    solanaProgram,
    evmContract,
    host,
  };
}
