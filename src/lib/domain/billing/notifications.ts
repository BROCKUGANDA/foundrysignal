// Billing lifecycle emails via Resend (config-gated by sendEmail).
// Delivery failures are logged and never thrown: payment state is already
// committed before these helpers run.

import { db } from "@/lib/db";
import { sendEmail } from "@/lib/domain/email/service";

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "https://foundrysignal.aiazimara.com").replace(/\/+$/, "");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function recipients(workspaceId: string): Promise<Array<{ email: string; name: string | null }>> {
  const members = await db.membership.findMany({
    where: { workspaceId, role: { in: ["OWNER", "ADMIN"] } },
    select: { user: { select: { email: true, name: true } } },
  });
  const seen = new Set<string>();
  const out: Array<{ email: string; name: string | null }> = [];
  for (const m of members) {
    if (seen.has(m.user.email)) continue;
    seen.add(m.user.email);
    out.push(m.user);
  }
  return out;
}

async function notify(
  workspaceId: string,
  subject: string,
  bodyHtml: string,
  bodyText: string
): Promise<void> {
  try {
    const workspace = await db.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } });
    const workspaceName = workspace?.name ?? "your workspace";
    const safeWorkspaceName = escapeHtml(workspaceName);
    const people = await recipients(workspaceId);
    for (const person of people) {
      const greetingName = person.name ?? "there";
      const safeGreeting = escapeHtml(greetingName);
      const result = await sendEmail({
        to: person.email,
        subject,
        html: `<div style="font-family:system-ui,sans-serif;line-height:1.5;color:#111"><p>Hi ${safeGreeting},</p>${bodyHtml}<p style="margin-top:20px">Workspace: <strong>${safeWorkspaceName}</strong></p><p><a href="${siteUrl()}/settings">Open billing settings</a></p><p style="color:#666;font-size:12px">FoundrySignal — research information, not investment advice.</p></div>`,
        text: `Hi ${greetingName},\n\n${bodyText}\n\nWorkspace: ${workspaceName}\n${siteUrl()}/settings`,
      });
      if (!result.delivered) {
        console.info(JSON.stringify({ level: "info", component: "billing-notifications", message: `email not delivered: ${result.reason ?? "unknown"}` }));
      }
    }
  } catch (err) {
    console.error(JSON.stringify({ level: "error", component: "billing-notifications", message: String(err) }));
  }
}

export async function sendPaymentSucceededEmail(input: {
  workspaceId: string;
  planName: string;
  amountSubunit: number;
  currency: string;
  reference: string;
  periodEnd?: string | null;
}): Promise<void> {
  const amount = `${(input.amountSubunit / 100).toFixed(2)} ${input.currency}`;
  const safePlan = escapeHtml(input.planName);
  const safeRef = escapeHtml(input.reference);
  const safePeriod = input.periodEnd ? escapeHtml(input.periodEnd) : null;
  await notify(
    input.workspaceId,
    `FoundrySignal: payment received — ${input.planName}`,
    `<p>Your payment of <strong>${amount}</strong> for the <strong>${safePlan}</strong> plan was confirmed.</p><p>Reference: <code>${safeRef}</code>${safePeriod ? `<br>Current period ends: <strong>${safePeriod}</strong>` : ""}</p>`,
    `Your payment of ${amount} for the ${input.planName} plan was confirmed. Reference: ${input.reference}.${input.periodEnd ? ` Current period ends: ${input.periodEnd}.` : ""}`
  );
}

export async function sendPaymentFailedEmail(input: {
  workspaceId: string;
  planName: string;
}): Promise<void> {
  const safePlan = escapeHtml(input.planName);
  await notify(
    input.workspaceId,
    "FoundrySignal: renewal payment failed",
    `<p>The renewal payment for your <strong>${safePlan}</strong> plan failed. Your workspace has moved to the Explorer fallback until payment succeeds.</p><p>Open Settings → Billing → Manage subscription to update your payment method or retry.</p>`,
    `The renewal payment for your ${input.planName} plan failed. Your workspace has moved to the Explorer fallback until payment succeeds. Open Settings → Billing → Manage subscription to update your payment method.`
  );
}

export async function sendSubscriptionCanceledEmail(input: {
  workspaceId: string;
  planName: string;
}): Promise<void> {
  const safePlan = escapeHtml(input.planName);
  await notify(
    input.workspaceId,
    "FoundrySignal: subscription cancelled",
    `<p>Your <strong>${safePlan}</strong> subscription has been cancelled and the workspace is now on the Explorer plan.</p><p>You can start a new subscription at any time from Settings → Billing.</p>`,
    `Your ${input.planName} subscription has been cancelled and the workspace is now on the Explorer plan.`
  );
}

export async function sendRenewalReminderEmail(input: {
  workspaceId: string;
  planName: string;
  periodEnd: string;
  daysRemaining: number;
}): Promise<void> {
  const safePlan = escapeHtml(input.planName);
  const safePeriod = escapeHtml(input.periodEnd);
  await notify(
    input.workspaceId,
    `FoundrySignal: ${input.planName} renews in ${input.daysRemaining} day(s)`,
    `<p>Your <strong>${safePlan}</strong> subscription renews on <strong>${safePeriod}</strong>.</p><p>Paystack will charge the payment method on file automatically. To cancel or update your payment method, open Settings → Billing → Manage subscription.</p>`,
    `Your ${input.planName} subscription renews on ${input.periodEnd}. Paystack will charge the payment method on file automatically. Manage it from Settings → Billing.`
  );
}

export async function sendRefundProcessedEmail(input: {
  workspaceId: string;
  planName: string;
  amountSubunit: number;
  currency: string;
  reference: string;
}): Promise<void> {
  const amount = `${(input.amountSubunit / 100).toFixed(2)} ${input.currency}`;
  const safePlan = escapeHtml(input.planName);
  const safeRef = escapeHtml(input.reference);
  await notify(
    input.workspaceId,
    "FoundrySignal: refund processed",
    `<p>A refund of <strong>${amount}</strong> for the <strong>${safePlan}</strong> plan was processed through Paystack.</p><p>Reference: <code>${safeRef}</code>. The corresponding entitlement may have ended.</p>`,
    `A refund of ${amount} for the ${input.planName} plan was processed through Paystack. Reference: ${input.reference}.`
  );
}

export async function sendRefundFailedEmail(input: {
  workspaceId: string;
  planName: string;
  reference: string;
}): Promise<void> {
  const safePlan = escapeHtml(input.planName);
  const safeRef = escapeHtml(input.reference);
  await notify(
    input.workspaceId,
    "FoundrySignal: refund could not be completed",
    `<p>Paystack could not complete the refund for your <strong>${safePlan}</strong> plan payment (<code>${safeRef}</code>). No money was returned by this attempt; our team has been notified and will follow up.</p>`,
    `Paystack could not complete the refund for your ${input.planName} plan payment (${input.reference}). No money was returned by this attempt; our team has been notified and will follow up.`
  );
}
