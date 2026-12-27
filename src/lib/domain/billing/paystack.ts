// Paystack billing provider — hosted checkout, server-side verification,
// signature-verified webhooks and subscription lifecycle.
//
// HONESTY RULE: when the environment lacks Paystack credentials or paid plans
// have no Paystack plan mapping, every surface reports CONFIGURATION_REQUIRED
// and no payment state is simulated.

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { isRecord } from "@/lib/contracts/guards";
import { recordAudit } from "@/lib/domain/shared/audit";
import { withWorkspaceLock } from "./quota";
import { ensurePlans, PAID_PLAN_CODES } from "./plans";
import {
  sendPaymentFailedEmail,
  sendPaymentSucceededEmail,
  sendSubscriptionCanceledEmail,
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
  };
}

interface PaystackSubscription {
  code: string;
  status: string;
  planCode: string | null;
  customerCode: string | null;
  customerId: string | null;
  nextPaymentDate: Date | null;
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
  const reference = `FS-${randomUUID()}`;
  const origin = input.origin.replace(/\/+$/, "");
  const checkout = await db.billingCheckout.create({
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

  try {
    const initialized = await paystackRequest(
      "/transaction/initialize",
      {
        method: "POST",
        body: JSON.stringify({
          email: input.email,
          amount: amountSubunit,
          currency: PAYSTACK_CURRENCY,
          reference,
          callback_url: `${origin}/settings?billing=return&reference=${encodeURIComponent(reference)}`,
          plan: plan.paystackPlanCode,
          metadata: JSON.stringify({
            workspaceId: input.workspaceId,
            planCode: plan.code,
            checkoutReference: reference,
          }),
        }),
      },
      parseInitializeData
    );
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
      summary: `Paystack checkout ${reference} for ${plan.code}`,
      metadata: { reference, planCode: plan.code, workspaceId: input.workspaceId },
    });
    return {
      provider: "paystack",
      reference,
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

async function findPaystackSubscription(input: {
  customerId: string | null;
  customerCode: string | null;
  planCode: string;
}): Promise<PaystackSubscription | null> {
  try {
    const query = input.customerId ? `?customer=${encodeURIComponent(input.customerId)}&perPage=50` : "?perPage=100";
    const list = await paystackRequest(`/subscription${query}`, { method: "GET" }, parseSubscriptionList);
    return list.find((s) =>
      s.planCode === input.planCode &&
      (!input.customerCode || !s.customerCode || s.customerCode === input.customerCode) &&
      ["active", "non-renewing", "non_renewing", "attention", "pending"].includes(s.status)
    ) ?? null;
  } catch {
    return null;
  }
}

async function verifyTransaction(reference: string): Promise<PaystackTransaction> {
  return paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`, { method: "GET" }, parseTransaction);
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
  if (tx.status === "failed") {
    await db.billingCheckout.updateMany({ where: { id: checkout.id, status: { not: "SUCCEEDED" } }, data: { status: "FAILED", failureReason: "Paystack reported a failed payment." } });
    return { status: "FAILED", settledNow: false, reference: checkout.reference, planCode: checkout.planCode, paidAt: null, note: noteFor("FAILED") };
  }
  if (tx.status === "abandoned") {
    await db.billingCheckout.updateMany({ where: { id: checkout.id, status: { not: "SUCCEEDED" } }, data: { status: "ABANDONED" } });
    return { status: "ABANDONED", settledNow: false, reference: checkout.reference, planCode: checkout.planCode, paidAt: null, note: noteFor("ABANDONED") };
  }
  if (tx.status !== "success") {
    return { status: "PENDING", settledNow: false, reference: checkout.reference, planCode: checkout.planCode, paidAt: null, note: noteFor("PENDING") };
  }

  if (tx.reference !== checkout.reference || tx.amount !== checkout.amountSubunit || tx.currency !== checkout.currency) {
    throw new ApiHttpError("VALIDATION_FAILED", "Paystack verification did not match this checkout.", false);
  }
  const metadata = tx.metadata;
  if (!metadata || metadata.workspaceId !== checkout.workspaceId || metadata.planCode !== checkout.planCode || metadata.checkoutReference !== checkout.reference) {
    throw new ApiHttpError("VALIDATION_FAILED", "Paystack metadata did not match this checkout.", false);
  }

  const plan = await db.plan.findFirst({ where: { code: checkout.planCode, active: true } });
  if (!plan) throw new ApiHttpError("NOT_FOUND", `Unknown plan: ${checkout.planCode}`, false);
  const paidAt = tx.paidAt ?? new Date();
  const paystackSub = plan.paystackPlanCode
    ? await findPaystackSubscription({ customerId: tx.customerId, customerCode: tx.customerCode, planCode: plan.paystackPlanCode })
    : null;
  const providerRef = paystackSub?.code ?? `checkout:${checkout.reference}`;
  const periodEnd = paystackSub?.nextPaymentDate ?? new Date(paidAt.getTime() + FALLBACK_PERIOD_DAYS * 24 * 3600 * 1000);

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
      };
    }
    await txDb.billingCheckout.update({
      where: { id: current.id },
      data: { status: "SUCCEEDED", providerRef: tx.id, paidAt, failureReason: null },
    });

    const byRef = await txDb.subscription.findUnique({
      where: { provider_providerRef: { provider: BILLING_PROVIDER, providerRef } },
    });
    const existing = byRef ?? await txDb.subscription.findFirst({
      where: { workspaceId: checkout.workspaceId, provider: BILLING_PROVIDER },
      orderBy: { createdAt: "desc" },
    });
    const subData = {
      workspaceId: checkout.workspaceId,
      planId: plan.id,
      status: "ACTIVE",
      provider: BILLING_PROVIDER,
      providerRef,
      providerCustomerRef: tx.customerCode,
      providerCustomerId: tx.customerId,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
    };
    if (existing) {
      await txDb.subscription.update({ where: { id: existing.id }, data: subData });
    } else {
      await txDb.subscription.create({ data: subData });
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
    };
  });

  if (result.settledNow) {
    await recordAudit({
      actorId: checkout.userId,
      workspaceId: checkout.workspaceId,
      action: "BILLING_CHECKOUT_CONFIRMED",
      targetType: "WORKSPACE",
      targetId: checkout.workspaceId,
      summary: `Paystack payment confirmed for ${checkout.planCode} (${tx.id})`,
      metadata: { reference: checkout.reference, transactionId: tx.id, planCode: checkout.planCode },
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
    note: noteFor("SUCCEEDED"),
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
  if (signed) {
    const secret = webhookSecret();
    if (!secret) {
      throw new ApiHttpError("CONFIGURATION_REQUIRED", "PAYSTACK_WEBHOOK_SECRET is required to verify Paystack-Signature.", false, {
        requiredEnv: ["PAYSTACK_WEBHOOK_SECRET"],
      });
    }
    if (!verifySignedHeader(rawBody, signed, secret, nowSeconds)) {
      throw new ApiHttpError("UNAUTHENTICATED", "Webhook signature verification failed.", false);
    }
    return "signed";
  }
  const legacy = headers.legacySignature?.trim();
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
  switch (status) {
    case "active": return { status: "ACTIVE", cancelAtPeriodEnd: false };
    case "non-renewing":
    case "non_renewing": return { status: "ACTIVE", cancelAtPeriodEnd: true };
    case "attention":
    case "pending": return { status: "PAST_DUE", cancelAtPeriodEnd: false };
    case "cancelled":
    case "complete": return { status: "CANCELED", cancelAtPeriodEnd: false };
    default: return { status: "PAST_DUE", cancelAtPeriodEnd: false };
  }
}

async function findSubscriptionForEvent(data: Record<string, unknown>) {
  const subObject = isRecord(data.subscription) ? data.subscription : null;
  const code = (subObject ? stringField(subObject, "subscription_code") : null) ?? stringField(data, "subscription_code");
  if (code) {
    const byCode = await db.subscription.findUnique({ where: { provider_providerRef: { provider: BILLING_PROVIDER, providerRef: code } } });
    if (byCode) return byCode;
  }
  const customer = isRecord(data.customer) ? data.customer : null;
  const customerCode = (customer ? stringField(customer, "customer_code") : null) ?? stringField(data, "customer_code");
  if (customerCode) {
    return db.subscription.findFirst({
      where: { provider: BILLING_PROVIDER, providerCustomerRef: customerCode },
      orderBy: { createdAt: "desc" },
    });
  }
  return null;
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
  const directId = numberField(data, "id");
  if (directRef) candidates.push(directRef);
  if (directId !== null) candidates.push(String(directId));
  if (typeof data.transaction === "string") candidates.push(data.transaction);
  for (const candidate of candidates) {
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
  providerRef: string | null;
  providerCustomerId: string | null;
  providerCustomerRef: string | null;
  currentPeriodEnd: Date | null;
}): Promise<boolean> {
  let code = sub.providerRef && !sub.providerRef.startsWith("checkout:") ? sub.providerRef : null;
  if (!code) {
    const list = await paystackRequest(
      sub.providerCustomerId ? `/subscription?customer=${encodeURIComponent(sub.providerCustomerId)}&perPage=50` : "/subscription?perPage=100",
      { method: "GET" },
      parseSubscriptionList
    );
    const match = list.find((s) => !sub.providerCustomerRef || s.customerCode === sub.providerCustomerRef) ?? list[0] ?? null;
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
        status: mapped.status,
        cancelAtPeriodEnd: mapped.cancelAtPeriodEnd,
        currentPeriodEnd: match.nextPaymentDate ?? sub.currentPeriodEnd,
      },
    });
    return true;
  }

  const remote = await paystackRequest(`/subscription/${encodeURIComponent(code)}`, { method: "GET" }, parseSubscription);
  const mapped = mapPaystackSubscriptionStatus(remote.status);
  const plan = remote.planCode ? await db.plan.findFirst({ where: { paystackPlanCode: remote.planCode, active: true } }) : null;
  await db.subscription.update({
    where: { id: sub.id },
    data: {
      providerCustomerRef: remote.customerCode ?? sub.providerCustomerRef,
      providerCustomerId: remote.customerId ?? sub.providerCustomerId,
      ...(plan ? { planId: plan.id } : {}),
      status: mapped.status,
      cancelAtPeriodEnd: mapped.cancelAtPeriodEnd,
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

async function handleChargeSuccess(data: Record<string, unknown>): Promise<"processed" | "skipped"> {
  const reference = stringField(data, "reference");
  if (!reference) return "skipped";
  const checkout = await db.billingCheckout.findUnique({ where: { reference } });
  if (checkout) {
    await verifyAndSettleCheckout({ workspaceId: checkout.workspaceId, reference });
    return "processed";
  }

  const subscription = await findSubscriptionForEvent(data);
  if (!subscription) return "skipped";
  const tx = await verifyTransaction(reference);
  if (tx.status !== "success" || tx.currency !== PAYSTACK_CURRENCY) return "skipped";
  const plan = await db.plan.findUnique({ where: { id: subscription.planId } });
  if (!plan) return "skipped";
  if (plan.monthlyPriceMicros > 0 && tx.amount !== usdMicrosToPaystackAmount(plan.monthlyPriceMicros)) {
    throw new ApiHttpError("VALIDATION_FAILED", "Renewal payment amount did not match the subscription plan.", false);
  }
  await db.subscription.update({
    where: { id: subscription.id },
    data: {
      status: "ACTIVE",
      cancelAtPeriodEnd: false,
      providerCustomerRef: tx.customerCode ?? subscription.providerCustomerRef,
      providerCustomerId: tx.customerId ?? subscription.providerCustomerId,
    },
  });
  await syncPaystackSubscription(subscription.id).catch(() => ({ synced: false }));
  await db.billingPayment.upsert({
    where: { providerRef: tx.id },
    create: {
      workspaceId: subscription.workspaceId,
      provider: BILLING_PROVIDER,
      providerRef: tx.id,
      reference: tx.reference,
      planCode: plan.code,
      amountSubunit: tx.amount,
      currency: tx.currency,
      status: "SUCCEEDED",
      channel: tx.channel,
      receiptNumber: tx.receiptNumber,
      paidAt: tx.paidAt ?? new Date(),
    },
    update: {
      planCode: plan.code,
      amountSubunit: tx.amount,
      currency: tx.currency,
      status: "SUCCEEDED",
      paidAt: tx.paidAt ?? new Date(),
    },
  });
  await sendPaymentSucceededEmail({
    workspaceId: subscription.workspaceId,
    planName: plan.name,
    amountSubunit: tx.amount,
    currency: tx.currency,
    reference: tx.reference,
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
  return "processed";
}

async function handleSubscriptionCreate(data: Record<string, unknown>): Promise<"processed" | "skipped"> {
  const customer = isRecord(data.customer) ? data.customer : null;
  const customerCode = customer ? stringField(customer, "customer_code") : null;
  if (!customerCode) return "skipped";
  const fallback = await db.subscription.findFirst({
    where: { provider: BILLING_PROVIDER, providerCustomerRef: customerCode },
    orderBy: { createdAt: "desc" },
  });
  if (!fallback) return "skipped";
  const remote = parseSubscription(data);
  const mapped = mapPaystackSubscriptionStatus(remote.status);
  const plan = remote.planCode ? await db.plan.findFirst({ where: { paystackPlanCode: remote.planCode, active: true } }) : null;
  const existingByCode = await db.subscription.findUnique({
    where: { provider_providerRef: { provider: BILLING_PROVIDER, providerRef: remote.code } },
  });
  if (existingByCode && existingByCode.id !== fallback.id) {
    await db.subscription.update({
      where: { id: existingByCode.id },
      data: {
        workspaceId: fallback.workspaceId,
        planId: plan?.id ?? fallback.planId,
        status: mapped.status,
        cancelAtPeriodEnd: mapped.cancelAtPeriodEnd,
        currentPeriodEnd: remote.nextPaymentDate ?? fallback.currentPeriodEnd,
        providerCustomerRef: remote.customerCode ?? customerCode,
        providerCustomerId: remote.customerId ?? fallback.providerCustomerId,
      },
    });
    await db.subscription.delete({ where: { id: fallback.id } });
    return "processed";
  }
  await db.subscription.update({
    where: { id: fallback.id },
    data: {
      providerRef: remote.code,
      providerCustomerRef: remote.customerCode ?? customerCode,
      providerCustomerId: remote.customerId ?? fallback.providerCustomerId,
      ...(plan ? { planId: plan.id } : {}),
      status: mapped.status,
      cancelAtPeriodEnd: mapped.cancelAtPeriodEnd,
      currentPeriodEnd: remote.nextPaymentDate ?? fallback.currentPeriodEnd,
    },
  });
  return "processed";
}

async function handleRefund(data: Record<string, unknown>): Promise<"processed" | "skipped"> {
  const payment = await findPaymentForEvent(data);
  if (!payment) return "skipped";
  const refundedAt = parseDate(data.refunded_at) ?? new Date();
  const amount = numberField(data, "amount");
  const fullRefund = amount === null || amount >= payment.amountSubunit;
  await db.billingPayment.update({
    where: { id: payment.id },
    data: { status: "REFUNDED", refundedAt },
  });
  if (fullRefund) {
    const sub = await db.subscription.findFirst({
      where: { workspaceId: payment.workspaceId, provider: BILLING_PROVIDER },
      orderBy: { createdAt: "desc" },
    });
    if (sub) {
      await db.subscription.update({ where: { id: sub.id }, data: { status: "CANCELED", cancelAtPeriodEnd: false } });
      const plan = await db.plan.findUnique({ where: { id: sub.planId } });
      await sendSubscriptionCanceledEmail({ workspaceId: sub.workspaceId, planName: plan?.name ?? "paid" });
    }
  }
  await sendRefundProcessedEmail({
    workspaceId: payment.workspaceId,
    planName: payment.planCode,
    amountSubunit: amount ?? payment.amountSubunit,
    currency: payment.currency,
    reference: payment.reference,
  });
  await recordAudit({
    actorId: null,
    workspaceId: payment.workspaceId,
    action: "BILLING_REFUND_PROCESSED",
    targetType: "BILLING_PAYMENT",
    targetId: payment.id,
    summary: `Refund processed for ${payment.planCode} (${payment.reference})`,
    metadata: { amount: amount ?? payment.amountSubunit, fullRefund },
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
      await db.subscription.update({ where: { id: sub.id }, data: { status: "CANCELED", cancelAtPeriodEnd: false } });
      const plan = await db.plan.findUnique({ where: { id: sub.planId } });
      await sendSubscriptionCanceledEmail({ workspaceId: sub.workspaceId, planName: plan?.name ?? "paid" });
      return "processed";
    }
    case "invoice.payment_failed": {
      const sub = await findSubscriptionForEvent(data);
      if (!sub) return "skipped";
      await db.subscription.update({ where: { id: sub.id }, data: { status: "PAST_DUE" } });
      const plan = await db.plan.findUnique({ where: { id: sub.planId } });
      await sendPaymentFailedEmail({ workspaceId: sub.workspaceId, planName: plan?.name ?? "paid" });
      return "processed";
    }
    case "invoice.update": {
      const sub = await findSubscriptionForEvent(data);
      if (!sub) return "skipped";
      const synced = await syncPaystackSubscription(sub.id).catch(() => ({ synced: false }));
      return synced.synced ? "processed" : "skipped";
    }
    case "invoice.create": {
      await recordAudit({
        actorId: null,
        action: "BILLING_INVOICE_CREATED",
        targetType: "SUBSCRIPTION",
        targetId: stringField(data, "invoice_code") ?? "unknown",
        summary: "Paystack invoice created for upcoming renewal",
      });
      return "processed";
    }
    case "refund.processed":
      return handleRefund(data);
    case "charge.dispute.create":
    case "charge.dispute.resolve": {
      const payment = await findPaymentForEvent(data);
      if (!payment) return "skipped";
      const resolved = event === "charge.dispute.resolve";
      await db.billingPayment.update({ where: { id: payment.id }, data: { status: resolved ? "SUCCEEDED" : "DISPUTED" } });
      await recordAudit({
        actorId: null,
        workspaceId: payment.workspaceId,
        action: resolved ? "BILLING_DISPUTE_RESOLVED" : "BILLING_DISPUTE_OPENED",
        targetType: "BILLING_PAYMENT",
        targetId: payment.id,
        summary: `Paystack dispute ${resolved ? "resolved" : "opened"} for ${payment.reference}`,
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

/** Verifies, claims and processes one Paystack webhook delivery. */
export async function processPaystackWebhook(rawBody: string, headers: WebhookHeaders): Promise<WebhookOutcome> {
  verifyPaystackWebhook(rawBody, headers);
  const payload = parseWebhookPayload(rawBody);
  const digest = createHmac("sha256", "paystack-webhook-event").update(rawBody).digest("hex");
  const eventId = `paystack:${payload.event}:${digest}`;

  try {
    await db.billingWebhookEvent.create({
      data: { eventId, type: payload.event, payloadJson: rawBody, status: "PROCESSED" },
    });
  } catch (err) {
    if (!isUniqueError(err)) throw err;
    const existing = await db.billingWebhookEvent.findUnique({ where: { eventId } });
    if (existing?.status === "FAILED" && existing.error?.startsWith("TRANSIENT:")) {
      await db.billingWebhookEvent.delete({ where: { eventId } });
      await db.billingWebhookEvent.create({
        data: { eventId, type: payload.event, payloadJson: rawBody, status: "PROCESSED" },
      });
    } else {
      return { eventId, outcome: "duplicate" };
    }
  }

  try {
    const outcome = await dispatchWebhookEvent(payload.event, payload.data);
    if (outcome === "skipped") {
      await db.billingWebhookEvent.update({ where: { eventId }, data: { status: "SKIPPED" } }).catch(() => undefined);
    }
    return { eventId, outcome };
  } catch (err) {
    if (err instanceof ApiHttpError) {
      await db.billingWebhookEvent
        .update({ where: { eventId }, data: { status: "FAILED", error: `PERMANENT: ${err.message}` } })
        .catch(() => undefined);
      return { eventId, outcome: "skipped" };
    }
    await db.billingWebhookEvent.delete({ where: { eventId } }).catch(() => undefined);
    throw new Error(`TRANSIENT: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ─── Workspace management / history / admin summary ───────────────────

export async function createManageLink(workspaceId: string): Promise<{ url: string }> {
  let sub = await db.subscription.findFirst({
    where: { workspaceId, provider: BILLING_PROVIDER },
    orderBy: { createdAt: "desc" },
  });
  if (!sub) throw new ApiHttpError("NOT_FOUND", "No Paystack subscription exists for this workspace yet.", false);
  if (sub.providerRef?.startsWith("checkout:")) {
    const synced = await syncPaystackSubscription(sub.id);
    if (synced.synced) {
      sub = await db.subscription.findUnique({ where: { id: sub.id } });
    }
  }
  if (!sub?.providerRef || sub.providerRef.startsWith("checkout:")) {
    throw new ApiHttpError("CONFLICT", "Subscription is still synchronizing; retry shortly.", true);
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
    createdAt: p.createdAt.toISOString(),
  }));
}

export async function getWorkspaceSubscription(workspaceId: string) {
  const sub = await db.subscription.findFirst({
    where: { workspaceId },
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

export async function getAdminBillingSummary() {
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  const [subscriptions, payments, webhookFailures, status] = await Promise.all([
    db.subscription.findMany({ where: { provider: BILLING_PROVIDER } }),
    db.billingPayment.findMany({ where: { status: "SUCCEEDED", paidAt: { gte: since } } }),
    db.billingWebhookEvent.count({ where: { status: "FAILED" } }),
    getPaystackStatus(),
  ]);
  const planIds = [...new Set(subscriptions.map((s) => s.planId))];
  const plans = planIds.length ? await db.plan.findMany({ where: { id: { in: planIds } } }) : [];
  const planById = new Map(plans.map((p) => [p.id, p]));
  const active = subscriptions.filter((s) => s.status === "ACTIVE" || s.status === "TRIALING");
  const mrrMicros = active.reduce((sum, sub) => {
    const plan = planById.get(sub.planId);
    return sum + (plan && plan.monthlyPriceMicros > 0 ? plan.monthlyPriceMicros : 0);
  }, 0);
  const revenueMicros = payments.reduce((sum, p) => sum + p.amountSubunit * 10_000, 0);
  return {
    status,
    activeSubscriptions: active.length,
    pastDue: subscriptions.filter((s) => s.status === "PAST_DUE").length,
    canceledLast30d: subscriptions.filter((s) => s.status === "CANCELED" && s.updatedAt >= since).length,
    mrrMicros,
    revenueLast30dMicros: revenueMicros,
    paymentsLast30d: payments.length,
    webhookFailures,
  };
}
