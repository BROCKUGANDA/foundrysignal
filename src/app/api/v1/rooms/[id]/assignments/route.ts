import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { requireRoomMember, requireRoomRole } from "@/lib/domain/rooms/access";
import { assertVentureVisible } from "@/lib/domain/ventures/access";
import { z } from "zod";

/**
 * Room research assignments and report approval:
 *   POST   /api/v1/rooms/{id}/assignments   create task (REVIEWER+)
 *   PATCH  /api/v1/rooms/{id}/assignments   { id, status, resolutionNote? }
 *
 * Status transitions: OPEN → IN_PROGRESS → SUBMITTED → APPROVED |
 * CHANGES_REQUESTED. The assignee may move its own task to IN_PROGRESS and
 * SUBMITTED; only a REVIEWER decides APPROVED/CHANGES_REQUESTED. A report can
 * be attached, so approving the assignment is the room-level approval of that
 * report without altering the report's own validation status.
 */

const CreateSchema = z.object({
  title: z.string().min(2).max(200),
  detail: z.string().max(4000).optional(),
  ventureId: z.string().optional(),
  reportId: z.string().optional(),
  assigneeId: z.string().optional(),
  dueAt: z.string().datetime().optional(),
});

const PatchSchema = z.object({
  id: z.string().min(1),
  status: z.enum(["IN_PROGRESS", "SUBMITTED", "APPROVED", "CHANGES_REQUESTED"]),
  resolutionNote: z.string().max(2000).optional(),
});

const TRANSITIONS: Record<string, string[]> = {
  OPEN: ["IN_PROGRESS"],
  IN_PROGRESS: ["SUBMITTED"],
  SUBMITTED: ["APPROVED", "CHANGES_REQUESTED"],
  CHANGES_REQUESTED: ["IN_PROGRESS", "SUBMITTED"],
};

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  requireRoomRole(room, "REVIEWER");
  const parsed = CreateSchema.parse(await req.json().catch(() => ({})));
  if (parsed.assigneeId) {
    const isRoomMember = await db.researchRoomMember.findUnique({ where: { roomId_userId: { roomId: id, userId: parsed.assigneeId } } });
    if (!isRoomMember) throw new ApiHttpError("NOT_FOUND", "Assignee is not a member of this room.", false);
  }
  if (parsed.ventureId) {
    const venture = await db.venture.findUnique({
      where: { id: parsed.ventureId },
      select: { id: true, visibility: true, workspaceId: true },
    });
    if (!venture) throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
    await assertVentureVisible(ctx, venture);
  }
  if (parsed.reportId) {
    const report = await db.researchReport.findUnique({
      where: { id: parsed.reportId },
      select: { workspaceId: true, ventureId: true },
    });
    if (!report || report.workspaceId !== ctx.workspaceId) throw new ApiHttpError("NOT_FOUND", "Report not found.", false);
    if (parsed.ventureId && report.ventureId !== parsed.ventureId) {
      throw new ApiHttpError("VALIDATION_FAILED", "The report does not belong to the selected venture.", false);
    }
  }
  const assignment = await db.researchAssignment.create({
    data: {
      roomId: id,
      title: parsed.title,
      detail: parsed.detail,
      ventureId: parsed.ventureId,
      reportId: parsed.reportId,
      assigneeId: parsed.assigneeId,
      createdById: ctx.userId,
      dueAt: parsed.dueAt ? new Date(parsed.dueAt) : undefined,
    },
  });
  return { payload: ok({ id: assignment.id, status: assignment.status }, requestId), status: 201 };
});

export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  const room = await requireRoomMember(ctx, id);
  const parsed = PatchSchema.parse(await req.json().catch(() => ({})));
  const assignment = await db.researchAssignment.findUnique({ where: { id: parsed.id } });
  if (!assignment || assignment.roomId !== id) throw new ApiHttpError("NOT_FOUND", "Assignment not found.", false);

  const allowed = TRANSITIONS[assignment.status] ?? [];
  if (!allowed.includes(parsed.status)) {
    throw new ApiHttpError("INVALID_TRANSITION", `Cannot move an assignment from ${assignment.status} to ${parsed.status}.`, false);
  }
  // Review decisions belong to reviewers; progress updates to the assignee.
  if (parsed.status === "APPROVED" || parsed.status === "CHANGES_REQUESTED") {
    requireRoomRole(room, "REVIEWER");
  } else if (assignment.assigneeId !== ctx.userId) {
    requireRoomRole(room, "REVIEWER");
  }

  const changed = await db.researchAssignment.updateMany({
    where: { id: assignment.id, roomId: id, status: assignment.status },
    data: { status: parsed.status, resolutionNote: parsed.resolutionNote },
  });
  if (changed.count !== 1) {
    throw new ApiHttpError("CONFLICT", "Assignment changed during review; refresh and retry.", false);
  }
  if (parsed.status === "APPROVED" || parsed.status === "CHANGES_REQUESTED") {
    await recordAudit({
      actorId: ctx.userId,
      workspaceId: ctx.workspaceId,
      action: "ROOM_ASSIGNMENT_REVIEWED",
      targetType: "ResearchAssignment",
      targetId: assignment.id,
      summary: `Assignment "${assignment.title}" ${parsed.status.toLowerCase()}`,
      metadata: { reportId: assignment.reportId, roomId: id },
    });
  }
  return { payload: ok({ id: assignment.id, status: parsed.status }, requestId) };
});
