"use client";

// Blocking clickwrap for accounts that have not accepted the current Terms
// (external sign-up or a material Terms revision). Nothing else in the app
// renders until the current Terms are accepted; acceptance is version-stamped.

import React from "react";
import { useMutation } from "@tanstack/react-query";
import { Button, Card, CardContent, CardHeader, CardTitle, Checkbox, toast } from "@/components/fs";
import { api, type AccountState } from "@/lib/client/api";
import { TERMS_VERSION } from "@/lib/contracts/terms";

export function TermsConsent({ onAccepted }: { onAccepted: (next: AccountState) => void }) {
  const [checked, setChecked] = React.useState(false);
  const accept = useMutation({
    mutationFn: () => api.post<AccountState>("/api/v1/auth/accept-terms", { termsVersion: TERMS_VERSION }),
    onSuccess: (next) => {
      toast.success("Terms accepted");
      onAccepted(next);
    },
    onError: (e) => toast.apiError("Could not record acceptance", e),
  });
  const signOut = useMutation({
    mutationFn: () => api.post("/api/v1/auth/logout"),
    onSuccess: () => {
      if (typeof window !== "undefined") window.location.assign("/auth");
    },
    onError: (e) => toast.apiError("Could not sign out", e),
  });

  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-xl items-center px-4">
      <Card className="w-full">
        <CardHeader>
          <CardTitle>Before you continue</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm leading-relaxed text-ink-muted">
            We need your explicit acceptance of the current Terms of Service and Privacy Policy before you
            continue. This also applies after a material update to either document.
          </p>
          <label className="flex items-start gap-2 text-sm leading-relaxed text-ink">
            <Checkbox
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              aria-label="Accept the Terms of Service and Privacy Policy"
            />
            <span>
              I have read and accept the{" "}
              <a href="/terms" target="_blank" rel="noreferrer" className="underline underline-offset-2">
                Terms of Service
              </a>{" "}
              (version {TERMS_VERSION}) and the{" "}
              <a href="/privacy" target="_blank" rel="noreferrer" className="underline underline-offset-2">
                Privacy Policy
              </a>
              .
            </span>
          </label>
          <Button
            size="sm"
            disabled={!checked}
            loading={accept.isPending}
            onClick={() => accept.mutate()}
          >
            Accept and continue
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            loading={signOut.isPending}
            disabled={accept.isPending}
            onClick={() => signOut.mutate()}
          >
            Sign out
          </Button>
          <p className="text-2xs text-ink-faint">
            Acceptance is recorded with the version and timestamp. You can sign out and use a different account
            instead.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
