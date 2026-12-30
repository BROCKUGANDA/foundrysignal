"use client";

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  CopyLinkButton,
  Dialog,
  DialogContent,
  DialogFooter,
  Field,
  Select,
  timeAgo,
  toast,
} from "@/components/fs";
import { api } from "@/lib/client/api";

interface ShareRow {
  id: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  viewCount: number;
  lastViewedAt: string | null;
  active: boolean;
}

interface CreatedShare {
  id: string;
  token: string;
  path: string;
  expiresAt: string | null;
  note: string;
}

const EXPIRY_OPTIONS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];

export function ReportShareDialog({ reportId }: { reportId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [expiry, setExpiry] = useState("30");
  const [created, setCreated] = useState<CreatedShare | null>(null);

  const shares = useQuery({
    queryKey: ["report-shares", reportId],
    queryFn: () => api.get<ShareRow[]>(`/api/v1/reports/${reportId}/share`),
    enabled: open,
  });

  const create = useMutation({
    mutationFn: () =>
      api.post<CreatedShare>(`/api/v1/reports/${reportId}/share`, { expiresInDays: Number(expiry) }),
    onSuccess: (data) => {
      setCreated(data);
      qc.invalidateQueries({ queryKey: ["report-shares", reportId] });
      toast.success("Public share link created");
    },
    onError: (e) => toast.apiError("Share link not created", e),
  });

  const revoke = useMutation({
    mutationFn: (shareId: string) => api.del(`/api/v1/reports/${reportId}/share`, { shareId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["report-shares", reportId] });
      toast.success("Share link revoked");
    },
    onError: (e) => toast.apiError("Share link not revoked", e),
  });

  const close = (next: boolean) => {
    if (!next) {
      setOpen(false);
      setCreated(null);
    } else {
      setOpen(true);
    }
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Share link
      </Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent
          title="Share this report"
          description="Creates a read-only public link to this report. Internal workspace, user and evidence ids are omitted. Revoke at any time."
        >
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[150px] flex-1">
                <Field id="share-expiry" label="Link lifetime">
                  {(props) => (
                    <Select {...props} value={expiry} onValueChange={setExpiry} options={EXPIRY_OPTIONS} />
                  )}
                </Field>
              </div>
              <Button
                size="sm"
                loading={create.isPending}
                loadingLabel="Creating share link"
                onClick={() => create.mutate()}
              >
                Create link
              </Button>
            </div>

            {created && (
              <div className="flex flex-col gap-2 rounded-md border border-[var(--fs-accent-border)] bg-[var(--fs-accent-subtle)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge tone="success" dot>
                    New link ready
                  </Badge>
                  <CopyLinkButton
                    path={created.path}
                    label="Copy public link"
                    successMessage="Public link copied"
                    size="sm"
                    variant="outline"
                    showLabel
                  />
                </div>
                <code className="fs-data break-all text-2xs text-ink">{created.path}</code>
                <p className="text-2xs leading-relaxed text-ink-muted">{created.note}</p>
              </div>
            )}

            <div>
              <div className="fs-label mb-2">Existing share links</div>
              {shares.isLoading && <p className="text-2xs text-ink-faint">Loading share links…</p>}
              {shares.isError && (
                <p className="text-2xs text-[var(--fs-danger-fg)]">
                  {(shares.error as Error).message || "Could not load share links."}
                </p>
              )}
              {shares.data && shares.data.length === 0 && (
                <p className="text-2xs text-ink-faint">No public links have been created for this report.</p>
              )}
              {shares.data && shares.data.length > 0 && (
                <ul className="flex flex-col divide-y divide-[var(--fs-border)] rounded-md border border-[var(--fs-border)]">
                  {shares.data.map((s) => (
                    <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-2xs">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Badge tone={s.active ? "success" : "neutral"} size="sm" dot>
                            {s.active ? "ACTIVE" : s.revokedAt ? "REVOKED" : "EXPIRED"}
                          </Badge>
                          <span className="fs-data text-ink-faint">{s.viewCount} view{s.viewCount === 1 ? "" : "s"}</span>
                        </div>
                        <div className="mt-1 text-ink-faint">
                          created {timeAgo(s.createdAt)}
                          {s.expiresAt ? ` · expires ${new Date(s.expiresAt).toLocaleDateString()}` : ""}
                        </div>
                      </div>
                      {!s.revokedAt && (
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={revoke.isPending && revoke.variables === s.id}
                          onClick={() => revoke.mutate(s.id)}
                        >
                          Revoke
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <DialogFooter className="-mx-5 -mb-4 mt-4">
            <Button variant="ghost" size="sm" onClick={() => close(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
