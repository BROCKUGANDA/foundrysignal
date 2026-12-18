/**
 * HTTP load test (no dependencies).
 *
 *   bun scripts/load-test.ts --url http://localhost:3000 --concurrency 50 --seconds 10 \
 *     --path /api/v1/health,/api/v1/capabilities,/api/v1/pricing
 *
 * Prints per-path percentile latencies, error rate and achieved requests/second
 * for the deployment it is pointed at. It measures; it does not assert a target.
 * Set LOAD_STRICT=1 to exit non-zero on any error response.
 */

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) {
  args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);
}

const base = (args.get("url") ?? "http://localhost:3000").replace(/\/$/, "");
const concurrency = Math.max(1, Number(args.get("concurrency") ?? 25));
const seconds = Math.max(1, Number(args.get("seconds") ?? 5));
const paths = (args.get("path") ?? "/api/v1/health,/api/v1/capabilities,/api/v1/pricing")
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean);

const latencies: Record<string, number[]> = Object.fromEntries(paths.map((p) => [p, []]));
const errors: Record<string, number> = Object.fromEntries(paths.map((p) => [p, 0]));
let completed = 0;

const started = Date.now();
const deadline = started + seconds * 1000;
let cursor = 0;

async function worker(): Promise<void> {
  while (Date.now() < deadline) {
    const path = paths[cursor++ % paths.length];
    const t0 = performance.now();
    try {
      const res = await fetch(base + path, { headers: { accept: "application/json" } });
      await res.arrayBuffer(); // consume the body so the connection is reusable
      latencies[path].push(performance.now() - t0);
      if (!res.ok) errors[path] += 1;
    } catch {
      errors[path] += 1;
    } finally {
      completed += 1;
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));
const elapsedSeconds = (Date.now() - started) / 1000;

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

const totalErrors = Object.values(errors).reduce((a, b) => a + b, 0);
console.log(`load test ${base} · concurrency ${concurrency} · ${elapsedSeconds.toFixed(1)}s`);
console.log(`requests: ${completed} · achieved: ${(completed / elapsedSeconds).toFixed(0)} req/s · errors: ${totalErrors}`);
for (const path of paths) {
  const values = latencies[path];
  const errs = errors[path];
  console.log(
    `${path.padEnd(26)} n=${String(values.length).padEnd(6)} p50=${percentile(values, 50).toFixed(0)}ms ` +
      `p95=${percentile(values, 95).toFixed(0)}ms p99=${percentile(values, 99).toFixed(0)}ms errors=${errs}`,
  );
}
if (process.env.LOAD_STRICT === "1" && totalErrors > 0) process.exit(1);

export {};
