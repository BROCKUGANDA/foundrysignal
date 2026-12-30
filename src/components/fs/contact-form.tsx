"use client";

import React from "react";
import { Button, Card, Field, Input, Select, Textarea, toast } from "@/components/fs";
import { api, ApiClientError } from "@/lib/client/api";

const TOPICS = [
  { value: "GENERAL", label: "Research & product" },
  { value: "ENTERPRISE", label: "Enterprise & API" },
  { value: "BILLING", label: "Billing & subscriptions" },
  { value: "SECURITY", label: "Security disclosure" },
  { value: "ISSUER", label: "Issuer / founder correction" },
];

/** Client contact/enterprise inquiry form. Reads ?subject= for pricing CTA prefills. */
export function ContactForm() {
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [topic, setTopic] = React.useState("GENERAL");
  const [subject, setSubject] = React.useState("");
  const [message, setMessage] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const q = params.get("subject");
    if (q) {
      setSubject(q.slice(0, 180));
      if (/enterprise/i.test(q)) setTopic("ENTERPRISE");
      if (/security/i.test(q)) setTopic("SECURITY");
      if (/billing|payment|subscription/i.test(q)) setTopic("BILLING");
      if (/issuer|founder|correction/i.test(q)) setTopic("ISSUER");
    }
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (message.trim().length < 10) {
      setError("Please include at least a sentence describing your question.");
      return;
    }
    setBusy(true);
    try {
      await api.post("/api/v1/contact", { name, email, topic, subject, message });
      setSent(true);
      setMessage("");
      setSubject("");
      toast.success("Message sent — we will reply by email");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Message could not be sent. Try again or email us directly.");
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <Card className="p-5">
        <div className="text-sm font-semibold text-ink">Thanks — your message is on its way.</div>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          We reply by email. For security disclosures, please also use the security mailbox on this page.
        </p>
        <div className="mt-3">
          <Button size="sm" variant="outline" onClick={() => setSent(false)}>
            Send another message
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-5">
      <h2 className="fs-label">Send us a message</h2>
      <p className="mt-1 text-xs leading-relaxed text-ink-muted">
        Research questions, Enterprise/API planning, billing or issuer corrections. You can also email one of the
        mailboxes above directly.
      </p>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-3" noValidate>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="contact-name" label="Name" required>
            {(props) => <Input {...props} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" />}
          </Field>
          <Field id="contact-email" label="Email" required>
            {(props) => <Input {...props} type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} autoComplete="email" />}
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="contact-topic" label="Topic">
            {(props) => <Select {...props} value={topic} onValueChange={setTopic} options={TOPICS} />}
          </Field>
          <Field id="contact-subject" label="Subject">
            {(props) => <Input {...props} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={180} />}
          </Field>
        </div>
        <Field id="contact-message" label="Message" required hint="At least 10 characters. Do not include secrets or API keys.">
          {(props) => (
            <Textarea
              {...props}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={4000}
              showCount
              rows={5}
            />
          )}
        </Field>
        {error && (
          <p role="alert" className="rounded-md border border-[var(--fs-danger-border)] bg-[var(--fs-danger-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--fs-danger-fg)]">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="sm" loading={busy} loadingLabel="Sending" disabled={!name.trim() || !email.trim() || message.trim().length < 10}>
            Send message
          </Button>
          <span className="text-2xs text-ink-faint">We use your details only to reply.</span>
        </div>
      </form>
    </Card>
  );
}
