import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { AuthContext } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { emailHash, hashPassword } from "@/lib/auth/session";
import { ensurePlans } from "@/lib/domain/billing/plans";
import { cancelSubscriptionAtPeriodEnd, resumeSubscription } from "@/lib/domain/billing/paystack";
import { runBillingSweep } from "@/lib/domain/billing/lifecycle";
import { acceptInvitationById } from "@/lib/domain/workspaces/invitations";

const suffix = randomBytes(6).toString("hex");
const userIds: string[] = [];
const workspaceIds: string[] = [];
const jobIds: string[] = [];
const invitationIds: string[] = [];
const startedAt = new Date();

function jobCtx() {
  return { jobId: "test", attempt: 1, payload: {}, log: () => undefined };
}

async function makeWorkspace(tag: string) {
  const email = `flow-${tag}-${suffix}@test.invalid`;
  const user = await db.user.create({
    data: {
      email,
      emailHash: emailHash(email),
      name: `Flow ${tag}`,
      passwordHash: await hashPassword("FlowTest-Pass-123!"),
      emailVerifiedAt: new Date(),
    },
  });
  const workspace = await db.workspace.create({ data: { name: `Flow ${tag}`, slug: `flow-${tag}-${suffix}` } });
  await db.membership.create({ data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" } });
  userIds.push(user.id);
  workspaceIds.push(workspace.id);
  return { user, workspace };
}

function ownerCtx(userId: string, workspaceId: string): AuthContext {
  return {
    session: { sessionId: `session-${suffix}`, userId, activeWsId: workspaceId, expiresAt: new Date(Date.now() + 3600_000) },
    userId,
    platformRole: "USER",
    workspaceId,
    workspaceRole: "OWNER",
  } as AuthContext;
}

beforeAll(async () => {
  await ensurePlans();
});

afterAll(async () => {
  await db.jobRecord.deleteMany({ where: { id: { in: jobIds } } });
  await db.jobRecord.deleteMany({ where: { createdAt: { gte: startedAt }, kind: "billing_sweep" } });
  await db.membershipInvitation.deleteMany({ where: { id: { in: invitationIds } } });
  await db.subscription.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
  await db.membership.deleteMany({ where: { userId: { in: userIds } } });
  await db.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
  await db.user.deleteMany({ where: { id: { in: userIds } } });
  await db.$disconnect();
});

describe("billing cancellation at period end", () => {
  test("cancel schedules a deferred disable and leaves the local period active; resume reverses it", async () => {
    const { user, workspace } = await makeWorkspace("cancel");
    const plan = await db.plan.findUniqueOrThrow({ where: { code: "RESEARCHER" } });
    const periodEnd = new Date(Date.now() + 10 * 24 * 3600 * 1000);
    const sub = await db.subscription.create({
      data: {
        workspaceId: workspace.id,
        planId: plan.id,
        status: "ACTIVE",
        provider: "paystack",
        providerRef: `SUB_flow_cancel_${suffix}`,
        currentPeriodEnd: periodEnd,
      },
    });
    const ctx = ownerCtx(user.id, workspace.id);
    const canceled = await cancelSubscriptionAtPeriodEnd(ctx);
    expect(canceled.cancelAtPeriodEnd).toBe(true);
    expect(canceled.status).toBe("ACTIVE");
    const after = await db.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(after.status).toBe("ACTIVE");
    expect(after.cancelAtPeriodEnd).toBe(true);
    const job = await db.jobRecord.findFirst({
      where: { kind: "billing_disable_subscription", idempotencyKey: { contains: sub.id } },
    });
    expect(job).not.toBeNull();
    jobIds.push(job!.id);
    // Deferred to just before period end (not immediate).
    expect(job!.runAt.getTime()).toBeGreaterThan(Date.now() + 9 * 24 * 3600 * 1000);
    expect(job!.runAt.getTime()).toBeLessThanOrEqual(periodEnd.getTime());

    const resumed = await resumeSubscription(ctx);
    expect(resumed.cancelAtPeriodEnd).toBe(false);
    expect((await db.subscription.findUniqueOrThrow({ where: { id: sub.id } })).cancelAtPeriodEnd).toBe(false);
  });

  test("sweep finalizes expired cancel-at-period-end rows as CANCELED, not PAST_DUE", async () => {
    const { workspace } = await makeWorkspace("sweep");
    const plan = await db.plan.findUniqueOrThrow({ where: { code: "RESEARCHER" } });
    const sub = await db.subscription.create({
      data: {
        workspaceId: workspace.id,
        planId: plan.id,
        status: "ACTIVE",
        provider: "paystack",
        providerRef: `checkout:${suffix}`,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: new Date(Date.now() - 60_000),
      },
    });
    await runBillingSweep(jobCtx());
    const after = await db.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(after.status).toBe("CANCELED");
    expect(after.cancelAtPeriodEnd).toBe(false);
  });
});

describe("in-app invitation acceptance", () => {
  test("accepts by invitation id for the matching email and creates membership", async () => {
    const { user: owner, workspace } = await makeWorkspace("invite");
    const inviteeEmail = `flow-invitee-${suffix}@test.invalid`;
    const invitee = await db.user.create({
      data: {
        email: inviteeEmail,
        emailHash: emailHash(inviteeEmail),
        name: "Invitee",
        passwordHash: await hashPassword("FlowTest-Pass-123!"),
        emailVerifiedAt: new Date(),
      },
    });
    userIds.push(invitee.id);
    const team = await db.plan.findUniqueOrThrow({ where: { code: "TEAM" } });
    await db.subscription.create({
      data: {
        workspaceId: workspace.id,
        planId: team.id,
        status: "ACTIVE",
        provider: "none",
        currentPeriodEnd: new Date(Date.now() + 30 * 24 * 3600 * 1000),
      },
    });
    const invitation = await db.membershipInvitation.create({
      data: {
        workspaceId: workspace.id,
        email: inviteeEmail,
        emailHash: emailHash(inviteeEmail),
        role: "ANALYST",
        tokenHash: `invite-token-${suffix}`,
        expiresAt: new Date(Date.now() + 3600_000),
        createdById: owner.id,
      },
    });
    invitationIds.push(invitation.id);

    const result = await acceptInvitationById({
      invitationId: invitation.id,
      userId: invitee.id,
      userEmailHash: emailHash(inviteeEmail),
      sessionId: `session-${suffix}`,
    });
    expect(result.workspaceId).toBe(workspace.id);
    expect(result.role).toBe("ANALYST");
    const membership = await db.membership.findUnique({
      where: { workspaceId_userId: { workspaceId: workspace.id, userId: invitee.id } },
    });
    expect(membership?.role).toBe("ANALYST");
    expect((await db.membershipInvitation.findUniqueOrThrow({ where: { id: invitation.id } })).acceptedAt).not.toBeNull();
  });
});
