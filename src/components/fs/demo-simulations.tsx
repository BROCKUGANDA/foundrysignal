"use client";

// Simulated research sessions and trades. All actions go through the demo API
// shim, which mutates in-memory arrays only. No order is signed or broadcast,
// no job is queued, and no server process is involved. Permission gating is
// driven by the selected demo role so RBAC is visible in the UI.

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Field, Input, Select, toast } from "@/components/fs";
import { api } from "@/lib/client/api";
import type { DemoRole } from "@/lib/demo/roles";

type DemoSession = {
  id: string;
  label: string;
  question: string;
  status: string;
  startedAt: string;
  steps: string[];
};

type DemoTrade = {
  id: string;
  time: string;
  pair: string;
  side: string;
  amount: number;
  price: number;
  pnl: number;
  venue: string;
};

const VENTURES = [
  { value: "demo-v-helio", label: "Helio Grid" },
  { value: "demo-v-ledger", label: "Ledger Loom" },
  { value: "demo-v-aurora", label: "Aurora Pay" },
];

const PAIRS = [
  { value: "HELIO", label: "HELIO / USDC" },
  { value: "AUR", label: "AUR / USDC" },
  { value: "LL", label: "LL / USDC" },
];

export function DemoSimulations({ role }: { role: DemoRole }) {
  const qc = useQueryClient();
  const [question, setQuestion] = React.useState("Is the deployment coverage independently corroborated?");
  const [ventureId, setVentureId] = React.useState("demo-v-helio");
  const [pair, setPair] = React.useState("HELIO");
  const [side, setSide] = React.useState<"BUY" | "SELL">("BUY");
  const [amount, setAmount] = React.useState("250");

  const sessions = useQuery({
    queryKey: ["demo", "sessions"],
    queryFn: () => api.get<DemoSession[]>("/api/v1/demo/sessions"),
  });
  const trades = useQuery({
    queryKey: ["demo", "trades"],
    queryFn: () => api.get<DemoTrade[]>("/api/v1/demo/trades"),
  });

  const runSession = useMutation({
    mutationFn: () => api.post<DemoSession>("/api/v1/demo/sessions", { question, ventureId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["demo", "sessions"] });
      toast.success("Simulated session started — no live provider calls were made.");
    },
  });

  const placeTrade = useMutation({
    mutationFn: () =>
      api.post("/api/v1/trading/order-intents", {
        side,
        inputMint: "USDC",
        outputMint: pair,
        amount: Number(amount) || 0,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["demo", "trades"] });
      toast.success("Simulated trade recorded — no order was broadcast.");
    },
  });

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <header className="space-y-2">
        <div className="flex items-center gap-2">
          <h1 className="text-3xl font-semibold text-ink">Simulations</h1>
          <Badge tone="warning">Simulated only</Badge>
        </div>
        <p className="max-w-3xl text-ink-muted">
          Run research sessions and record trades exactly as the platform would present them — but entirely inside
          this tab. Nothing is written to the database, sent to a provider, signed by a wallet, or broadcast to a
          network. Available actions follow the permissions of <strong className="font-medium text-ink">{role.label}</strong>.
        </p>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Run a simulated research session</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Field id="demo-question" label="Question">
              {(props) => (
                <Input {...props} value={question} onChange={(e) => setQuestion(e.target.value)} />
              )}
            </Field>
            <Field id="demo-venture" label="Venture">
              {(props) => (
                <Select {...props} options={VENTURES} value={ventureId} onValueChange={setVentureId} />
              )}
            </Field>
            <Button
              onClick={() => runSession.mutate()}
              loading={runSession.isPending}
              loadingLabel="Starting session"
              disabled={!role.permissions.runSession}
            >
              Start session
            </Button>
            {!role.permissions.runSession && (
              <p className="text-2xs text-ink-faint">
                Requires an analyst, admin or owner workspace role. Your role can view sessions but cannot start them.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Record a simulated trade</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Field id="demo-pair" label="Pair">
              {(props) => <Select {...props} options={PAIRS} value={pair} onValueChange={setPair} />}
            </Field>
            <div className="flex gap-2">
              {(["BUY", "SELL"] as const).map((value) => (
                <Button
                  key={value}
                  variant={side === value ? "primary" : "outline"}
                  onClick={() => setSide(value)}
                  className="flex-1"
                >
                  {value}
                </Button>
              ))}
            </div>
            <Field id="demo-amount" label="Amount (USDC)">
              {(props) => (
                <Input {...props} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              )}
            </Field>
            <Button
              onClick={() => placeTrade.mutate()}
              loading={placeTrade.isPending}
              loadingLabel="Recording trade"
              disabled={!role.permissions.trade}
            >
              Record simulated trade
            </Button>
            {!role.permissions.trade && (
              <p className="text-2xs text-ink-faint">
                Requires an admin, owner or platform role. Trading execution is gated in the real product.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Simulated sessions</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {sessions.data?.length ? (
            sessions.data.map((session) => (
              <div key={session.id} className="flex flex-wrap items-center gap-2 border-b border-[var(--fs-border)] py-2 last:border-0">
                <Badge>{session.status}</Badge>
                <span className="text-sm text-ink">{session.label}</span>
                <span className="text-2xs text-ink-faint">{session.question}</span>
                <span className="fs-data ms-auto text-2xs text-ink-faint">{new Date(session.startedAt).toLocaleTimeString()}</span>
              </div>
            ))
          ) : (
            <p className="text-ink-muted">No simulated sessions yet.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Simulated trade blotter</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {trades.data?.length ? (
            trades.data.map((trade) => (
              <div key={trade.id} className="flex flex-wrap items-center gap-2 border-b border-[var(--fs-border)] py-2 text-sm last:border-0">
                <Badge tone={trade.side === "BUY" ? "success" : "danger"}>{trade.side}</Badge>
                <span className="text-ink">{trade.pair}</span>
                <span className="fs-data text-ink-muted">{trade.amount} @ {trade.price}</span>
                <span className={`fs-data ms-auto ${trade.pnl >= 0 ? "text-[var(--fs-success-fg)]" : "text-[var(--fs-danger-fg)]"}`}>
                  {trade.pnl >= 0 ? "+" : ""}{trade.pnl.toFixed(2)} USDC
                </span>
                <span className="text-2xs text-ink-faint">SIMULATED</span>
              </div>
            ))
          ) : (
            <p className="text-ink-muted">No simulated trades yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
