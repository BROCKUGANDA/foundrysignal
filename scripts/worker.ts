/**
 * Standalone job worker.
 *
 *   WORKER_EMBEDDED=false bun run worker
 *
 * The queue uses database leases, so this process and the web process can
 * safely claim different jobs. Run exactly this process when the web process
 * has `WORKER_EMBEDDED=false`; otherwise the queue is processed in-process.
 */

import "../src/lib/jobs/collectors";
import "../src/lib/jobs/handlers";
import "../src/lib/domain/billing/lifecycle";
import { startWorker } from "../src/lib/jobs/queue";

if (process.env.WORKER_EMBEDDED === "false") {
  startWorker({ unref: false });
  console.log(JSON.stringify({ level: "info", component: "worker", message: "Standalone worker loop started" }));
} else {
  console.error(
    JSON.stringify({
      level: "error",
      component: "worker",
      message: "WORKER_EMBEDDED is not false. Set WORKER_EMBEDDED=false on the web process before running a separate worker.",
    }),
  );
  process.exit(1);
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    console.log(JSON.stringify({ level: "info", component: "worker", message: `Received ${signal}; exiting after the current batch` }));
    process.exit(0);
  });
}
