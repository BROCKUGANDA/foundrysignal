// Paystack billing provider — hosted checkout, server-side verification,
// signature-verified webhooks and subscription lifecycle.
//
// HONESTY RULE: when the environment lacks Paystack credentials or paid plans
// have no Paystack plan mapping, every surface reports CONFIGURATION_REQUIRED
// and no payment state is simulated.

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Subscription } from "@prisma/client";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { isRecord } from "@/lib/contracts/guards";
import { recordAudit } from "@/lib/domain/shared/audit";
import { enqueue } from "@/lib/jobs/queue";
import type { AuthContext } from "@/lib/auth/context";
import { withWorkspaceLock } from "./quota";
import { ensurePlans, PAID_PLAN_CODES } from "./plans";
import {
  sendPaymentFailedEmail,
  sendPaymentSucceededEmail,
  sendSubscriptionCanceledEmail,
  sendRefundFailedEmail,
  sendRefundProcessedEmail,
} from "./notifications";

export const BILLING_PROVIDER = "paystack";
export const PAYSTACK_API_BASE = "https://api.paystack.co";
export const PAYSTACK_CURRENCY = "USD";

const API_TIMEOUT_MS = 15_000;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const FALLBACK_PERIOD_DAYS = 30;

export interface PaystackConfigStatus {
  provider: "paystack";
  configured: boolean;
  checkoutReady: boolean;
  webhookReady: boolean;
  missingEnv: string[];
  currency: "USD";
}

export interface PaystackStatus extends PaystackConfigStatus {
  configuredPlans: string[];
  unconfiguredPlans: string[];
}

function secretKey(): string | undefined {
  const value = process.env.PAYSTACK_SECRET_KEY?.trim();
  return value || undefined;
}

function webhookSecret(): string | undefined {
  const value = process.env.PAYSTACK_WEBHOOK_SECRET?.trim();
  return value || undefined;
}

export function getPaystackConfig(): PaystackConfigStatus {
  const hasSecret = !!secretKey();
  const hasWebhookSecret = !!webhookSecret();
  const missingEnv: string[] = [];
  if (!hasSecret) missingEnv.push("PAYSTACK_SECRET_KEY");
  if (!hasWebhookSecret) missingEnv.push("PAYSTACK_WEBHOOK_SECRET");
  const webhookReady = hasWebhookSecret || hasSecret;
  return {
    provider: "paystack",
    configured: hasSecret && webhookReady,
    checkoutReady: hasSecret,
    webhookReady,
    missingEnv,
    currency: PAYSTACK_CURRENCY,
  };
}

/** Reads the paid-plan mapping from the database. Call ensurePlans first. */
export async function getPaystackStatus(): Promise<PaystackStatus> {
  const config = getPaystackConfig();
  await ensurePlans();
  const plans = await db.plan.findMany({
    where: { code: { in: [...PAID_PLAN_CODES] }, active: true },
    select: { code: true, paystackPlanCode: true },
  });
  const byCode = new Map(plans.map((p) => [p.code, p.paystackPlanCode]));
  const configuredPlans: string[] = [];
  const unconfiguredPlans: string[] = [];
  for (const code of PAID_PLAN_CODES) {
    if (byCode.get(code)) configuredPlans.push(code);
    else unconfiguredPlans.push(code);
  }
  const checkoutReady = !!secretKey() && unconfiguredPlans.length === 0;
  return {
    ...config,
    checkoutReady,
    configured: checkoutReady && config.webhookReady,
    configuredPlans,
    unconfiguredPlans,
  };
}

function stringField(value: Record<string, unknown>, key: string): string | null {
  const raw = value[key];
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function numberField(value: Record<string, unknown>, key: string): number | null {
  const raw = value[key];
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function isUniqueError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return error.code === "P2002";
}

function parseMetadata(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function addMonths(date: Date, months: number): Date {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
}

export function usdMicrosToPaystackAmount(micros: number): number {
  if (!Number.isSafeInteger(micros) || micros <= 0 || micros % 10_000 !== 0) {
    throw new ApiHttpError("VALIDATION_FAILED", "Plan price must be a positive whole-cent USD amount.", false);
  }
  return micros / 10_000;
}

interface InitializeData {
  authorizationUrl: string;
  reference: string;
}

function parseInitializeData(data: unknown): InitializeData {
  if (!isRecord(data)) throw new Error("Paystack initialize response has no data object");
  const authorizationUrl = stringField(data, "authorization_url");
  const reference = stringField(data, "reference");
  if (!authorizationUrl || !reference) throw new Error("Paystack initialize response is missing authorization_url/reference");
  return { authorizationUrl, reference };
}

interface PaystackTransaction {
  id: string;
  status: string;
  reference: string;
  amount: number;
  currency: string;
  paidAt: Date | null;
  channel: string | null;
  receiptNumber: string | null;
  metadata: Record<string, unknown> | null;
  customerCode: string | null;
  customerId: string | null;
  planCode: string | null;
}

function parseTransaction(data: unknown): PaystackTransaction {
  if (!isRecord(data)) throw new Error("Paystack verify response has no data object");
  const id = numberField(data, "id");
  const status = stringField(data, "status");
  const reference = stringField(data, "reference");
  const amount = numberField(data, "amount");
  const currency = stringField(data, "currency");
  if (id === null || !status || !reference || amount === null || !currency) {
    throw new Error("Paystack verify response is missing required fields");
  }
  const customer = isRecord(data.customer) ? data.customer : null;
  const planObject = isRecord(data.plan_object) ? data.plan_object : null;
  const planCode =
    (planObject ? stringField(planObject, "plan_code") : null) ??
    stringField(data, "plan") ??
    stringField(data, "plan_code");
  return {
    id: String(id),
    status,
    reference,
    amount,
    currency,
    paidAt: parseDate(data.paid_at) ?? parseDate(data.paidAt),
    channel: stringField(data, "channel"),
    receiptNumber: stringField(data, "receipt_number"),
    metadata: parseMetadata(data.metadata),
    customerCode: customer ? stringField(customer, "customer_code") : null,
    customerId: customer && numberField(customer, "id") !== null ? String(numberField(customer, "id")) : null,
    planCode,
  };
}

interface PaystackSubscription {
  code: string;
  status: string;
  planCode: string | null;
  customerCode: string | null;
  customerId: string | null;
  nextPaymentDate: Date | null;
  emailToken: string | null;
  createdAt: Date | null;
}

function parseSubscription(data: unknown): PaystackSubscription {
  if (!isRecord(data)) throw new Error("Paystack subscription response has no data object");
  const code = stringField(data, "subscription_code");
  const status = stringField(data, "status");
  if (!code || !status) throw new Error("Paystack subscription response is missing code/status");
  const plan = isRecord(data.plan) ? data.plan : null;
  const customer = isRecord(data.customer) ? data.customer : null;
  const customerId = customer ? numberField(customer, "id") : null;
  return {
    code,
    status,
    planCode: plan ? stringField(plan, "plan_code") : null,
    customerCode: customer ? stringField(customer, "customer_code") : null,
    customerId: customerId === null ? null : String(customerId),
    nextPaymentDate: parseDate(data.next_payment_date),
    emailToken: stringField(data, "email_token"),
    createdAt: parseDate(data.createdAt) ?? parseDate(data.created_at),
  };
}

function parseSubscriptionList(data: unknown): PaystackSubscription[] {
  if (!Array.isArray(data)) throw new Error("Paystack subscription list is not an array");
  return data.map((item) => parseSubscription(item));
}

function parseManageLink(data: unknown): string {
  if (!isRecord(data)) throw new Error("Paystack manage-link response has no data object");
  const link = stringField(data, "link");
  if (!link) throw new Error("Paystack manage-link response is missing link");
  return link;
}

export interface PaystackPlanRecord {
  planCode: string;
  name: string;
  amount: number;
  currency: string;
  interval: string;
}

export function parsePlan(data: unknown): PaystackPlanRecord {
  if (!isRecord(data)) throw new Error("Paystack plan response has no data object");
  const planCode = stringField(data, "plan_code");
  const name = stringField(data, "name");
  const amount = numberField(data, "amount");
  const currency = stringField(data, "currency");
  const interval = stringField(data, "interval");
  if (!planCode || !name || amount === null || !currency || !interval) {
    throw new Error("Paystack plan response is missing required fields");
  }
  return { planCode, name, amount, currency, interval };
}

export function parsePlanList(data: unknown): PaystackPlanRecord[] {
  if (!Array.isArray(data)) throw new Error("Paystack plan list is not an array");
  return data.map((item) => parsePlan(item));
}

/** Paystack API request helper. Never logs or returns the secret key. */
export async function paystackRequest<T>(
  path: string,
  init: RequestInit | undefined,
  parse: (data: unknown) => T
): Promise<T> {
  const key = secretKey();
  if (!key) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "Paystack is not configured. Set PAYSTACK_SECRET_KEY.", false, {
      requiredEnv: ["PAYSTACK_SECRET_KEY"],
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${key}`);
  headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await fetch(`${PAYSTACK_API_BASE}${path}`, { ...init, headers, signal: controller.signal });
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError";
    throw new ApiHttpError(
      "PROVIDER_UNAVAILABLE",
      aborted ? "Paystack timed out — try again." : "Paystack could not be reached — try again.",
      true,
      { provider: BILLING_PROVIDER }
    );
  } finally {
    clearTimeout(timer);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "Paystack returned an unreadable response.", res.status >= 500, {
      provider: BILLING_PROVIDER,
    });
  }
  const record = isRecord(body) ? body : null;
  const message = record ? stringField(record, "message") : null;
  if (!res.ok || !record || record.status !== true) {
    if (res.status === 429) {
      throw new ApiHttpError("PROVIDER_RATE_LIMITED", "Paystack rate limit reached — try again shortly.", true, {
        provider: BILLING_PROVIDER,
      });
    }
    if (res.status >= 500) {
      throw new ApiHttpError("PROVIDER_UNAVAILABLE", "Paystack is temporarily unavailable — try again.", true, {
        provider: BILLING_PROVIDER,
      });
    }
    throw new ApiHttpError(
      "PROVIDER_UNAVAILABLE",
      message ?? `Paystack rejected the request (HTTP ${res.status}).`,
      false,
      { provider: BILLING_PROVIDER }
    );
  }
  try {
    return parse(record.data);
  } catch (err) {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", `Paystack response was malformed: ${err instanceof Error ? err.message : "unknown"}`, false, {
      provider: BILLING_PROVIDER,
    });
  }
}

export interface CreatedCheckout {
  provider: "paystack";
  reference: string;
  authorizationUrl: string;
  planCode: string;
  amountSubunit: number;
  amountDisplay: string;
  currency: "USD";
}

const CHECKOUT_REUSE_WINDOW_MS = 30 * 60 * 1000;
const CHECKOUT_INFLIGHT_WINDOW_MS = 60 * 1000;

function checkoutResponse(row: {
  reference: string;
  authorizationUrl: string;
  planCode: string;
  amountSubunit: number;
}): CreatedCheckout {
  return {
    provider: "paystack",
    reference: row.reference,
    authorizationUrl: row.authorizationUrl,
    planCode: row.planCode,
    amountSubunit: row.amountSubunit,
    amountDisplay: (row.amountSubunit / 100).toFixed(2),
    currency: PAYSTACK_CURRENCY,
  };
}

/** Confirms the live Paystack plan matches the local price/currency/interval. */
async function validateRemotePlan(planCode: string, expected: { amount: number; currency: string; interval: string }) {
  const remote = await paystackRequest(
    `/plan/${encodeURIComponent(planCode)}`,
    { method: "GET" },
    parsePlan
  );
  if (
    remote.amount !== expected.amount ||
    remote.currency.toUpperCase() !== expected.currency.toUpperCase() ||
    remote.interval.toLowerCase() !== expected.interval.toLowerCase()
  ) {
    throw new ApiHttpError(
      "CONFIGURATION_REQUIRED",
      `Paystack plan ${planCode} does not match the local catalog. Run: bun run billing:paystack:setup`,
      false,
      {
        planCode,
        expected: { amount: expected.amount, currency: expected.currency, interval: expected.interval },
        actual: { amount: remote.amount, currency: remote.currency, interval: remote.interval },
        action: "billing:paystack:setup",
      }
    );
  }
}

export async function initializeCheckout(input: {
  workspaceId: string;
  userId: string;
  email: string;
  planCode: string;
  origin: string;
}): Promise<CreatedCheckout> {
  await ensurePlans();
  const plan = await db.plan.findFirst({ where: { code: input.planCode, active: true } });
  if (!plan) throw new ApiHttpError("NOT_FOUND", `Unknown plan: ${input.planCode}`, false);
  if (plan.monthlyPriceMicros === 0) {
    throw new ApiHttpError("VALIDATION_FAILED", "Explorer is free — no checkout is required.", false);
  }
  if (plan.monthlyPriceMicros < 0) {
    throw new ApiHttpError("VALIDATION_FAILED", `${plan.code} is quoted by sales — no self-serve checkout.`, false);
  }
  if (plan.currency !== PAYSTACK_CURRENCY) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", `Plan ${plan.code} is not priced in ${PAYSTACK_CURRENCY}.`, false);
  }
  if (!plan.paystackPlanCode) {
    throw new ApiHttpError(
      "CONFIGURATION_REQUIRED",
      `Plan ${plan.code} has no Paystack plan code. Run: bun run billing:paystack:setup`,
      false,
      { planCode: plan.code, action: "billing:paystack:setup" }
    );
  }
  const status = await getPaystackStatus();
  if (!status.checkoutReady) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "Paystack checkout is not configured for this deployment.", false, {
      requiredEnv: status.missingEnv,
      unconfiguredPlans: status.unconfiguredPlans,
    });
  }

  const amountSubunit = usdMicrosToPaystackAmount(plan.monthlyPriceMicros);
  await validateRemotePlan(plan.paystackPlanCode, {
    amount: amountSubunit,
    currency: PAYSTACK_CURRENCY,
    interval: "monthly",
  });

  const now = new Date();
  const origin = input.origin.replace(/\/+$/, "");
  const prepared = await withWorkspaceLock(input.workspaceId, async (tx) => {
    const active = await tx.subscription.findMany({
      where: {
        workspaceId: input.workspaceId,
        status: { in: ["ACTIVE", "TRIALING"] },
        OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gte: now } }],
      },
    });
    const activePlanIds = [...new Set(active.map((s) => s.planId))];
    const activePlans = activePlanIds.length
      ? await tx.plan.findMany({ where: { id: { in: activePlanIds } }, select: { id: true, code: true, monthlyPriceMicros: true } })
      : [];
    const activePlanById = new Map(activePlans.map((p) => [p.id, p]));
    for (const sub of active) {
      const activePlan = activePlanById.get(sub.planId);
      if (activePlan && activePlan.monthlyPriceMicros < 0) {
        throw new ApiHttpError("CONFLICT", "Your Enterprise plan is managed by sales; self-serve checkout is unavailable.", false);
      }
      if (sub.provider === BILLING_PROVIDER && sub.status === "ACTIVE" && activePlan?.code === plan.code) {
        throw new ApiHttpError(
          "CONFLICT",
          `This workspace already has an active ${plan.name} subscription. Manage it from Settings → Billing.`,
          false
        );
      }
    }

    const pending = await tx.billingCheckout.findMany({
      where: { workspaceId: input.workspaceId, status: "PENDING" },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    const reusable = pending.find(
      (c) =>
        c.planCode === plan.code &&
        !!c.authorizationUrl &&
        c.createdAt.getTime() > now.getTime() - CHECKOUT_REUSE_WINDOW_MS
    );
    if (reusable?.authorizationUrl) {
      return { existing: checkoutResponse({ ...reusable, authorizationUrl: reusable.authorizationUrl }) };
    }
    const inflight = pending.find(
      (c) => !c.authorizationUrl && c.createdAt.getTime() > now.getTime() - CHECKOUT_INFLIGHT_WINDOW_MS
    );
    if (inflight) {
      throw new ApiHttpError("CONFLICT", "A checkout is already being created; retry in a moment.", true);
    }
    await tx.billingCheckout.updateMany({
      where: {
        workspaceId: input.workspaceId,
        status: "PENDING",
        OR: [
          { authorizationUrl: null, createdAt: { lt: new Date(now.getTime() - CHECKOUT_INFLIGHT_WINDOW_MS) } },
          { createdAt: { lt: new Date(now.getTime() - CHECKOUT_REUSE_WINDOW_MS) } },
        ],
      },
      data: { status: "ABANDONED", failureReason: "Superseded by a newer checkout." },
    });

    const reference = `FS-${randomUUID()}`;
    const checkout = await tx.billingCheckout.create({
      data: {
        reference,
        workspaceId: input.workspaceId,
        userId: input.userId,
        planCode: plan.code,
        amountSubunit,
        currency: PAYSTACK_CURRENCY,
        status: "PENDING",
      },
    });
    return { checkout };
  });

  if (prepared.existing) return prepared.existing;
  const checkout = prepared.checkout;
  if (!checkout) throw new ApiHttpError("INTERNAL", "Checkout could not be prepared.", false);

  try {
    const initialized = await paystackRequest(
      "/transaction/initialize",
      {
        method: "POST",
        body: JSON.stringify({
          email: input.email,
          amount: amountSubunit,
          currency: PAYSTACK_CURRENCY,
          reference: checkout.reference,
          callback_url: `${origin}/settings?billing=return&reference=${encodeURIComponent(checkout.reference)}`,
          plan: plan.paystackPlanCode,
          metadata: JSON.stringify({
            workspaceId: input.workspaceId,
            planCode: plan.code,
            checkoutReference: checkout.reference,
          }),
        }),
      },
      parseInitializeData
    );
    if (initialized.reference !== checkout.reference) {
      throw new Error("Paystack returned a different transaction reference.");
    }
    let authorizationUrl: URL;
    try {
      authorizationUrl = new URL(initialized.authorizationUrl);
    } catch {
      throw new Error("Paystack returned an invalid authorization URL.");
    }
    if (authorizationUrl.protocol !== "https:") {
      throw new Error("Paystack returned a non-HTTPS authorization URL.");
    }
    await db.billingCheckout.update({
      where: { id: checkout.id },
      data: { authorizationUrl: initialized.authorizationUrl },
    });
    await recordAudit({
      actorId: input.userId,
      workspaceId: input.workspaceId,
      action: "BILLING_CHECKOUT_CREATED",
      targetType: "Plan",
      targetId: plan.id,
      summary: `Paystack checkout ${checkout.reference} for ${plan.code}`,
      metadata: { reference: checkout.reference, planCode: plan.code, workspaceId: input.workspaceId },
    });
    return {
      provider: "paystack",
      reference: checkout.reference,
      authorizationUrl: initialized.authorizationUrl,
      planCode: plan.code,
      amountSubunit,
      amountDisplay: (amountSubunit / 100).toFixed(2),
      currency: PAYSTACK_CURRENCY,
    };
  } catch (err) {
    await db.billingCheckout
      .update({
        where: { id: checkout.id },
        data: { status: "FAILED", failureReason: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500) },
      })
      .catch(() => undefined);
    throw err;
  }
}

export interface CheckoutVerification {
  status: "SUCCEEDED" | "PENDING" | "FAILED" | "ABANDONED";
  settledNow: boolean;
  reference: string;
  planCode: string;
  paidAt: string | null;
  note: string;
}

function noteFor(status: CheckoutVerification["status"]): string {
  switch (status) {
    case "SUCCEEDED": return "Payment confirmed by Paystack; subscription active.";
    case "FAILED": return "Paystack reported that the payment failed.";
    case "ABANDONED": return "The checkout was abandoned before payment.";
    default: return "Payment is still pending at Paystack.";
  }
}

function customerMatches(
  remote: { customerCode: string | null; customerId: string | null },
  expected: { customerCode: string | null; customerId: string | null }
): boolean {
  if (expected.customerCode && remote.customerCode) return remote.customerCode === expected.customerCode;
  if (expected.customerId && remote.customerId) return remote.customerId === expected.customerId;
  // Never accept a subscription when neither side proves the same customer.
  return false;
}

function activeSubscriptionStatus(status: string): boolean {
  return ["active", "non-renewing", "non_renewing", "attention", "pending"].includes(status);
}

function sortNewestSubscription(list: PaystackSubscription[]): PaystackSubscription[] {
  return [...list].sort((a, b) => {
    const aTime = a.createdAt?.getTime() ?? a.nextPaymentDate?.getTime() ?? 0;
    const bTime = b.createdAt?.getTime() ?? b.nextPaymentDate?.getTime() ?? 0;
    return bTime - aTime;
  });
}

async function listRemoteSubscriptions(customerId: string | null): Promise<PaystackSubscription[]> {
  const query = customerId
    ? `?customer=${encodeURIComponent(customerId)}&perPage=100`
    : "?perPage=100";
  const out: PaystackSubscription[] = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await paystackRequest(
      `/subscription${query}&page=${page}`,
      { method: "GET" },
      parseSubscriptionList
    );
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

async function findPaystackSubscription(input: {
  customerId: string | null;
  customerCode: string | null;
  planCode: string;
}): Promise<PaystackSubscription | null> {
  if (!input.customerId && !input.customerCode) return null;
  try {
    const list = await listRemoteSubscriptions(input.customerId);
    const matches = list.filter(
      (s) =>
        s.planCode === input.planCode &&
        activeSubscriptionStatus(s.status) &&
        customerMatches(s, { customerCode: input.customerCode, customerId: input.customerId })
    );
    return sortNewestSubscription(matches)[0] ?? null;
  } catch {
    return null;
  }
}

async function fetchPaystackSubscription(code: string): Promise<PaystackSubscription> {
  return paystackRequest(`/subscription/${encodeURIComponent(code)}`, { method: "GET" }, parseSubscription);
}

/** Disables a remote Paystack subscription so it cannot charge again. */
export async function disablePaystackSubscription(code: string): Promise<void> {
  let remote: PaystackSubscription;
  try {
    remote = await fetchPaystackSubscription(code);
  } catch (err) {
    if (err instanceof ApiHttpError && /not found|does not exist|404/i.test(err.message)) return;
    throw err;
  }
  if (["cancelled", "canceled", "completed", "complete"].includes(remote.status.toLowerCase())) {
    return;
  }
  if (!remote.emailToken) {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "Paystack subscription has no email token for cancellation.", false);
  }
  try {
    await paystackRequest(
      "/subscription/disable",
      { method: "POST", body: JSON.stringify({ code: remote.code, token: remote.emailToken }) },
      (data) => data
    );
  } catch (err) {
    if (err instanceof ApiHttpError && /already|disabled|cancel|not found|does not exist/i.test(err.message)) {
      return;
    }
    throw err;
  }
}

async function resolvePaystackCodeForLocal(
  sub: Pick<Subscription, "planId" | "providerRef" | "providerCustomerId" | "providerCustomerRef">,
): Promise<string | null> {
  let code = sub.providerRef && !sub.providerRef.startsWith("checkout:") ? sub.providerRef : null;
  if (!code) {
    const plan = await db.plan.findUnique({ where: { id: sub.planId } });
    if (plan?.paystackPlanCode) {
      const remote = await findPaystackSubscription({
        customerId: sub.providerCustomerId,
        customerCode: sub.providerCustomerRef,
        planCode: plan.paystackPlanCode,
      });
      code = remote?.code ?? null;
    }
  }
  return code;
}

/** Disables the remote Paystack subscription without changing local entitlement. */
export async function disableRemotePaystackSubscriptionForLocal(subscriptionId: string): Promise<boolean> {
  const sub = await db.subscription.findUnique({ where: { id: subscriptionId } });
  if (!sub || sub.provider !== BILLING_PROVIDER) return false;
  const code = await resolvePaystackCodeForLocal(sub);
  if (code) await disablePaystackSubscription(code);
  return true;
}

/** Resolves the remote subscription code for a local row and disables it. */
export async function disablePaystackSubscriptionForLocal(subscriptionId: string): Promise<boolean> {
  const sub = await db.subscription.findUnique({ where: { id: subscriptionId } });
  if (!sub || sub.provider !== BILLING_PROVIDER) return false;
  const code = await resolvePaystackCodeForLocal(sub);
  if (code) await disablePaystackSubscription(code);
  await db.subscription.updateMany({
    where: { id: sub.id },
    data: { status: "CANCELED", cancelAtPeriodEnd: false },
  });
  return true;
}

async function queueSubscriptionDisable(
  sub: Pick<Subscription, "id" | "workspaceId" | "provider" | "providerRef">,
  reason: string,
  opts?: { delayMs?: number; keySuffix?: string }
): Promise<void> {
  if (sub.provider !== BILLING_PROVIDER) return;
  const idempotencyKey = `billing-disable-${sub.id}-${sub.providerRef ?? "fallback"}${opts?.keySuffix ? `-${opts.keySuffix}` : ""}`;
  try {
    await enqueue({
      kind: "billing_disable_subscription",
      idempotencyKey,
      payload: { subscriptionId: sub.id, reason },
      delayMs: opts?.delayMs,
      maxAttempts: 5,
      timeoutMs: 120_000,
    });
  } catch (err) {
    console.error(JSON.stringify({ level: "error", component: "billing", message: "Could not enqueue subscription disable", subscriptionId: sub.id, error: String(err) }));
    await recordAudit({
      actorId: null,
      workspaceId: sub.workspaceId,
      action: "BILLING_SUBSCRIPTION_DISABLE_QUEUE_FAILED",
      targetType: "SUBSCRIPTION",
      targetId: sub.id,
      summary: `Could not queue Paystack disable for ${sub.providerRef ?? "fallback ref"} (${reason})`,
    });
  }
}

async function verifyTransaction(reference: string): Promise<PaystackTransaction> {
  return paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`, { method: "GET" }, parseTransaction);
}

async function retireSubscription(
  sub: Pick<Subscription, "id" | "workspaceId" | "provider" | "providerRef">,
  reason: string
): Promise<void> {
  await db.subscription
    .updateMany({ where: { id: sub.id }, data: { status: "CANCELED", cancelAtPeriodEnd: false } })
    .catch(() => undefined);
  await queueSubscriptionDisable(sub, reason);
}

export async function verifyAndSettleCheckout(input: {
  workspaceId: string;
  reference: string;
}): Promise<CheckoutVerification> {
  const checkout = await db.billingCheckout.findFirst({
    where: { reference: input.reference, workspaceId: input.workspaceId },
  });
  if (!checkout) throw new ApiHttpError("NOT_FOUND", "Unknown checkout reference.", false);
  if (checkout.status === "SUCCEEDED") {
    return {
      status: "SUCCEEDED",
      settledNow: false,
      reference: checkout.reference,
      planCode: checkout.planCode,
      paidAt: checkout.paidAt?.toISOString() ?? null,
      note: "Payment already confirmed.",
    };
  }

  const tx = await verifyTransaction(input.reference);
  if (tx.status === "failed" || tx.status === "reversed") {
    await db.billingCheckout.updateMany({
      where: { id: checkout.id, status: { not: "SUCCEEDED" } },
      data: {
        status: "FAILED",
        failureReason: tx.status === "reversed" ? "Paystack reported a reversed payment." : "Paystack reported a failed payment.",
      },
    });
    return { status: "FAILED", settledNow: false, reference: checkout.reference, planCode: checkout.planCode, paidAt: null, note: noteFor("FAILED") };
  }
  if (tx.status === "abandoned") {
    await db.billingCheckout.updateMany({ where: { id: checkout.id, status: { not: "SUCCEEDED" } }, data: { status: "ABANDONED" } });
    return { status: "ABANDONED", settledNow: false, reference: checkout.reference, planCode: checkout.planCode, paidAt: null, note: noteFor("ABANDONED") };
  }
  if (tx.status !== "success") {
    return { status: "PENDING", settledNow: false, reference: checkout.reference, planCode: checkout.planCode, paidAt: null, note: noteFor("PENDING") };
  }

  if (
    tx.reference !== checkout.reference ||
    tx.amount !== checkout.amountSubunit ||
    tx.currency.toUpperCase() !== checkout.currency.toUpperCase()
  ) {
    throw new ApiHttpError("VALIDATION_FAILED", "Paystack verification did not match this checkout.", false);
  }
  const metadata = tx.metadata;
  if (!metadata || metadata.workspaceId !== checkout.workspaceId || metadata.planCode !== checkout.planCode || metadata.checkoutReference !== checkout.reference) {
    throw new ApiHttpError("VALIDATION_FAILED", "Paystack metadata did not match this checkout.", false);
  }

  const plan = await db.plan.findFirst({ where: { code: checkout.planCode, active: true } });
  if (!plan) throw new ApiHttpError("NOT_FOUND", `Unknown plan: ${checkout.planCode}`, false);
  if (tx.planCode && plan.paystackPlanCode && tx.planCode !== plan.paystackPlanCode) {
    throw new ApiHttpError("VALIDATION_FAILED", "Paystack transaction plan did not match this checkout.", false);
  }
  const paidAt = tx.paidAt ?? new Date();
  const paystackSub = plan.paystackPlanCode
    ? await findPaystackSubscription({ customerId: tx.customerId, customerCode: tx.customerCode, planCode: plan.paystackPlanCode })
    : null;
  const providerRef = paystackSub?.code ?? `checkout:${checkout.reference}`;
  const mappedRemote = paystackSub ? mapPaystackSubscriptionStatus(paystackSub.status) : null;
  const fallbackEnd = new Date(paidAt.getTime() + FALLBACK_PERIOD_DAYS * 24 * 3600 * 1000);
  const remoteEnd =
    paystackSub?.nextPaymentDate && paystackSub.nextPaymentDate.getTime() > paidAt.getTime()
      ? paystackSub.nextPaymentDate
      : null;
  const periodEnd = remoteEnd ?? fallbackEnd;

  const result = await withWorkspaceLock(checkout.workspaceId, async (txDb) => {
    const current = await txDb.billingCheckout.findUnique({ where: { id: checkout.id } });
    if (!current) throw new ApiHttpError("NOT_FOUND", "Unknown checkout reference.", false);
    if (current.status === "SUCCEEDED") {
      return {
        status: "SUCCEEDED" as const,
        settledNow: false,
        reference: current.reference,
        planCode: current.planCode,
        paidAt: current.paidAt?.toISOString() ?? null,
        retired: [] as Array<Pick<Subscription, "id" | "workspaceId" | "provider" | "providerRef">>,
      };
    }
    await txDb.billingCheckout.update({
      where: { id: current.id },
      data: { status: "SUCCEEDED", providerRef: tx.id, paidAt, failureReason: null },
    });

    const byRef = await txDb.subscription.findUnique({
      where: { provider_providerRef: { provider: BILLING_PROVIDER, providerRef } },
    });
    if (byRef && byRef.workspaceId !== checkout.workspaceId) {
      throw new ApiHttpError("CONFLICT", "This Paystack subscription is already linked to another workspace.", false);
    }
    const fallback = byRef
      ? null
      : await txDb.subscription.findFirst({
          where: {
            workspaceId: checkout.workspaceId,
            provider: BILLING_PROVIDER,
            providerRef: { startsWith: "checkout:" },
          },
          orderBy: { createdAt: "desc" },
        });
    const target = byRef ?? fallback;
    const subData = {
      workspaceId: checkout.workspaceId,
      planId: plan.id,
      status: mappedRemote?.status ?? "ACTIVE",
      provider: BILLING_PROVIDER,
      providerRef,
      providerCustomerRef: tx.customerCode,
      providerCustomerId: tx.customerId,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: mappedRemote?.cancelAtPeriodEnd ?? false,
    };
    const settled = target
      ? await txDb.subscription.update({ where: { id: target.id }, data: subData })
      : await txDb.subscription.create({ data: subData });

    // A paid plan supersedes the free trial and legacy providers.
    await txDb.subscription.updateMany({
      where: {
        workspaceId: checkout.workspaceId,
        id: { not: settled.id },
        OR: [
          { provider: { in: ["usdc", "stripe"] }, status: { in: ["ACTIVE", "TRIALING"] } },
          { provider: "none", status: "TRIALING" },
        ],
      },
      data: { status: "CANCELED", cancelAtPeriodEnd: false },
    });

    const oldSubs = await txDb.subscription.findMany({
      where: {
        workspaceId: checkout.workspaceId,
        provider: BILLING_PROVIDER,
        id: { not: settled.id },
        status: { in: ["ACTIVE", "TRIALING", "PAST_DUE"] },
      },
    });
    if (oldSubs.length > 0) {
      await txDb.subscription.updateMany({
        where: { id: { in: oldSubs.map((s) => s.id) } },
        data: { status: "CANCELED", cancelAtPeriodEnd: false },
      });
    }

    await txDb.billingPayment.upsert({
      where: { providerRef: tx.id },
      create: {
        workspaceId: checkout.workspaceId,
        checkoutId: current.id,
        provider: BILLING_PROVIDER,
        providerRef: tx.id,
        reference: tx.reference,
        planCode: plan.code,
        amountSubunit: tx.amount,
        currency: tx.currency,
        status: "SUCCEEDED",
        channel: tx.channel,
        receiptNumber: tx.receiptNumber,
        paidAt,
      },
      update: {
        checkoutId: current.id,
        planCode: plan.code,
        amountSubunit: tx.amount,
        currency: tx.currency,
        status: "SUCCEEDED",
        channel: tx.channel,
        receiptNumber: tx.receiptNumber,
        paidAt,
        refundedAt: null,
      },
    });

    return {
      status: "SUCCEEDED" as const,
      settledNow: true,
      reference: current.reference,
      planCode: current.planCode,
      paidAt: paidAt.toISOString(),
      retired: oldSubs.map((s) => ({
        id: s.id,
        workspaceId: s.workspaceId,
        provider: s.provider,
        providerRef: s.providerRef,
      })),
    };
  });

  if (result.settledNow) {
    for (const old of result.retired) {
      await queueSubscriptionDisable(old, "plan-switch");
    }
    await recordAudit({
      actorId: checkout.userId,
      workspaceId: checkout.workspaceId,
      action: "BILLING_CHECKOUT_CONFIRMED",
      targetType: "WORKSPACE",
      targetId: checkout.workspaceId,
      summary: `Paystack payment confirmed for ${checkout.planCode} (${tx.id})`,
      metadata: {
        reference: checkout.reference,
        transactionId: tx.id,
        planCode: checkout.planCode,
        supersededSubscriptions: result.retired.map((s) => s.id),
      },
    });
    await sendPaymentSucceededEmail({
      workspaceId: checkout.workspaceId,
      planName: plan.name,
      amountSubunit: tx.amount,
      currency: tx.currency,
      reference: checkout.reference,
      periodEnd: periodEnd.toISOString().slice(0, 10),
    });
  }

  return {
    status: "SUCCEEDED",
    settledNow: result.settledNow,
    reference: result.reference,
    planCode: result.planCode,
    paidAt: result.paidAt,
    note:
      mappedRemote?.status === "PAST_DUE"
        ? "Payment confirmed; Paystack reports the subscription needs attention."
        : noteFor("SUCCEEDED"),
  };
}

// ─── Webhook signature verification ───────────────────────────────────

export interface WebhookHeaders {
  paystackSignature?: string | null;
  legacySignature?: string | null;
}

function verifySignedHeader(rawBody: string, header: string, secret: string, nowSeconds: number): boolean {
  let timestamp: number | null = null;
  const entries: Array<{ kid: string; hex: string }> = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (key === "t") {
      if (timestamp !== null || !/^[0-9]+$/.test(value)) return false;
      timestamp = Number(value);
    } else if (key === "v1") {
      const j = value.indexOf(":");
      if (j !== -1) entries.push({ kid: value.slice(0, j), hex: value.slice(j + 1) });
    }
  }
  if (timestamp === null || entries.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = createHmac("sha512", secret).update(`${timestamp}.`).update(rawBody).digest();
  for (const entry of entries) {
    if (!/^[0-9a-f]{128}$/.test(entry.hex)) continue;
    const given = Buffer.from(entry.hex, "hex");
    if (given.length === expected.length && timingSafeEqual(expected, given)) return true;
  }
  return false;
}

function verifyLegacyHeader(rawBody: string, signature: string, secret: string): boolean {
  if (!/^[0-9a-f]{128}$/.test(signature)) return false;
  const expected = createHmac("sha512", secret).update(rawBody).digest();
  const given = Buffer.from(signature, "hex");
  return given.length === expected.length && timingSafeEqual(expected, given);
}

/** Verifies the new Paystack-Signature header, or legacy x-paystack-signature. */
export function verifyPaystackWebhook(
  rawBody: string,
  headers: WebhookHeaders,
  nowSeconds = Math.floor(Date.now() / 1000)
): "signed" | "legacy" {
  const signed = headers.paystackSignature?.trim();
  const legacy = headers.legacySignature?.trim();
  if (signed) {
    const secret = webhookSecret();
    if (secret) {
      if (!verifySignedHeader(rawBody, signed, secret, nowSeconds)) {
        throw new ApiHttpError("UNAUTHENTICATED", "Webhook signature verification failed.", false);
      }
      return "signed";
    }
    // Deployments still using the legacy secret key only can verify the
    // legacy header that Paystack sends alongside Paystack-Signature.
    if (!legacy) {
      throw new ApiHttpError("CONFIGURATION_REQUIRED", "PAYSTACK_WEBHOOK_SECRET is required to verify Paystack-Signature.", false, {
        requiredEnv: ["PAYSTACK_WEBHOOK_SECRET"],
      });
    }
  }
  if (legacy) {
    const secret = secretKey();
    if (!secret) {
      throw new ApiHttpError("CONFIGURATION_REQUIRED", "PAYSTACK_SECRET_KEY is required to verify the legacy webhook signature.", false, {
        requiredEnv: ["PAYSTACK_SECRET_KEY"],
      });
    }
    if (!verifyLegacyHeader(rawBody, legacy, secret)) {
      throw new ApiHttpError("UNAUTHENTICATED", "Webhook signature verification failed.", false);
    }
    return "legacy";
  }
  throw new ApiHttpError("BAD_REQUEST", "Missing Paystack webhook signature.", false);
}

interface PaystackWebhookPayload {
  event: string;
  data: Record<string, unknown>;
}

function parseWebhookPayload(rawBody: string): PaystackWebhookPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new ApiHttpError("BAD_REQUEST", "Malformed webhook payload.", false);
  }
  if (!isRecord(parsed) || typeof parsed.event !== "string" || !isRecord(parsed.data)) {
    throw new ApiHttpError("BAD_REQUEST", "Malformed webhook payload.", false);
  }
  return { event: parsed.event, data: parsed.data };
}

function mapPaystackSubscriptionStatus(status: string): { status: string; cancelAtPeriodEnd: boolean } {
  switch (status.toLowerCase()) {
    case "active": return { status: "ACTIVE", cancelAtPeriodEnd: false };
    case "non-renewing":
    case "non_renewing": return { status: "ACTIVE", cancelAtPeriodEnd: true };
    case "attention":
    case "pending": return { status: "PAST_DUE", cancelAtPeriodEnd: false };
    case "cancelled":
    case "canceled":
    case "complete":
    case "completed": return { status: "CANCELED", cancelAtPeriodEnd: false };
    default: return { status: "PAST_DUE", cancelAtPeriodEnd: false };
  }
}

function eventWorkspaceId(data: Record<string, unknown>): string | null {
  const metadata = parseMetadata(data.metadata);
  if (metadata) {
    const ws = stringField(metadata, "workspaceId");
    if (ws) return ws;
  }
  const transaction = isRecord(data.transaction) ? data.transaction : null;
  if (transaction) {
    const txMeta = parseMetadata(transaction.metadata);
    if (txMeta) {
      const ws = stringField(txMeta, "workspaceId");
      if (ws) return ws;
    }
  }
  return null;
}

function eventPlanCode(data: Record<string, unknown>): string | null {
  const plan = isRecord(data.plan) ? data.plan : null;
  const planObject = isRecord(data.plan_object) ? data.plan_object : null;
  const transaction = isRecord(data.transaction) ? data.transaction : null;
  return (
    (plan ? stringField(plan, "plan_code") : null) ??
    (planObject ? stringField(planObject, "plan_code") : null) ??
    stringField(data, "plan_code") ??
    (typeof data.plan === "string" ? data.plan : null) ??
    (transaction ? stringField(transaction, "plan") : null)
  );
}

async function findSubscriptionForEvent(
  data: Record<string, unknown>,
  opts: {
    customerCode?: string | null;
    customerId?: string | null;
    planCode?: string | null;
    workspaceId?: string | null;
  } = {}
) {
  const subObject = isRecord(data.subscription) ? data.subscription : null;
  const code = (subObject ? stringField(subObject, "subscription_code") : null) ?? stringField(data, "subscription_code");
  const workspaceId = opts.workspaceId ?? eventWorkspaceId(data);
  if (code) {
    const byCode = await db.subscription.findUnique({ where: { provider_providerRef: { provider: BILLING_PROVIDER, providerRef: code } } });
    if (byCode) {
      if (workspaceId && byCode.workspaceId !== workspaceId) return null;
      return byCode;
    }
  }

  const customer = isRecord(data.customer) ? data.customer : null;
  const customerCode =
    opts.customerCode ??
    (customer ? stringField(customer, "customer_code") : null) ??
    stringField(data, "customer_code");
  const customerId =
    opts.customerId ??
    (customer && numberField(customer, "id") !== null ? String(numberField(customer, "id")) : null);
  const planCode = opts.planCode ?? eventPlanCode(data);

  const plan = planCode ? await db.plan.findFirst({ where: { paystackPlanCode: planCode, active: true }, select: { id: true } }) : null;

  if (workspaceId) {
    const rows = await db.subscription.findMany({
      where: {
        workspaceId,
        provider: BILLING_PROVIDER,
        ...(plan ? { planId: plan.id } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 5,
    });
    const matched = rows.find((row) => {
      if (!customerCode && !customerId) return true;
      return (
        (!!customerCode && row.providerCustomerRef === customerCode) ||
        (!!customerId && row.providerCustomerId === customerId)
      );
    });
    if (matched) return matched;
  }

  if (!customerCode && !customerId) return null;
  const candidates = await db.subscription.findMany({
    where: {
      provider: BILLING_PROVIDER,
      ...(plan ? { planId: plan.id } : {}),
      OR: [
        ...(customerCode ? [{ providerCustomerRef: customerCode }] : []),
        ...(customerId ? [{ providerCustomerId: customerId }] : []),
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  const workspaces = new Set(candidates.map((c) => c.workspaceId));
  // Never guess between workspaces that share the same Paystack customer.
  if (workspaces.size !== 1) return null;
  return candidates[0] ?? null;
}

async function findPaymentForEvent(data: Record<string, unknown>) {
  const tx = isRecord(data.transaction) ? data.transaction : null;
  const candidates: string[] = [];
  if (tx) {
    const ref = stringField(tx, "reference");
    const id = numberField(tx, "id");
    if (ref) candidates.push(ref);
    if (id !== null) candidates.push(String(id));
  }
  const directRef = stringField(data, "reference");
  const transactionRef = stringField(data, "transaction_reference");
  const transactionId = numberField(data, "transaction_id");
  if (directRef) candidates.push(directRef);
  if (transactionRef) candidates.push(transactionRef);
  if (transactionId !== null) candidates.push(String(transactionId));
  if (typeof data.transaction === "string") candidates.push(data.transaction);
  for (const candidate of [...new Set(candidates)]) {
    const byRef = await db.billingPayment.findUnique({ where: { providerRef: candidate } });
    if (byRef) return byRef;
    const byReference = await db.billingPayment.findFirst({ where: { reference: candidate }, orderBy: { createdAt: "desc" } });
    if (byReference) return byReference;
  }
  return null;
}

async function syncSubscriptionFromRemote(sub: {
  id: string;
  workspaceId: string;
  planId: string;
  providerRef: string | null;
  providerCustomerId: string | null;
  providerCustomerRef: string | null;
  currentPeriodEnd: Date | null;
}): Promise<boolean> {
  const localPlan = await db.plan.findUnique({ where: { id: sub.planId }, select: { paystackPlanCode: true } });
  const localState = await db.subscription.findUnique({
    where: { id: sub.id },
    select: { status: true, cancelAtPeriodEnd: true, currentPeriodEnd: true },
  });
  const keepActiveUntilPeriodEnd =
    !!localState?.cancelAtPeriodEnd &&
    !!localState.currentPeriodEnd &&
    localState.currentPeriodEnd.getTime() > Date.now() &&
    ["ACTIVE", "TRIALING"].includes(localState.status);
  let code = sub.providerRef && !sub.providerRef.startsWith("checkout:") ? sub.providerRef : null;
  if (!code) {
    if (!sub.providerCustomerId && !sub.providerCustomerRef) return false;
    const list = await listRemoteSubscriptions(sub.providerCustomerId);
    const matches = list.filter(
      (s) =>
        activeSubscriptionStatus(s.status) &&
        customerMatches(s, { customerCode: sub.providerCustomerRef, customerId: sub.providerCustomerId }) &&
        (!localPlan?.paystackPlanCode || s.planCode === localPlan.paystackPlanCode)
    );
    const match = sortNewestSubscription(matches)[0] ?? null;
    if (!match) return false;
    code = match.code;
    const mapped = mapPaystackSubscriptionStatus(match.status);
    const plan = match.planCode ? await db.plan.findFirst({ where: { paystackPlanCode: match.planCode, active: true } }) : null;
    await db.subscription.update({
      where: { id: sub.id },
      data: {
        providerRef: match.code,
        providerCustomerRef: match.customerCode ?? sub.providerCustomerRef,
        providerCustomerId: match.customerId ?? sub.providerCustomerId,
        ...(plan ? { planId: plan.id } : {}),
        status: keepActiveUntilPeriodEnd && mapped.status === "CANCELED" ? localState!.status : mapped.status,
        cancelAtPeriodEnd: keepActiveUntilPeriodEnd && mapped.status === "CANCELED" ? true : mapped.cancelAtPeriodEnd,
        currentPeriodEnd: match.nextPaymentDate ?? sub.currentPeriodEnd,
      },
    });
    return true;
  }

  const remote = await fetchPaystackSubscription(code);
  const mapped = mapPaystackSubscriptionStatus(remote.status);
  const plan = remote.planCode ? await db.plan.findFirst({ where: { paystackPlanCode: remote.planCode, active: true } }) : null;
  await db.subscription.update({
    where: { id: sub.id },
    data: {
      providerCustomerRef: remote.customerCode ?? sub.providerCustomerRef,
      providerCustomerId: remote.customerId ?? sub.providerCustomerId,
      ...(plan ? { planId: plan.id } : {}),
      status: keepActiveUntilPeriodEnd && mapped.status === "CANCELED" ? localState!.status : mapped.status,
      cancelAtPeriodEnd: keepActiveUntilPeriodEnd && mapped.status === "CANCELED" ? true : mapped.cancelAtPeriodEnd,
      currentPeriodEnd: remote.nextPaymentDate ?? sub.currentPeriodEnd,
    },
  });
  return true;
}

/** Fetches and applies the authoritative Paystack subscription state. */
export async function syncPaystackSubscription(subscriptionId: string): Promise<{ synced: boolean }> {
  const sub = await db.subscription.findUnique({ where: { id: subscriptionId } });
  if (!sub || sub.provider !== BILLING_PROVIDER) return { synced: false };
  try {
    return { synced: await syncSubscriptionFromRemote(sub) };
  } catch (err) {
    if (err instanceof ApiHttpError && err.retryable) throw err;
    return { synced: false };
  }
}

async function recordRenewalPayment(subscription: Subscription, tx: PaystackTransaction, planCode: string): Promise<boolean> {
  const paidAt = tx.paidAt ?? new Date();
  const existing = await db.billingPayment.findUnique({ where: { providerRef: tx.id } });
  if (!existing) {
    await db.billingPayment.create({
      data: {
        workspaceId: subscription.workspaceId,
        provider: BILLING_PROVIDER,
        providerRef: tx.id,
        reference: tx.reference,
        planCode,
        amountSubunit: tx.amount,
        currency: tx.currency,
        status: "SUCCEEDED",
        channel: tx.channel,
        receiptNumber: tx.receiptNumber,
        paidAt,
      },
    });
    return true;
  }
  if (existing.status === "FAILED") {
    await db.billingPayment.update({
      where: { id: existing.id },
      data: {
        planCode,
        amountSubunit: tx.amount,
        currency: tx.currency,
        status: "SUCCEEDED",
        paidAt,
      },
    });
    return true;
  }
  // Never overwrite a refunded/disputed payment with a replayed charge event.
  return false;
}

async function handleChargeSuccess(data: Record<string, unknown>): Promise<"processed" | "skipped"> {
  const reference = stringField(data, "reference");
  if (!reference) return "skipped";
  const checkout = await db.billingCheckout.findUnique({ where: { reference } });
  if (checkout) {
    const settled = await verifyAndSettleCheckout({ workspaceId: checkout.workspaceId, reference });
    if (settled.status === "PENDING") {
      throw new ApiHttpError("PROVIDER_UNAVAILABLE", "Paystack verification is still pending; retry shortly.", true);
    }
    return "processed";
  }

  const tx = await verifyTransaction(reference);
  if (tx.status !== "success") {
    if (["pending", "ongoing", "processing", "queued"].includes(tx.status)) {
      throw new ApiHttpError("PROVIDER_UNAVAILABLE", "Paystack verification is still pending; retry shortly.", true);
    }
    return "skipped";
  }
  if (tx.currency.toUpperCase() !== PAYSTACK_CURRENCY || tx.amount <= 0) return "skipped";

  const metadata = tx.metadata;
  const workspaceId = eventWorkspaceId(data) ?? (metadata ? stringField(metadata, "workspaceId") : null);
  const planCode = tx.planCode ?? (metadata ? stringField(metadata, "planCode") : null);
  const subscription = await findSubscriptionForEvent(data, {
    customerCode: tx.customerCode,
    customerId: tx.customerId,
    planCode,
    workspaceId,
  });
  if (!subscription) return "skipped";
  if (
    (subscription.providerCustomerRef && tx.customerCode && subscription.providerCustomerRef !== tx.customerCode) ||
    (!subscription.providerCustomerRef && subscription.providerCustomerId && tx.customerId && subscription.providerCustomerId !== tx.customerId)
  ) {
    return "skipped";
  }
  const plan = await db.plan.findUnique({ where: { id: subscription.planId } });
  if (!plan) return "skipped";

  const paidAt = tx.paidAt ?? new Date();
  const fallbackEnd = new Date(paidAt.getTime() + FALLBACK_PERIOD_DAYS * 24 * 3600 * 1000);

  // A late charge for a canceled/superseded subscription must never revive it
  // or override a newer plan. Keep the payment ledger honest, but do not grant
  // entitlements or send a "renewed" email.
  const newer = subscription.status !== "CANCELED"
    ? await db.subscription.findFirst({
        where: {
          workspaceId: subscription.workspaceId,
          provider: BILLING_PROVIDER,
          id: { not: subscription.id },
          status: "ACTIVE",
          createdAt: { gt: subscription.createdAt },
        },
        select: { id: true },
      })
    : null;
  if (subscription.status === "CANCELED" || newer) {
    if (subscription.status !== "CANCELED") {
      await retireSubscription(subscription, "superseded-charge");
    } else {
      await queueSubscriptionDisable(subscription, "late-charge");
    }
    const recorded = await recordRenewalPayment(subscription, tx, plan.code);
    if (recorded) {
      await recordAudit({
        actorId: null,
        workspaceId: subscription.workspaceId,
        action: "BILLING_RENEWAL_IGNORED",
        targetType: "SUBSCRIPTION",
        targetId: subscription.id,
        summary: `Paystack charge ${tx.reference} received for an inactive/superseded subscription`,
        metadata: { transactionId: tx.id, reference: tx.reference, status: subscription.status, supersededBy: newer?.id ?? null },
      });
    }
    return "processed";
  }

  const nextPeriodEnd =
    subscription.currentPeriodEnd && subscription.currentPeriodEnd.getTime() > fallbackEnd.getTime()
      ? subscription.currentPeriodEnd
      : fallbackEnd;
  await db.subscription.update({
    where: { id: subscription.id },
    data: {
      status: "ACTIVE",
      providerCustomerRef: tx.customerCode ?? subscription.providerCustomerRef,
      providerCustomerId: tx.customerId ?? subscription.providerCustomerId,
      currentPeriodEnd: nextPeriodEnd,
    },
  });
  const newlyRecorded = await recordRenewalPayment(subscription, tx, plan.code);

  // Best-effort authoritative sync; the fallback period above already keeps
  // the subscription valid if Paystack is briefly unavailable.
  let periodEnd = nextPeriodEnd;
  try {
    const synced = await syncPaystackSubscription(subscription.id);
    if (synced.synced) {
      const refreshed = await db.subscription.findUnique({ where: { id: subscription.id }, select: { currentPeriodEnd: true } });
      if (refreshed?.currentPeriodEnd) periodEnd = refreshed.currentPeriodEnd;
    }
  } catch (err) {
    console.error(JSON.stringify({ level: "warn", component: "billing", message: "Renewal sync deferred", subscriptionId: subscription.id, error: String(err) }));
  }

  if (newlyRecorded) {
    await sendPaymentSucceededEmail({
      workspaceId: subscription.workspaceId,
      planName: plan.name,
      amountSubunit: tx.amount,
      currency: tx.currency,
      reference: tx.reference,
      periodEnd: periodEnd.toISOString().slice(0, 10),
    });
    await recordAudit({
      actorId: null,
      workspaceId: subscription.workspaceId,
      action: "BILLING_RENEWAL_CONFIRMED",
      targetType: "SUBSCRIPTION",
      targetId: subscription.id,
      summary: `Paystack renewal ${tx.reference} confirmed for ${plan.code}`,
      metadata: { transactionId: tx.id, reference: tx.reference },
    });
  }
  return "processed";
}

async function handleSubscriptionCreate(data: Record<string, unknown>): Promise<"processed" | "skipped"> {
  const remote = parseSubscription(data);
  if (!remote.customerCode) return "skipped";
  const mapped = mapPaystackSubscriptionStatus(remote.status);
  const plan = remote.planCode ? await db.plan.findFirst({ where: { paystackPlanCode: remote.planCode, active: true } }) : null;

  const existingByCode = await db.subscription.findUnique({
    where: { provider_providerRef: { provider: BILLING_PROVIDER, providerRef: remote.code } },
  });
  if (existingByCode) {
    await db.subscription.update({
      where: { id: existingByCode.id },
      data: {
        ...(plan ? { planId: plan.id } : {}),
        status: mapped.status,
        cancelAtPeriodEnd: mapped.cancelAtPeriodEnd,
        currentPeriodEnd: remote.nextPaymentDate ?? existingByCode.currentPeriodEnd,
        providerCustomerRef: remote.customerCode ?? existingByCode.providerCustomerRef,
        providerCustomerId: remote.customerId ?? existingByCode.providerCustomerId,
      },
    });
    return "processed";
  }

  // Only link a subscription to a local fallback row that has no real remote
  // code yet. Never overwrite an active older subscription (plan switch
  // double-billing bug) or reassign across workspaces.
  const fallbacks = await db.subscription.findMany({
    where: {
      provider: BILLING_PROVIDER,
      providerCustomerRef: remote.customerCode,
      OR: [{ providerRef: null }, { providerRef: { startsWith: "checkout:" } }],
    },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  const workspaces = new Set(fallbacks.map((f) => f.workspaceId));
  if (fallbacks.length === 0 || workspaces.size !== 1) return "skipped";
  const fallback = fallbacks[0];
  await db.subscription.update({
    where: { id: fallback.id },
    data: {
      providerRef: remote.code,
      providerCustomerRef: remote.customerCode,
      providerCustomerId: remote.customerId ?? fallback.providerCustomerId,
      ...(plan ? { planId: plan.id } : {}),
      status: mapped.status,
      cancelAtPeriodEnd: mapped.cancelAtPeriodEnd,
      currentPeriodEnd: remote.nextPaymentDate ?? fallback.currentPeriodEnd,
    },
  });
  return "processed";
}

async function cancelLatestSubscriptionForPayment(
  payment: { id: string; workspaceId: string; planCode: string; paidAt: Date | null; createdAt: Date },
  reason: string
): Promise<Subscription | null> {
  const referenceTime = payment.paidAt ?? payment.createdAt;
  const later = await db.billingPayment.count({
    where: {
      workspaceId: payment.workspaceId,
      id: { not: payment.id },
      status: { in: ["SUCCEEDED", "DISPUTED"] },
      OR: [
        { paidAt: { gt: referenceTime } },
        { paidAt: null, createdAt: { gt: referenceTime } },
      ],
    },
  });
  if (later > 0) return null;
  const sub = await db.subscription.findFirst({
    where: { workspaceId: payment.workspaceId },
    orderBy: { createdAt: "desc" },
  });
  if (!sub) return null;
  if (sub.status === "CANCELED") {
    await queueSubscriptionDisable(sub, reason);
    return null;
  }
  if (!["ACTIVE", "TRIALING", "PAST_DUE"].includes(sub.status)) return null;
  const plan = await db.plan.findUnique({ where: { id: sub.planId } });
  if (plan && plan.code !== payment.planCode) return null;
  await retireSubscription(sub, reason);
  await sendSubscriptionCanceledEmail({ workspaceId: sub.workspaceId, planName: plan?.name ?? payment.planCode });
  return sub;
}

async function handleRefund(data: Record<string, unknown>): Promise<"processed" | "skipped"> {
  const payment = await findPaymentForEvent(data);
  if (!payment) return "skipped";
  if (payment.status === "REFUNDED") return "processed";

  const transaction = isRecord(data.transaction) ? data.transaction : null;
  const currency =
    stringField(data, "currency") ??
    (transaction ? stringField(transaction, "currency") : null);
  if (currency && currency.toUpperCase() !== payment.currency.toUpperCase()) return "skipped";

  const refundedAt = parseDate(data.refunded_at) ?? parseDate(data.refundedAt) ?? new Date();
  const amount =
    numberField(data, "deducted_amount") ??
    numberField(data, "amount") ??
    (transaction ? numberField(transaction, "amount") : null);
  const explicitFull =
    typeof data.fully_deducted === "boolean"
      ? data.fully_deducted
      : typeof data.fullyDeducted === "boolean"
        ? data.fullyDeducted
        : null;
  const previouslyRefunded = payment.refundedAmountSubunit ?? 0;
  const delta = amount ?? Math.max(0, payment.amountSubunit - previouslyRefunded);
  const cumulativeRefunded = Math.min(payment.amountSubunit, previouslyRefunded + Math.max(0, delta));
  const fullRefund = explicitFull === true || cumulativeRefunded >= payment.amountSubunit;
  const finalRefunded = fullRefund ? payment.amountSubunit : cumulativeRefunded;
  const status = fullRefund ? "REFUNDED" : "PARTIALLY_REFUNDED";

  await db.billingPayment.update({
    where: { id: payment.id },
    data: {
      status,
      refundedAmountSubunit: finalRefunded,
      refundedAt: fullRefund ? refundedAt : payment.refundedAt ?? refundedAt,
    },
  });
  if (fullRefund) {
    await cancelLatestSubscriptionForPayment(payment, "refund");
  }
  await sendRefundProcessedEmail({
    workspaceId: payment.workspaceId,
    planName: payment.planCode,
    amountSubunit: Math.max(0, delta),
    currency: payment.currency,
    reference: payment.reference,
  });
  await recordAudit({
    actorId: null,
    workspaceId: payment.workspaceId,
    action: "BILLING_REFUND_PROCESSED",
    targetType: "BILLING_PAYMENT",
    targetId: payment.id,
    summary: `${fullRefund ? "Refund" : "Partial refund"} processed for ${payment.planCode} (${payment.reference})`,
    metadata: { amount: Math.max(0, delta), cumulativeRefunded: finalRefunded, fullRefund, status },
  });
  return "processed";
}

async function handleRefundFailed(data: Record<string, unknown>): Promise<"processed" | "skipped"> {
  const payment = await findPaymentForEvent(data);
  if (!payment) return "skipped";
  await recordAudit({
    actorId: null,
    workspaceId: payment.workspaceId,
    action: "BILLING_REFUND_FAILED",
    targetType: "BILLING_PAYMENT",
    targetId: payment.id,
    summary: `Paystack refund failed for ${payment.planCode} (${payment.reference})`,
    metadata: { refundId: data.id ?? null },
  });
  await sendRefundFailedEmail({
    workspaceId: payment.workspaceId,
    planName: payment.planCode,
    reference: payment.reference,
  });
  return "processed";
}

async function dispatchWebhookEvent(event: string, data: Record<string, unknown>): Promise<"processed" | "skipped"> {
  switch (event) {
    case "charge.success":
      return handleChargeSuccess(data);
    case "subscription.create":
      return handleSubscriptionCreate(data);
    case "subscription.not_renew": {
      const sub = await findSubscriptionForEvent(data);
      if (!sub) return "skipped";
      await db.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: true } });
      return "processed";
    }
    case "subscription.disable": {
      const sub = await findSubscriptionForEvent(data);
      if (!sub) return "skipped";
      // Cancellation-at-period-end disables the remote subscription shortly before
      // the end date so it cannot renew; paid access remains until currentPeriodEnd
      // and is finalized by the billing sweep.
      if (
        sub.cancelAtPeriodEnd &&
        sub.status !== "CANCELED" &&
        sub.currentPeriodEnd &&
        sub.currentPeriodEnd.getTime() > Date.now()
      ) {
        return "processed";
      }
      const wasCanceled = sub.status === "CANCELED";
      await db.subscription.update({ where: { id: sub.id }, data: { status: "CANCELED", cancelAtPeriodEnd: false } });
      if (!wasCanceled) {
        const plan = await db.plan.findUnique({ where: { id: sub.planId } });
        await sendSubscriptionCanceledEmail({ workspaceId: sub.workspaceId, planName: plan?.name ?? "paid" });
      }
      return "processed";
    }
    case "invoice.payment_failed": {
      const sub = await findSubscriptionForEvent(data);
      if (!sub) return "skipped";
      const wasPastDue = sub.status === "PAST_DUE";
      await db.subscription.update({ where: { id: sub.id }, data: { status: "PAST_DUE" } });
      if (!wasPastDue) {
        const plan = await db.plan.findUnique({ where: { id: sub.planId } });
        await sendPaymentFailedEmail({ workspaceId: sub.workspaceId, planName: plan?.name ?? "paid" });
      }
      return "processed";
    }
    case "invoice.update": {
      const sub = await findSubscriptionForEvent(data);
      if (!sub) return "skipped";
      // Retryable provider failures must propagate so Paystack retries.
      const synced = await syncPaystackSubscription(sub.id);
      return synced.synced ? "processed" : "skipped";
    }
    case "invoice.create": {
      const sub = await findSubscriptionForEvent(data);
      await recordAudit({
        actorId: null,
        workspaceId: sub?.workspaceId ?? null,
        action: "BILLING_INVOICE_CREATED",
        targetType: "SUBSCRIPTION",
        targetId: stringField(data, "invoice_code") ?? sub?.id ?? "unknown",
        summary: "Paystack invoice created for upcoming renewal",
      });
      return "processed";
    }
    case "refund.processed":
      return handleRefund(data);
    case "refund.failed":
      return handleRefundFailed(data);
    case "charge.dispute.remind": {
      const payment = await findPaymentForEvent(data);
      if (!payment) return "skipped";
      await recordAudit({
        actorId: null,
        workspaceId: payment.workspaceId,
        action: "BILLING_DISPUTE_REMINDER",
        targetType: "BILLING_PAYMENT",
        targetId: payment.id,
        summary: `Paystack dispute reminder for ${payment.reference}`,
        metadata: { dueAt: data.due_at ?? data.dueAt ?? null },
      });
      return "processed";
    }
    case "charge.dispute.create":
    case "charge.dispute.resolve": {
      const payment = await findPaymentForEvent(data);
      if (!payment) return "skipped";
      const resolved = event === "charge.dispute.resolve";
      const transaction = isRecord(data.transaction) ? data.transaction : null;
      const txStatus = transaction ? (stringField(transaction, "status") ?? "").toLowerCase() : "";
      const resolution = `${stringField(data, "resolution") ?? ""} ${stringField(data, "status") ?? ""}`.toLowerCase();
      const lost = resolved && (/accept|refund|lost|chargeback|reversed/.test(resolution) || txStatus === "reversed");
      await db.billingPayment.update({
        where: { id: payment.id },
        data: lost
          ? { status: "REFUNDED", refundedAt: parseDate(data.updated_at) ?? new Date() }
          : { status: resolved ? "SUCCEEDED" : "DISPUTED" },
      });
      if (lost) {
        await cancelLatestSubscriptionForPayment(payment, "dispute-lost");
      }
      await recordAudit({
        actorId: null,
        workspaceId: payment.workspaceId,
        action: resolved ? "BILLING_DISPUTE_RESOLVED" : "BILLING_DISPUTE_OPENED",
        targetType: "BILLING_PAYMENT",
        targetId: payment.id,
        summary: `Paystack dispute ${resolved ? (lost ? "lost" : "resolved") : "opened"} for ${payment.reference}`,
        metadata: { resolution: resolution.trim() || null, lost },
      });
      return "processed";
    }
    default:
      return "skipped";
  }
}

export interface WebhookOutcome {
  eventId: string;
  outcome: "processed" | "duplicate" | "skipped";
}

const WEBHOOK_PROCESSING_STALE_MS = 2 * 60 * 1000;

async function claimWebhookEvent(eventId: string, type: string, rawBody: string): Promise<"claimed" | "duplicate"> {
  try {
    await db.billingWebhookEvent.create({
      data: { eventId, type, payloadJson: rawBody, status: "PROCESSING" },
    });
    return "claimed";
  } catch (err) {
    if (!isUniqueError(err)) throw err;
  }

  const existing = await db.billingWebhookEvent.findUnique({ where: { eventId } });
  if (!existing) {
    await db.billingWebhookEvent.create({
      data: { eventId, type, payloadJson: rawBody, status: "PROCESSING" },
    });
    return "claimed";
  }
  if (existing.status === "FAILED" && existing.error?.startsWith("TRANSIENT:")) {
    await db.billingWebhookEvent.deleteMany({ where: { eventId, status: "FAILED" } });
    await db.billingWebhookEvent.create({
      data: { eventId, type, payloadJson: rawBody, status: "PROCESSING" },
    });
    return "claimed";
  }
  if (existing.status === "PROCESSING") {
    if (existing.createdAt.getTime() < Date.now() - WEBHOOK_PROCESSING_STALE_MS) {
      const reclaimed = await db.billingWebhookEvent.deleteMany({ where: { eventId, status: "PROCESSING" } });
      if (reclaimed.count === 1) {
        await db.billingWebhookEvent.create({
          data: { eventId, type, payloadJson: rawBody, status: "PROCESSING" },
        });
        return "claimed";
      }
    } else {
      throw new ApiHttpError("PROVIDER_UNAVAILABLE", "Webhook event is already being processed; retry shortly.", true);
    }
  }
  return "duplicate";
}

/** Verifies, claims and processes one Paystack webhook delivery. */
export async function processPaystackWebhook(rawBody: string, headers: WebhookHeaders): Promise<WebhookOutcome> {
  verifyPaystackWebhook(rawBody, headers);
  const payload = parseWebhookPayload(rawBody);
  const digest = createHmac("sha256", "paystack-webhook-event").update(rawBody).digest("hex");
  const eventId = `paystack:${payload.event}:${digest}`;

  const claimed = await claimWebhookEvent(eventId, payload.event, rawBody);
  if (claimed === "duplicate") return { eventId, outcome: "duplicate" };

  try {
    const outcome = await dispatchWebhookEvent(payload.event, payload.data);
    await db.billingWebhookEvent
      .update({ where: { eventId }, data: { status: outcome === "skipped" ? "SKIPPED" : "PROCESSED", error: null } })
      .catch(() => undefined);
    return { eventId, outcome };
  } catch (err) {
    if (err instanceof ApiHttpError && !err.retryable) {
      await db.billingWebhookEvent
        .update({ where: { eventId }, data: { status: "FAILED", error: `PERMANENT: ${err.message}` } })
        .catch(() => undefined);
      return { eventId, outcome: "skipped" };
    }
    await db.billingWebhookEvent.deleteMany({ where: { eventId, status: "PROCESSING" } }).catch(() => undefined);
    throw new Error(`TRANSIENT: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ─── Workspace management / history / admin summary ───────────────────

export async function createManageLink(workspaceId: string): Promise<{ url: string }> {
  let sub = await db.subscription.findFirst({
    where: { workspaceId, provider: BILLING_PROVIDER, status: { in: ["ACTIVE", "PAST_DUE"] } },
    orderBy: { createdAt: "desc" },
  });
  if (!sub) {
    const latest = await db.subscription.findFirst({
      where: { workspaceId, provider: BILLING_PROVIDER },
      orderBy: { createdAt: "desc" },
    });
    if (!latest) throw new ApiHttpError("NOT_FOUND", "No Paystack subscription exists for this workspace yet.", false);
    throw new ApiHttpError("CONFLICT", "This subscription is no longer active; start a new plan from Settings → Billing.", false);
  }
  if (sub.providerRef?.startsWith("checkout:")) {
    const synced = await syncPaystackSubscription(sub.id);
    if (synced.synced) {
      sub = await db.subscription.findUnique({ where: { id: sub.id } });
    }
  }
  if (!sub?.providerRef || sub.providerRef.startsWith("checkout:")) {
    throw new ApiHttpError("CONFLICT", "Subscription is still synchronizing; retry shortly.", true);
  }
  if (sub.status === "CANCELED") {
    throw new ApiHttpError("CONFLICT", "This subscription is no longer active; start a new plan from Settings → Billing.", false);
  }
  const link = await paystackRequest(`/subscription/${encodeURIComponent(sub.providerRef)}/manage/link`, { method: "GET" }, parseManageLink);
  return { url: link };
}

export async function listWorkspacePayments(workspaceId: string, take = 50) {
  const payments = await db.billingPayment.findMany({
    where: { workspaceId },
    orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }],
    take: Math.min(Math.max(take, 1), 100),
  });
  return payments.map((p) => ({
    id: p.id,
    reference: p.reference,
    planCode: p.planCode,
    amountSubunit: p.amountSubunit,
    amountDisplay: (p.amountSubunit / 100).toFixed(2),
    currency: p.currency,
    status: p.status,
    provider: p.provider,
    channel: p.channel,
    receiptNumber: p.receiptNumber,
    paidAt: p.paidAt?.toISOString() ?? null,
    refundedAt: p.refundedAt?.toISOString() ?? null,
    refundedAmountSubunit: p.refundedAmountSubunit ?? 0,
    createdAt: p.createdAt.toISOString(),
  }));
}

export async function getWorkspaceSubscription(workspaceId: string) {
  const now = new Date();
  const sub = await db.subscription.findFirst({
    where: {
      workspaceId,
      OR: [
        { status: { in: ["ACTIVE", "TRIALING"] }, OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gte: now } }] },
        { status: "PAST_DUE" },
        { status: "CANCELED" },
      ],
    },
    orderBy: { createdAt: "desc" },
  });
  if (!sub) return null;
  const plan = await db.plan.findUnique({ where: { id: sub.planId } });
  return {
    status: sub.status,
    provider: sub.provider,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
    plan: plan ? { code: plan.code, name: plan.name } : null,
  };
}

export async function getBillingHistory(workspaceId: string, limit = 30) {
  const [payments, checkouts] = await Promise.all([
    listWorkspacePayments(workspaceId, limit),
    db.billingCheckout.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: Math.min(Math.max(limit, 1), 20),
    }),
  ]);
  return {
    payments,
    checkouts: checkouts.map((c) => ({
      id: c.id,
      reference: c.reference,
      planCode: c.planCode,
      amountSubunit: c.amountSubunit,
      amountDisplay: (c.amountSubunit / 100).toFixed(2),
      currency: c.currency,
      status: c.status,
      provider: c.provider,
      providerRef: c.providerRef,
      failureReason: c.failureReason,
      paidAt: c.paidAt?.toISOString() ?? null,
      createdAt: c.createdAt.toISOString(),
    })),
  };
}

export async function cancelSubscriptionAtPeriodEnd(ctx: AuthContext): Promise<{
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  note: string;
}> {
  return withWorkspaceLock(ctx.workspaceId, async (tx) => {
    const sub = await tx.subscription.findFirst({
      where: { workspaceId: ctx.workspaceId, provider: BILLING_PROVIDER, status: { in: ["ACTIVE", "TRIALING"] } },
      orderBy: { createdAt: "desc" },
    });
    if (!sub) {
      throw new ApiHttpError("CONFLICT", "No active Paystack subscription to cancel.", false);
    }
    if (sub.cancelAtPeriodEnd) {
      return {
        status: sub.status,
        currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
        cancelAtPeriodEnd: true,
        note: "Subscription is already scheduled to cancel at period end.",
      };
    }
    await tx.subscription.update({
      where: { id: sub.id },
      data: { cancelAtPeriodEnd: true },
    });
    const hasRemoteRef = !!sub.providerRef && !sub.providerRef.startsWith("checkout:");
    if (hasRemoteRef) {
      // Disable Paystack just before period end so it cannot renew, while the
      // local entitlement remains active through currentPeriodEnd.
      const delayMs = sub.currentPeriodEnd
        ? Math.max(0, sub.currentPeriodEnd.getTime() - Date.now() - 60_000)
        : 0;
      await queueSubscriptionDisable(
        { id: sub.id, workspaceId: sub.workspaceId, provider: sub.provider, providerRef: sub.providerRef },
        "user-cancel",
        { delayMs, keySuffix: sub.currentPeriodEnd ? String(sub.currentPeriodEnd.getTime()) : undefined },
      );
    }
    await recordAudit({
      actorId: ctx.userId,
      workspaceId: ctx.workspaceId,
      action: "BILLING_SUBSCRIPTION_CANCEL_REQUESTED",
      targetType: "SUBSCRIPTION",
      targetId: sub.id,
      summary: "Subscription scheduled to cancel at period end",
      metadata: { provider: sub.provider, providerRef: sub.providerRef ?? null, hasRemoteRef },
    });
    return {
      status: sub.status,
      currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: true,
      note: hasRemoteRef
        ? "Subscription will remain active until the current period ends, then stop renewing."
        : "Subscription marked to cancel at period end.",
    };
  });
}

export async function resumeSubscription(ctx: AuthContext): Promise<{
  status: string;
  cancelAtPeriodEnd: boolean;
  note: string;
}> {
  return withWorkspaceLock(ctx.workspaceId, async (tx) => {
    const sub = await tx.subscription.findFirst({
      where: { workspaceId: ctx.workspaceId, provider: BILLING_PROVIDER, status: { in: ["ACTIVE", "TRIALING"] }, cancelAtPeriodEnd: true },
      orderBy: { createdAt: "desc" },
    });
    if (!sub) {
      throw new ApiHttpError("CONFLICT", "Subscription is not scheduled to cancel.", false);
    }
    if (sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() < Date.now()) {
      throw new ApiHttpError("CONFLICT", "The subscription period has already ended. Start a new checkout to resubscribe.", false);
    }
    await tx.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: false } });
    await recordAudit({
      actorId: ctx.userId,
      workspaceId: ctx.workspaceId,
      action: "BILLING_SUBSCRIPTION_RESUME_REQUESTED",
      targetType: "SUBSCRIPTION",
      targetId: sub.id,
      summary: "Subscription cancellation was reversed before period end",
      metadata: { provider: sub.provider, providerRef: sub.providerRef ?? null },
    });
    return { status: sub.status, cancelAtPeriodEnd: false, note: "Subscription will continue renewing." };
  });
}

export async function adminGrantWorkspacePlan(input: {
  actorId: string;
  workspaceId: string;
  planCode: string;
  months?: number | null;
  reason: string;
}): Promise<{ ok: true; planCode: string; workspaceId: string }> {
  await ensurePlans();
  const plan = await db.plan.findUnique({ where: { code: input.planCode } });
  if (!plan || !plan.active) {
    throw new ApiHttpError("VALIDATION_FAILED", "Unknown or inactive plan code.", false);
  }
  if (plan.code === "EXPLORER") {
    await adminRevokeWorkspacePlan({ actorId: input.actorId, workspaceId: input.workspaceId, reason: input.reason });
    return { ok: true, planCode: plan.code, workspaceId: input.workspaceId };
  }

  const months = input.months == null ? null : Math.min(Math.max(Math.trunc(input.months), 1), 120);
  const now = new Date();
  const currentPeriodEnd = months ? addMonths(now, months) : null;
  const providerRef = `manual:${input.workspaceId}:${now.getTime()}`;

  await withWorkspaceLock(input.workspaceId, async (tx) => {
    const active = await tx.subscription.findMany({
      where: { workspaceId: input.workspaceId, status: { in: ["ACTIVE", "TRIALING", "PAST_DUE"] } },
      select: { id: true, provider: true, providerRef: true },
    });
    for (const sub of active) {
      await tx.subscription.update({
        where: { id: sub.id },
        data: { status: "CANCELED", cancelAtPeriodEnd: false },
      });
      if (sub.provider === BILLING_PROVIDER) {
        await queueSubscriptionDisable({ id: sub.id, workspaceId: input.workspaceId, provider: sub.provider, providerRef: sub.providerRef }, "admin-grant");
      }
    }
    await tx.subscription.create({
      data: {
        workspaceId: input.workspaceId,
        planId: plan.id,
        status: "ACTIVE",
        provider: "manual",
        providerRef,
        currentPeriodEnd,
        cancelAtPeriodEnd: false,
      },
    });
  });

  await recordAudit({
    actorId: input.actorId,
    workspaceId: input.workspaceId,
    action: "BILLING_ADMIN_PLAN_GRANTED",
    targetType: "WORKSPACE",
    targetId: input.workspaceId,
    summary: `Admin granted ${plan.code} plan${months ? ` for ${months} month(s)` : ""}`,
    metadata: { planCode: plan.code, months, reason: input.reason },
  });

  return { ok: true, planCode: plan.code, workspaceId: input.workspaceId };
}

export async function adminRevokeWorkspacePlan(input: {
  actorId: string;
  workspaceId: string;
  reason: string;
}): Promise<{ ok: true; workspaceId: string }> {
  await withWorkspaceLock(input.workspaceId, async (tx) => {
    const active = await tx.subscription.findMany({
      where: { workspaceId: input.workspaceId, status: { in: ["ACTIVE", "TRIALING", "PAST_DUE"] } },
      select: { id: true, provider: true, providerRef: true },
    });
    for (const sub of active) {
      await tx.subscription.update({
        where: { id: sub.id },
        data: { status: "CANCELED", cancelAtPeriodEnd: false },
      });
      if (sub.provider === BILLING_PROVIDER) {
        await queueSubscriptionDisable({ id: sub.id, workspaceId: input.workspaceId, provider: sub.provider, providerRef: sub.providerRef }, "admin-revoke");
      }
    }
  });
  await recordAudit({
    actorId: input.actorId,
    workspaceId: input.workspaceId,
    action: "BILLING_ADMIN_PLAN_REVOKED",
    targetType: "WORKSPACE",
    targetId: input.workspaceId,
    summary: "Admin revoked paid plan (Explorer fallback applies)",
    metadata: { reason: input.reason },
  });
  return { ok: true, workspaceId: input.workspaceId };
}

export async function getAdminBillingSummary() {
  const now = new Date();
  const since = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
  const [subscriptions, payments, webhookFailures, status] = await Promise.all([
    db.subscription.findMany({ where: { status: { in: ["ACTIVE", "TRIALING", "PAST_DUE", "CANCELED"] } } }),
    db.billingPayment.findMany({
      where: {
        paidAt: { gte: since },
        status: { in: ["SUCCEEDED", "PARTIALLY_REFUNDED", "REFUNDED", "DISPUTED"] },
      },
    }),
    db.billingWebhookEvent.count({ where: { status: "FAILED" } }),
    getPaystackStatus(),
  ]);
  const planIds = [...new Set(subscriptions.map((s) => s.planId))];
  const plans = planIds.length ? await db.plan.findMany({ where: { id: { in: planIds } } }) : [];
  const planById = new Map(plans.map((p) => [p.id, p]));
  const validActive = subscriptions.filter(
    (s) =>
      s.status === "ACTIVE" &&
      s.provider !== "none" &&
      (s.currentPeriodEnd === null || s.currentPeriodEnd >= now)
  );
  // Dedupe by workspace: only the effective subscription counts toward MRR.
  const byWorkspace = new Map<string, (typeof validActive)[number]>();
  for (const sub of validActive) {
    const current = byWorkspace.get(sub.workspaceId);
    if (
      !current ||
      (sub.currentPeriodEnd?.getTime() ?? Number.MAX_SAFE_INTEGER) >
        (current.currentPeriodEnd?.getTime() ?? Number.MAX_SAFE_INTEGER)
    ) {
      byWorkspace.set(sub.workspaceId, sub);
    }
  }
  const paidActive = [...byWorkspace.values()];
  const trialing = subscriptions.filter(
    (s) => s.status === "TRIALING" && (s.currentPeriodEnd === null || s.currentPeriodEnd >= now)
  );
  const mrrMicros = paidActive.reduce((sum, sub) => {
    const plan = planById.get(sub.planId);
    return sum + (plan && plan.monthlyPriceMicros > 0 ? plan.monthlyPriceMicros : 0);
  }, 0);
  const revenueMicros = payments.reduce(
    (sum, p) => sum + Math.max(0, p.amountSubunit - (p.refundedAmountSubunit ?? 0)) * 10_000,
    0
  );
  return {
    status,
    activeSubscriptions: paidActive.length,
    trialingSubscriptions: trialing.length,
    pastDue: subscriptions.filter((s) => s.status === "PAST_DUE").length,
    canceledLast30d: subscriptions.filter((s) => s.status === "CANCELED" && s.updatedAt >= since).length,
    mrrMicros,
    revenueLast30dMicros: revenueMicros,
    paymentsLast30d: payments.length,
    webhookFailures,
  };
}
