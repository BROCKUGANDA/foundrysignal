"use client";

// Research rooms (spec 5Q): team collaboration spaces with a shared venture
// collection, discussion and report assignments/approvals. Contents are
// membership-scoped server-side; this view only renders what the API returns.

import React, { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogFooter,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  SectionShell,
  Select,
  toast,
  type BadgeTone,
} from "@/components/fs";
import { api, ApiClientError, type AccountState, type ListResponse } from "@/lib/client/api";

interface RoomSummary {
  id: string;
  name: string;
  description: string | null;
  myRole: string | null;
  counts: { members: number; collection: number; messages: number; assignments: number };
  createdAt: string;
}
interface RoomMember {
  userId: string;
  name: string | null;
  email: string;
  role: string;
}
interface RoomAssignment {
  id: string;
  title: string;
  detail: string | null;
  ventureId: string | null;
  reportId: string | null;
  assigneeId: string | null;
  status: string;
  dueAt: string | null;
  resolutionNote: string | null;
  createdAt?: string;
}
interface RoomDetail {
  id: string;
  name: string;
  description: string | null;
  myRole: string;
  members: RoomMember[];
  collection: Array<{ venture: { id: string; name: string; slug: string }; addedAt: string }>;
  messages: Array<{ id: string; body: string; author: string; createdAt: string }>;
  assignments: RoomAssignment[];
}

const ASSIGNMENT_TONE: Record<string, BadgeTone> = {
  OPEN: "neutral",
  IN_PROGRESS: "info",
  SUBMITTED: "warning",
  APPROVED: "success",
  CHANGES_REQUESTED: "danger",
};

const MEMBER_ROLES = [
  { value: "MEMBER", label: "Member" },
  { value: "REVIEWER", label: "Reviewer" },
  { value: "VIEWER", label: "Viewer" },
];

export function ResearchRoomsView({ account }: { account: AccountState }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [message, setMessage] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("MEMBER");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDetail, setTaskDetail] = useState("");
  const [taskAssignee, setTaskAssignee] = useState("");
  const [taskDue, setTaskDue] = useState("");
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [ventureToAdd, setVentureToAdd] = useState("");
  const [roomName, setRoomName] = useState("");
  const [archiveOpen, setArchiveOpen] = useState(false);

  const rooms = useQuery({ queryKey: ["rooms"], queryFn: () => api.get<RoomSummary[]>("/api/v1/rooms") });
  const ventures = useQuery({
    queryKey: ["ventures", "all"],
    queryFn: () => api.get<ListResponse>("/api/v1/ventures?limit=60"),
  });
  const isUpgradeRequired =
    rooms.isError && rooms.error instanceof ApiClientError && (rooms.error.code === "PAYMENT_REQUIRED" || rooms.error.status === 402);
  const detail = useQuery({
    queryKey: ["room", selected],
    queryFn: () => api.get<RoomDetail>(`/api/v1/rooms/${selected}`),
    enabled: !!selected,
  });
  const myRole = detail.data?.myRole ?? "";
  const canPost = ["OWNER", "REVIEWER", "MEMBER"].includes(myRole);
  const canReview = ["OWNER", "REVIEWER"].includes(myRole);
  const canManageCollection = canReview;
  const canManageRoom = myRole === "OWNER";
  const canAddMembers = myRole === "OWNER";

  useEffect(() => {
    if (detail.data) setRoomName(detail.data.name);
  }, [detail.data?.id, detail.data?.name]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["rooms"] });
    if (selected) void qc.invalidateQueries({ queryKey: ["room", selected] });
  };

  const createRoom = useMutation({
    mutationFn: () => api.post<{ id: string }>("/api/v1/rooms", { name: newName }),
    onSuccess: (data) => {
      setNewName("");
      setSelected(data.id);
      invalidate();
      toast.success("Research room created");
    },
    onError: (e) => toast.apiError("Room not created", e),
  });

  const renameRoom = useMutation({
    mutationFn: () => api.patch(`/api/v1/rooms/${selected}`, { name: roomName.trim() }),
    onSuccess: () => {
      invalidate();
      toast.success("Room renamed");
    },
    onError: (e) => toast.apiError("Room not renamed", e),
  });

  const archiveRoom = useMutation({
    mutationFn: () => api.del(`/api/v1/rooms/${selected}`),
    onSuccess: () => {
      setArchiveOpen(false);
      setSelected(null);
      void qc.invalidateQueries({ queryKey: ["rooms"] });
      toast.success("Room archived");
    },
    onError: (e) => toast.apiError("Room not archived", e),
  });

  const postMessage = useMutation({
    mutationFn: () => api.post(`/api/v1/rooms/${selected}/activity`, { kind: "MESSAGE", body: message }),
    onSuccess: () => {
      setMessage("");
      invalidate();
    },
    onError: (e) => toast.apiError("Message not sent", e),
  });

  const invite = useMutation({
    mutationFn: () => api.post(`/api/v1/rooms/${selected}/members`, { email: inviteEmail.trim(), role: inviteRole }),
    onSuccess: () => {
      setInviteEmail("");
      invalidate();
      toast.success("Member added");
    },
    onError: (e) => toast.apiError("Member not added", e),
  });

  const removeMember = useMutation({
    mutationFn: (userId: string) => api.del(`/api/v1/rooms/${selected}/members?userId=${encodeURIComponent(userId)}`),
    onSuccess: (data, userId) => {
      invalidate();
      if (userId === account.userId) {
        setSelected(null);
        toast.success("You left the room");
      } else {
        toast.success("Member removed");
      }
    },
    onError: (e) => toast.apiError("Member not removed", e),
  });

  const createTask = useMutation({
    mutationFn: () => {
      const due = taskDue ? new Date(`${taskDue}T23:59:59`).toISOString() : undefined;
      return api.post(`/api/v1/rooms/${selected}/assignments`, {
        title: taskTitle.trim(),
        detail: taskDetail.trim() || undefined,
        assigneeId: taskAssignee || undefined,
        dueAt: due,
      });
    },
    onSuccess: () => {
      setTaskTitle("");
      setTaskDetail("");
      setTaskAssignee("");
      setTaskDue("");
      invalidate();
      toast.success("Assignment created");
    },
    onError: (e) => toast.apiError("Assignment not created", e),
  });

  const addVenture = useMutation({
    mutationFn: () => api.post(`/api/v1/rooms/${selected}/activity`, { kind: "VENTURE", ventureId: ventureToAdd }),
    onSuccess: () => {
      setVentureToAdd("");
      invalidate();
      toast.success("Venture added to the room collection");
    },
    onError: (e) => toast.apiError("Venture not added", e),
  });

  const removeVenture = useMutation({
    mutationFn: (ventureId: string) => api.del(`/api/v1/rooms/${selected}/activity?ventureId=${encodeURIComponent(ventureId)}`),
    onSuccess: () => invalidate(),
    onError: (e) => toast.apiError("Venture not removed", e),
  });

  const moveTask = useMutation({
    mutationFn: (payload: { id: string; status: string; resolutionNote?: string }) => api.patch(`/api/v1/rooms/${selected}/assignments`, payload),
    onSuccess: (_data, vars) => {
      setReviewNotes((prev) => {
        const next = { ...prev };
        delete next[vars.id];
        return next;
      });
      invalidate();
    },
    onError: (e) => toast.apiError("Assignment not updated", e),
  });

  const memberName = (userId: string | null) => {
    if (!userId) return "Unassigned";
    const m = detail.data?.members.find((x) => x.userId === userId);
    return m?.name ?? m?.email ?? "member";
  };

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <header>
        <h1 className="fs-brand text-xl font-bold text-ink">Research rooms</h1>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          Team collaboration spaces: shared venture collections, discussion and review assignments. Only room members
          can read a room's contents.
        </p>
      </header>

      {isUpgradeRequired ? (
        <Card>
          <CardContent className="flex flex-col items-start gap-3">
            <div className="text-sm font-semibold text-ink">Research rooms require the Team plan</div>
            <p className="text-xs leading-relaxed text-ink-muted">
              {rooms.error instanceof Error ? rooms.error.message : "Upgrade your plan to create private team research rooms."}
            </p>
            <Button asChild size="sm">
              <a href="/settings">View plans &amp; upgrade</a>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <SectionShell title="Your rooms" glyph="research" id="fs-rooms">
          <div className="mb-3 flex flex-wrap gap-2">
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New room name" aria-label="New room name" maxLength={120} className="max-w-xs" />
            <Button size="sm" disabled={newName.trim().length < 2} loading={createRoom.isPending} onClick={() => createRoom.mutate()}>
              Create room
            </Button>
          </div>
          {rooms.isLoading && <LoadingState rows={2} label="Rooms loading" />}
          {rooms.isError && <ErrorState title="Rooms unavailable" message={(rooms.error as Error).message} onRetry={() => rooms.refetch()} />}
          {rooms.data && rooms.data.length === 0 && <EmptyState title="No rooms yet" description="Create one above to start collaborating." />}
          <div className="flex flex-col gap-2">
            {rooms.data?.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSelected(r.id)}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--fs-border)] bg-surface-2 p-3 text-left hover:border-[var(--fs-accent)]"
                aria-pressed={selected === r.id}
              >
                <div>
                  <div className="text-sm text-ink">{r.name}</div>
                  <div className="fs-data text-2xs text-ink-faint">
                    {r.counts.members} members · {r.counts.collection} ventures · {r.counts.messages} messages · {r.counts.assignments} assignments
                  </div>
                </div>
                {r.myRole && <Badge tone="neutral">{r.myRole.toLowerCase()}</Badge>}
              </button>
            ))}
          </div>
        </SectionShell>
      )}

      {selected && !isUpgradeRequired && (
        <SectionShell title={detail.data?.name ?? "Room"} glyph="evidence" id="fs-room-detail" state={detail.isLoading ? "loading" : undefined}>
          {detail.isError && <ErrorState title="Room unavailable" message={(detail.error as Error).message} onRetry={() => detail.refetch()} />}
          {detail.data && (
            <div className="grid gap-3 lg:grid-cols-2">
              <Card className="lg:col-span-2">
                <CardContent className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    {canManageRoom ? (
                      <>
                        <Field id="room-name" label="Room name" className="min-w-56 flex-1">
                          {(props) => <Input {...props} value={roomName} onChange={(e) => setRoomName(e.target.value)} maxLength={120} />}
                        </Field>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            disabled={roomName.trim().length < 2 || roomName.trim() === detail.data.name}
                            loading={renameRoom.isPending}
                            onClick={() => renameRoom.mutate()}
                          >
                            Save
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setArchiveOpen(true)}>
                            Archive room
                          </Button>
                        </div>
                      </>
                    ) : (
                      <div className="text-sm font-semibold text-ink">{detail.data.name}</div>
                    )}
                  </div>
                </CardContent>
              </Card>

              <Card className="lg:col-span-2">
                <CardContent className="flex flex-col gap-3">
                  <div className="text-sm font-semibold text-ink">Discussion</div>
                  <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
                    {detail.data.messages.length === 0 && <p className="text-xs text-ink-muted">No messages yet.</p>}
                    {detail.data.messages.map((m) => (
                      <div key={m.id} className="rounded-md border border-[var(--fs-border)] p-2">
                        <div className="fs-data text-2xs text-ink-faint">{m.author} · {new Date(m.createdAt).toLocaleString()}</div>
                        <p className="mt-1 whitespace-pre-wrap text-xs text-ink">{m.body}</p>
                      </div>
                    ))}
                  </div>
                  {canPost ? (
                    <div className="flex gap-2">
                      <Input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Message the room" aria-label="Message" maxLength={4000} />
                      <Button size="sm" disabled={!message.trim()} loading={postMessage.isPending} onClick={() => postMessage.mutate()}>
                        Send
                      </Button>
                    </div>
                  ) : (
                    <p className="text-xs text-ink-muted">Viewers can read the room but cannot post messages.</p>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardContent className="flex flex-col gap-3">
                  <div className="text-sm font-semibold text-ink">Members</div>
                  <ul className="flex flex-col gap-1.5">
                    {detail.data.members.map((m) => {
                      const isSelf = m.userId === account.userId;
                      const canRemove = isSelf || canManageRoom;
                      return (
                        <li key={m.userId} className="flex items-center justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate text-ink">{m.name ?? m.email}</span>
                          <div className="flex items-center gap-1.5">
                            <Badge tone="neutral">{m.role.toLowerCase()}</Badge>
                            {canRemove && (
                              <Button
                                size="sm"
                                variant="ghost"
                                loading={removeMember.isPending && removeMember.variables === m.userId}
                                onClick={() => removeMember.mutate(m.userId)}
                              >
                                {isSelf ? "Leave" : "Remove"}
                              </Button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {canAddMembers ? (
                    <div className="flex flex-wrap items-end gap-2">
                      <Field id="room-invite-email" label="Add workspace member" className="min-w-44 flex-1">
                        {(props) => <Input {...props} value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="member@example.com" type="email" />}
                      </Field>
                      <Select
                        size="sm"
                        aria-label="Room role"
                        value={inviteRole}
                        onValueChange={setInviteRole}
                        options={MEMBER_ROLES}
                        className="w-32"
                      />
                      <Button size="sm" variant="outline" disabled={!inviteEmail.trim()} loading={invite.isPending} onClick={() => invite.mutate()}>
                        Add
                      </Button>
                    </div>
                  ) : null}
                </CardContent>
              </Card>

              <Card>
                <CardContent className="flex flex-col gap-3">
                  <div className="text-sm font-semibold text-ink">Venture collection</div>
                  {detail.data.collection.length === 0 && <p className="text-xs text-ink-muted">Nothing collected yet.</p>}
                  <ul className="flex flex-col gap-1.5">
                    {detail.data.collection.map((c) => (
                      <li key={c.venture.id} className="flex items-center justify-between gap-2 text-xs text-ink">
                        <span>
                          {c.venture.name} <span className="fs-data text-2xs text-ink-faint">/{c.venture.slug}</span>
                        </span>
                        {canManageCollection && (
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={removeVenture.isPending && removeVenture.variables === c.venture.id}
                            onClick={() => removeVenture.mutate(c.venture.id)}
                          >
                            Remove
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {canManageCollection && (
                    <div className="flex gap-2">
                      <Select
                        value={ventureToAdd}
                        onValueChange={setVentureToAdd}
                        options={(ventures.data?.items ?? []).map((v) => ({ value: v.id, label: v.name }))}
                        placeholder={ventures.isLoading ? "Loading ventures…" : "Add a visible venture"}
                        aria-label="Add a venture to the room collection"
                      />
                      <Button size="sm" variant="outline" disabled={!ventureToAdd} loading={addVenture.isPending} onClick={() => addVenture.mutate()}>
                        Add
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card className="lg:col-span-2">
                <CardContent className="flex flex-col gap-3">
                  <div className="text-sm font-semibold text-ink">Assignments &amp; approvals</div>
                  {detail.data.assignments.length === 0 && <p className="text-xs text-ink-muted">No assignments yet.</p>}
                  <ul className="flex flex-col gap-2">
                    {detail.data.assignments.map((a) => {
                      const canProgress = a.assigneeId === account.userId || canReview;
                      return (
                        <li key={a.id} className="flex flex-col gap-2 rounded-md border border-[var(--fs-border)] p-2.5">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-ink">{a.title}</div>
                              {a.detail && <p className="mt-0.5 whitespace-pre-wrap text-2xs text-ink-muted">{a.detail}</p>}
                              <div className="fs-data mt-1 flex flex-wrap gap-2 text-2xs text-ink-faint">
                                <span>Assignee: {memberName(a.assigneeId)}</span>
                                {a.dueAt && <span>Due: {new Date(a.dueAt).toLocaleDateString()}</span>}
                                {a.resolutionNote && <span>Note: {a.resolutionNote}</span>}
                              </div>
                            </div>
                            <Badge tone={ASSIGNMENT_TONE[a.status] ?? "neutral"} dot>{a.status.replace("_", " ").toLowerCase()}</Badge>
                          </div>
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            {a.status === "OPEN" && canProgress && <Button size="sm" variant="outline" onClick={() => moveTask.mutate({ id: a.id, status: "IN_PROGRESS" })}>Start</Button>}
                            {a.status === "IN_PROGRESS" && canProgress && <Button size="sm" variant="outline" onClick={() => moveTask.mutate({ id: a.id, status: "SUBMITTED" })}>Submit</Button>}
                            {a.status === "SUBMITTED" && canReview && (
                              <>
                                <Input
                                  value={reviewNotes[a.id] ?? ""}
                                  onChange={(e) => setReviewNotes((prev) => ({ ...prev, [a.id]: e.target.value }))}
                                  placeholder="Review note (optional)"
                                  aria-label={`Review note for ${a.title}`}
                                  maxLength={2000}
                                  className="max-w-sm"
                                />
                                <Button size="sm" variant="outline" loading={moveTask.isPending && moveTask.variables?.id === a.id} onClick={() => moveTask.mutate({ id: a.id, status: "APPROVED", resolutionNote: reviewNotes[a.id]?.trim() || undefined })}>Approve</Button>
                                <Button size="sm" variant="outline" disabled={!(reviewNotes[a.id]?.trim())} onClick={() => moveTask.mutate({ id: a.id, status: "CHANGES_REQUESTED", resolutionNote: reviewNotes[a.id]?.trim() })}>Request changes</Button>
                              </>
                            )}
                            {a.status === "CHANGES_REQUESTED" && canProgress && (
                              <Button size="sm" variant="outline" onClick={() => moveTask.mutate({ id: a.id, status: "IN_PROGRESS" })}>Resume</Button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {canReview && (
                    <div className="flex flex-col gap-2 border-t border-[var(--fs-border)] pt-3">
                      <div className="fs-label">New assignment</div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <Field id="room-task-title" label="Title">
                          {(props) => <Input {...props} value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="Review token economics" maxLength={200} />}
                        </Field>
                        <Field id="room-task-assignee" label="Assignee">
                          {(props) => (
                            <Select
                              {...props}
                              value={taskAssignee}
                              onValueChange={setTaskAssignee}
                              options={detail.data.members.map((m) => ({ value: m.userId, label: m.name ?? m.email }))}
                              placeholder="Unassigned"
                            />
                          )}
                        </Field>
                      </div>
                      <Field id="room-task-detail" label="Detail (optional)">
                        {(props) => <Input {...props} value={taskDetail} onChange={(e) => setTaskDetail(e.target.value)} placeholder="Scope, questions, or deliverables" maxLength={4000} />}
                      </Field>
                      <div className="flex flex-wrap items-end gap-2">
                        <Field id="room-task-due" label="Due date (optional)">
                          {(props) => <Input {...props} type="date" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} className="w-40" />}
                        </Field>
                        <Button size="sm" disabled={taskTitle.trim().length < 2} loading={createTask.isPending} onClick={() => createTask.mutate()}>
                          Assign
                        </Button>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
          <Dialog open={archiveOpen} onOpenChange={(open) => !open && !archiveRoom.isPending && setArchiveOpen(false)}>
            <DialogContent
              title="Archive this room?"
              description="The room closes for its members. History is preserved; this cannot be undone from the interface."
              busy={archiveRoom.isPending}
            >
              <DialogFooter className="-mx-5 -mb-4 mt-4">
                <Button size="sm" variant="outline" disabled={archiveRoom.isPending} onClick={() => setArchiveOpen(false)}>
                  Cancel
                </Button>
                <Button size="sm" variant="destructive" loading={archiveRoom.isPending} loadingLabel="Archiving" onClick={() => archiveRoom.mutate()}>
                  Archive room
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </SectionShell>
      )}
    </div>
  );
}
