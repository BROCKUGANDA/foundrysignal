import { NextResponse } from "next/server";
import { handler, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Printable receipt/invoice record for a workspace payment (ADMIN+). */
export const GET = handler(async ({ req }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const id = req.nextUrl.pathname.split("/").filter(Boolean)[4];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Payment id required.", false);

  const payment = await db.billingPayment.findUnique({ where: { id } });
  if (!payment || payment.workspaceId !== ctx.workspaceId) {
    throw new ApiHttpError("NOT_FOUND", "Payment not found.", false);
  }
  const workspace = await db.workspace.findUnique({ where: { id: payment.workspaceId }, select: { name: true } });
  const workspaceName = workspace?.name ?? "Workspace";
  const amount = (payment.amountSubunit / 100).toFixed(2);
  const refunded = ((payment.refundedAmountSubunit ?? 0) / 100).toFixed(2);
  const receiptNo = payment.receiptNumber ?? payment.reference;
  const paid = payment.paidAt ? payment.paidAt.toISOString().slice(0, 10) : "—";
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Receipt ${escapeHtml(receiptNo)} · FoundrySignal</title>
<style>
  body{font-family:ui-sans-serif,system-ui,sans-serif;color:#111;margin:40px auto;max-width:720px;padding:0 20px;line-height:1.5}
  h1{font-size:22px;margin:0 0 4px} .muted{color:#555;font-size:13px} table{width:100%;border-collapse:collapse;margin-top:24px}
  td,th{padding:9px 0;border-bottom:1px solid #ddd;text-align:left;font-size:14px} th{width:40%;color:#555;font-weight:500}
  .total{font-weight:600;font-size:16px} @media print{body{margin:0}}
</style></head><body>
  <h1>FoundrySignal receipt</h1>
  <div class="muted">Receipt ${escapeHtml(receiptNo)}</div>
  <table><tbody>
    <tr><th>Workspace</th><td>${escapeHtml(workspaceName)}</td></tr>
    <tr><th>Plan</th><td>${escapeHtml(payment.planCode)}</td></tr>
    <tr><th>Status</th><td>${escapeHtml(payment.status)}</td></tr>
    <tr><th>Provider reference</th><td>${escapeHtml(payment.reference)}</td></tr>
    <tr><th>Payment channel</th><td>${escapeHtml(payment.channel ?? "Paystack")}</td></tr>
    <tr><th>Paid at</th><td>${escapeHtml(paid)}</td></tr>
    <tr><th>Amount paid</th><td class="total">${escapeHtml(amount)} ${escapeHtml(payment.currency)}</td></tr>
    ${(payment.refundedAmountSubunit ?? 0) > 0 ? `<tr><th>Refunded</th><td>${escapeHtml(refunded)} ${escapeHtml(payment.currency)}</td></tr>` : ""}
  </tbody></table>
  <p class="muted" style="margin-top:28px">Generated from the verified billing ledger for ${escapeHtml(workspaceName)}. Payment is processed by Paystack; this receipt is not a tax invoice and contains no card details.</p>
</body></html>`;
  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `inline; filename="foundrysignal-receipt-${receiptNo.replace(/[^a-zA-Z0-9._-]/g, "_")}.html"`,
      "Cache-Control": "no-store",
    },
  });
});
