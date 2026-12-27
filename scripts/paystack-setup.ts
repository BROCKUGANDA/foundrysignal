/**
 * Idempotently creates/updates the Paystack monthly USD plans for the paid
 * FoundrySignal catalog and stores each PLN_… code on its Plan row.
 *
 *   bun run billing:paystack:setup
 *
 * Safe to re-run. Existing plans are updated in place only when the local
 * amount/currency/interval differs.
 */

import { db } from "@/lib/db";
import { ensurePlans, PAID_PLAN_CODES } from "@/lib/domain/billing/plans";
import {
  getPaystackConfig,
  parsePlan,
  parsePlanList,
  paystackRequest,
  usdMicrosToPaystackAmount,
  type PaystackPlanRecord,
} from "@/lib/domain/billing/paystack";

function planName(code: string): string {
  return `FoundrySignal ${code}`;
}

async function listAllPlans(): Promise<PaystackPlanRecord[]> {
  const out: PaystackPlanRecord[] = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await paystackRequest(`/plan?perPage=100&page=${page}`, { method: "GET" }, parsePlanList);
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

async function main(): Promise<void> {
  const config = getPaystackConfig();
  if (config.missingEnv.includes("PAYSTACK_SECRET_KEY")) {
    throw new Error("PAYSTACK_SECRET_KEY is required. Set it in .env before running billing:paystack:setup.");
  }
  await ensurePlans();
  const existing = await listAllPlans();
  const byName = new Map(existing.map((p) => [p.name, p]));

  for (const code of PAID_PLAN_CODES) {
    const plan = await db.plan.findUnique({ where: { code } });
    if (!plan || !plan.active) {
      console.log(`- ${code}: skipped (missing/inactive plan row)`);
      continue;
    }
    if (plan.currency !== "USD") {
      throw new Error(`${code}: plan currency is ${plan.currency}; Paystack setup requires USD.`);
    }
    const amount = usdMicrosToPaystackAmount(plan.monthlyPriceMicros);
    const name = planName(code);
    const found = byName.get(name);
    if (found) {
      if (found.amount !== amount || found.currency !== "USD" || found.interval !== "monthly") {
        await paystackRequest(
          `/plan/${encodeURIComponent(found.planCode)}`,
          {
            method: "PUT",
            body: JSON.stringify({
              name,
              amount,
              interval: "monthly",
              currency: "USD",
              send_invoices: true,
              send_sms: false,
            }),
          },
          (data) => data
        );
        console.log(`~ ${code}: updated ${found.planCode} (${amount} USD cents/month)`);
      } else {
        console.log(`= ${code}: ${found.planCode} already matches`);
      }
      await db.plan.update({ where: { code }, data: { paystackPlanCode: found.planCode } });
      continue;
    }

    const created = await paystackRequest(
      "/plan",
      {
        method: "POST",
        body: JSON.stringify({
          name,
          amount,
          interval: "monthly",
          currency: "USD",
          send_invoices: true,
          send_sms: false,
        }),
      },
      parsePlan
    );
    await db.plan.update({ where: { code }, data: { paystackPlanCode: created.planCode } });
    console.log(`+ ${code}: created ${created.planCode} (${amount} USD cents/month)`);
  }

  console.log("Paystack plan setup complete. Checkout is ready when both PAYSTACK_SECRET_KEY and the webhook secret are configured.");
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
