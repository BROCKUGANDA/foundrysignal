"use client";

// Issuer portal (spec 5R): founders apply to represent a venture, then submit
// profile updates, corrections and responses to open disputes. Every change is
// reviewed by a moderator before it touches venture records.

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  CardContent,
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
import { api } from "@/lib/client/api";

interface IssuerSubmission {
  id: string;
  kind: string;
  fields: Record<string, unknown>;
  message: string | null;
  disputeId: string | null;
  status: string;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

interface OpenDispute {
  id: string;
  statement: string;
  kind: string;
  createdAt: string;
}

interface IssuerApplication {
  id: string;
  venture: { id: string; name: string | null; slug: string | null };
  role: string | null;
  justification: string;
  proofUrl: string | null;
  status: string;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
  openDisputes: OpenDispute[];
  submissions: IssuerSubmission[];
}

interface VentureOption {
  id: string;
  name: string;
  slug: string;
}

const STATUS_TONE: Record<string, BadgeTone> = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "danger",
  REVOKED: "neutral",
  WITHDRAWN: "neutral",
};

const UPDATE_KINDS = [
  { value: "PROFILE_UPDATE", label: "Profile update" },
  { value: "CORRECTION", label: "Correction" },
];

const CATEGORY_OPTIONS = ["DEFI", "INFRA", "DEVTOOLS", "PAYMENTS", "CONSUMER", "GAMING", "RWA", "OTHER"].map((v) => ({ value: v, label: v }));

export function IssuerPortalView() {
  const qc = useQueryClient();
  const [ventureId, setVentureId] = useState("");
  const [role, setRole] = useState("");
  const [justification, setJustification] = useState("");
  const [proofUrl, setProofUrl] = useState("");

  // Field editor state for the selected application
  const [activeApp, setActiveApp] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editTagline, setEditTagline] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editWebsite, setEditWebsite] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [editLogoUrl, setEditLogoUrl] = useState("");
  const [editKind, setEditKind] = useState("PROFILE_UPDATE");
  const [editMessage, setEditMessage] = useState("");
  const [responseDispute, setResponseDispute] = useState("");
  const [responseText, setResponseText] = useState("");

  const applications = useQuery({ queryKey: ["issuer-applications"], queryFn: () => api.get<IssuerApplication[]>("/api/v1/issuer/applications") });
  const ventures = useQuery({
    queryKey: ["my-ventures"],
    queryFn: () => api.get<{ items: VentureOption[] }>("/api/v1/ventures?limit=60").then((r) => r.items),
  });

  const apply = useMutation({
    mutationFn: () => api.post("/api/v1/issuer/applications", { ventureId, role: role || undefined, justification, proofUrl: proofUrl || undefined }),
    onSuccess: () => {
      toast.success("Application submitted for review");
      setJustification("");
      setProofUrl("");
      void qc.invalidateQueries({ queryKey: ["issuer-applications"] });
    },
    onError: (e) => toast.apiError("Application not submitted", e),
  });

  const submit = useMutation({
    mutationFn: (payload: { appId: string; body: Record<string, unknown> }) => api.post(`/api/v1/issuer/applications/${payload.appId}/submissions`, payload.body),
    onSuccess: () => {
      toast.success("Submission queued for review");
      setEditName(""); setEditTagline(""); setEditDescription(""); setEditWebsite(""); setEditCategory(""); setEditLogoUrl(""); setEditKind("PROFILE_UPDATE"); setEditMessage("");
      setResponseDispute(""); setResponseText("");
      void qc.invalidateQueries({ queryKey: ["issuer-applications"] });
    },
    onError: (e) => toast.apiError("Submission not accepted", e),
  });

  const withdraw = useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/issuer/applications/${id}`),
    onSuccess: () => {
      toast.success("Application withdrawn");
      void qc.invalidateQueries({ queryKey: ["issuer-applications"] });
    },
    onError: (e) => toast.apiError("Application not withdrawn", e),
  });

  const ventureOptions = (ventures.data ?? []).map((v) => ({ value: v.id, label: v.name }));

  const profileFields = () => {
    const fields: Record<string, string> = {};
    if (editName) fields.name = editName;
    if (editTagline) fields.tagline = editTagline;
    if (editDescription) fields.description = editDescription;
    if (editWebsite) fields.website = editWebsite;
    if (editCategory) fields.category = editCategory;
    if (editLogoUrl) fields.logoUrl = editLogoUrl;
    return fields;
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <header>
        <h1 className="fs-brand text-xl font-bold text-ink">Issuer portal</h1>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          Represent your project: submit official links and details, correct outdated records and answer research
          disputes. Submissions are reviewed before they change anything, and issuer-provided information is always
          labelled separately from independent evidence.
        </p>
      </header>

      <SectionShell title="Apply to represent a venture" glyph="attestation" id="fs-issuer-apply">
        <Card>
          <CardContent className="flex flex-col gap-3">
            <Field id="issuer-venture" label="Venture">
              {(props) => <Select {...props} options={ventureOptions} value={ventureId} onValueChange={setVentureId} placeholder="Select a venture" />}
            </Field>
            <Field id="issuer-role" label="Your role (optional)">
              {(props) => <Input {...props} value={role} onChange={(e) => setRole(e.target.value)} placeholder="CEO, CTO, Head of Ecosystem…" maxLength={80} />}
            </Field>
            <Field id="issuer-justification" label="Why do you represent this venture?" hint="At least a sentence: your relationship and how it can be checked.">
              {(props) => <Input {...props} value={justification} onChange={(e) => setJustification(e.target.value)} maxLength={2000} />}
            </Field>
            <Field id="issuer-proof" label="Proof link (optional)" hint="Official team page, company domain, signed message…">
              {(props) => <Input {...props} value={proofUrl} onChange={(e) => setProofUrl(e.target.value)} placeholder="https://" />}
            </Field>
            <div>
              <Button size="sm" disabled={!ventureId || justification.trim().length < 20} loading={apply.isPending} onClick={() => apply.mutate()}>
                Submit application
              </Button>
            </div>
          </CardContent>
        </Card>
      </SectionShell>

      <SectionShell title="My applications" glyph="venture" id="fs-issuer-apps">
        {applications.isLoading && <LoadingState rows={2} label="Applications loading" />}
        {applications.isError && <ErrorState title="Applications unavailable" message={(applications.error as Error).message} onRetry={() => applications.refetch()} />}
        {applications.data && applications.data.length === 0 && (
          <EmptyState title="No applications yet" description="Apply above to start representing a venture." />
        )}
        <div className="flex flex-col gap-3">
          {applications.data?.map((app) => (
            <Card key={app.id}>
              <CardContent className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm text-ink">
                    {app.venture.name ?? "Unknown venture"}{" "}
                    {app.venture.slug && <span className="fs-data text-2xs text-ink-faint">/{app.venture.slug}</span>}
                  </div>
                  <Badge tone={STATUS_TONE[app.status] ?? "neutral"} dot>{app.status.toLowerCase()}</Badge>
                </div>
                {app.reviewNote && <p className="text-2xs text-ink-muted">Reviewer: {app.reviewNote}</p>}
                {app.status === "PENDING" && (
                  <div>
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={withdraw.isPending && withdraw.variables === app.id}
                      onClick={() => withdraw.mutate(app.id)}
                    >
                      Withdraw application
                    </Button>
                  </div>
                )}

                {app.status === "APPROVED" && (
                  <div className="flex flex-col gap-3 border-t border-[var(--fs-border)] pt-3">
                    <Button size="sm" variant="outline" onClick={() => setActiveApp(activeApp === app.id ? null : app.id)}>
                      {activeApp === app.id ? "Close editor" : "Propose an update"}
                    </Button>
                    {activeApp === app.id && (
                      <div className="flex flex-col gap-3">
                        <div className="grid gap-2 sm:grid-cols-2">
                          <Select options={UPDATE_KINDS} value={editKind} onValueChange={setEditKind} aria-label="Update kind" />
                          <Input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="New name" aria-label="New name" maxLength={120} />
                          <Input value={editTagline} onChange={(e) => setEditTagline(e.target.value)} placeholder="Tagline" aria-label="Tagline" maxLength={200} />
                          <Input value={editWebsite} onChange={(e) => setEditWebsite(e.target.value)} placeholder="https://official-site" aria-label="Website" />
                          <Input value={editLogoUrl} onChange={(e) => setEditLogoUrl(e.target.value)} placeholder="https://official-site/logo.png" aria-label="Logo URL" />
                          <Select options={CATEGORY_OPTIONS} value={editCategory} onValueChange={setEditCategory} placeholder="Category" aria-label="Category" />
                        </div>
                        <Input value={editDescription} onChange={(e) => setEditDescription(e.target.value)} placeholder="Description" aria-label="Description" maxLength={2000} />
                        <Input value={editMessage} onChange={(e) => setEditMessage(e.target.value)} placeholder="Context for the reviewer (optional)" aria-label="Context" maxLength={2000} />
                        <Button
                          size="sm"
                          disabled={Object.keys(profileFields()).length === 0}
                          loading={submit.isPending}
                          onClick={() => submit.mutate({ appId: app.id, body: { kind: editKind, fields: profileFields(), message: editMessage || undefined } })}
                        >
                          Submit for review
                        </Button>

                        <div className="flex flex-col gap-2 border-t border-[var(--fs-border)] pt-3">
                          <p className="text-2xs text-ink-muted">Respond to an open dispute on this venture.</p>
                          {app.openDisputes.length === 0 ? (
                            <p className="text-2xs text-ink-faint">No open disputes for this venture.</p>
                          ) : (
                            <div className="flex flex-wrap items-start gap-2">
                              <Select
                                value={responseDispute}
                                onValueChange={setResponseDispute}
                                options={app.openDisputes.map((d) => ({ value: d.id, label: `${d.kind}: ${d.statement.slice(0, 70)}` }))}
                                placeholder="Select an open dispute"
                                aria-label="Dispute"
                                className="max-w-xs"
                              />
                              <Input value={responseText} onChange={(e) => setResponseText(e.target.value)} placeholder="Your response" aria-label="Response" className="max-w-sm" maxLength={2000} />
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!responseDispute || !responseText.trim()}
                                loading={submit.isPending}
                                onClick={() => submit.mutate({ appId: app.id, body: { kind: "RESPONSE", disputeId: responseDispute, message: responseText.trim(), fields: {} } })}
                              >
                                Respond
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {app.submissions.length > 0 && (
                  <ul className="flex flex-col gap-1.5 border-t border-[var(--fs-border)] pt-3">
                    {app.submissions.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 text-2xs">
                        <span className="min-w-0 text-ink-muted">
                          {s.kind.replace("_", " ").toLowerCase()}
                          {Object.keys(s.fields).length > 0 && <span className="fs-data text-ink-faint"> · {Object.keys(s.fields).join(", ")}</span>}
                          {s.message && <span className="text-ink-faint"> · “{s.message.slice(0, 80)}”</span>}
                          {s.reviewNote && (
                            <span className="block text-ink-faint">
                              Reviewer{s.reviewedAt ? ` (${new Date(s.reviewedAt).toLocaleDateString()})` : ""}: {s.reviewNote}
                            </span>
                          )}
                        </span>
                        <Badge tone={STATUS_TONE[s.status] ?? "neutral"}>{s.status.toLowerCase()}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      </SectionShell>
    </div>
  );
}
