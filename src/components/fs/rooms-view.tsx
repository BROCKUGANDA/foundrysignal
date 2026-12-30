"use client";

// Research rooms (spec 5Q): team collaboration spaces with a shared venture
// collection, discussion and report assignments/approvals. Contents are
// membership-scoped server-side; this view only renders what the API returns.

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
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
interface RoomDetail {
  id: string;
  name: string;
  myRole: string;
  members: Array<{ userId: string; name: string | null; email: string; role: string }>;
  collection: Array<{ venture: { id: string; name: string; slug: string }; addedAt: string }>;
  messages: Array<{ id: string; body: string; author: string; createdAt: string }>;
  assignments: Array<{ id: string; title: string; status: string; assigneeId: string | null; resolutionNote: string | null }>;
}

const ASSIGNMENT_TONE: Record<string, BadgeTone> = {
  OPEN: "neutral",
  IN_PROGRESS: "info",
  SUBMITTED: "warning",
  APPROVED: "success",
  CHANGES_REQUESTED: "danger",
};

export function ResearchRoomsView({ account }: { account: AccountState }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [message, setMessage] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [ventureToAdd, setVentureToAdd] = useState("");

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
  const canAddMembers = myRole === "OWNER";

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

  const postMessage = useMutation({
    mutationFn: () => api.post(`/api/v1/rooms/${selected}/activity`, { kind: "MESSAGE", body: message }),
    onSuccess: () => {
      setMessage("");
      invalidate();
    },
    onError: (e) => toast.apiError("Message not sent", e),
  });

  const invite = useMutation({
    mutationFn: () => api.post(`/api/v1/rooms/${selected}/members`, { email: inviteEmail, role: "MEMBER" }),
    onSuccess: () => {
      setInviteEmail("");
      invalidate();
      toast.success("Member added");
    },
    onError: (e) => toast.apiError("Member not added", e),
  });

  const createTask = useMutation({
    mutationFn: () => api.post(`/api/v1/rooms/${selected}/assignments`, { title: taskTitle }),
    onSuccess: () => {
      setTaskTitle("");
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
    mutationFn: (payload: { id: string; status: string }) => api.patch(`/api/v1/rooms/${selected}/assignments`, payload),
    onSuccess: () => invalidate(),
    onError: (e) => toast.apiError("Assignment not updated", e),
  });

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
                  <div className="text-sm font-semibold text-ink">Discussion</div>
                  <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
                    {detail.data.messages.length === 0 && <p className="text-xs text-ink-muted">No messages yet.</p>}
                    {detail.data.messages.map((m) => (
                      <div key={m.id} className="rounded-md border border-[var(--fs-border)] p-2">
                        <div className="fs-data text-2xs text-ink-faint">{m.author} · {new Date(m.createdAt).toLocaleString()}</div>
                        <p className="mt-1 text-xs text-ink">{m.body}</p>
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
                    {detail.data.members.map((m) => (
                      <li key={m.userId} className="flex items-center justify-between text-xs">
                        <span className="text-ink">{m.name ?? m.email}</span>
                        <Badge tone="neutral">{m.role.toLowerCase()}</Badge>
                      </li>
                    ))}
                  </ul>
                  {canAddMembers ? (
                    <div className="flex gap-2">
                      <Input value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="Workspace member email" aria-label="Invite email" type="email" />
                      <Button size="sm" variant="outline" disabled={!inviteEmail} loading={invite.isPending} onClick={() => invite.mutate()}>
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
                        <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--fs-border)] p-2">
                          <div className="min-w-0">
                            <div className="text-xs text-ink">{a.title}</div>
                            {a.resolutionNote && <div className="text-2xs text-ink-muted">{a.resolutionNote}</div>}
                          </div>
                          <div className="flex items-center gap-2">
                            <Badge tone={ASSIGNMENT_TONE[a.status] ?? "neutral"} dot>{a.status.replace("_", " ").toLowerCase()}</Badge>
                            {a.status === "OPEN" && canProgress && <Button size="sm" variant="outline" onClick={() => moveTask.mutate({ id: a.id, status: "IN_PROGRESS" })}>Start</Button>}
                            {a.status === "IN_PROGRESS" && canProgress && <Button size="sm" variant="outline" onClick={() => moveTask.mutate({ id: a.id, status: "SUBMITTED" })}>Submit</Button>}
                            {a.status === "SUBMITTED" && canReview && (
                              <>
                                <Button size="sm" variant="outline" onClick={() => moveTask.mutate({ id: a.id, status: "APPROVED" })}>Approve</Button>
                                <Button size="sm" variant="outline" onClick={() => moveTask.mutate({ id: a.id, status: "CHANGES_REQUESTED" })}>Request changes</Button>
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
                  {canReview ? (
                    <div className="flex gap-2">
                      <Input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="New assignment title" aria-label="Assignment title" maxLength={200} />
                      <Button size="sm" disabled={taskTitle.trim().length < 2} loading={createTask.isPending} onClick={() => createTask.mutate()}>
                        Assign
                      </Button>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </div>
          )}
        </SectionShell>
      )}
    </div>
  );
}
