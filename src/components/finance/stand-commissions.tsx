"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableCell, TableHead, TableRow } from "@/components/ui/table";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { dateLabel, formatTotals, money, type CurrencyTotals } from "@/lib/finance/format";

/**
 * Agents' commission on SyncDev stand sales (Sync Dev 3.5): an agent's own on
 * My commission, and what is owed to every agent on SyncFinance's commissions
 * page. Both render nothing when the person cannot use SyncDev or has no rows.
 */

type Row = {
  _id: Id<"devAgentCommissions">;
  date: string;
  reference: string;
  development: string;
  standNumber: string;
  buyerName: string;
  saleId: Id<"finStands">;
  agentName: string;
  currency: string;
  base: number;
  agencyCommission: number;
  agentPct: number;
  amount: number;
  status: "pending" | "paid" | "reversed";
  // A negative row: the receipt behind commission already paid was reversed.
  takesBack: boolean;
  payoutNumber: string | null;
};

const STATUS: Record<Row["status"], { label: string; variant: BadgeProps["variant"] }> = {
  pending: { label: "To be paid", variant: "warning" },
  paid: { label: "Paid", variant: "success" },
  reversed: { label: "Reversed", variant: "neutral" },
};

/** The badge for a row: a take-back reads as one. */
function statusOf(r: Row): { label: string; variant: BadgeProps["variant"] } {
  if (r.takesBack) return r.status === "pending" ? { label: "To take back", variant: "danger" } : { label: "Taken back", variant: "neutral" };
  return STATUS[r.status];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function addTo(t: CurrencyTotals, currency: string, n: number) {
  const c = currency as keyof CurrencyTotals;
  t[c] = r2((t[c] ?? 0) + n);
}

function pendingTotals(rows: Row[]): CurrencyTotals {
  const t: CurrencyTotals = {};
  for (const r of rows) if (r.status === "pending") addTo(t, r.currency, r.amount);
  return t;
}

const hasAny = (t: CurrencyTotals) => Object.values(t).some((n) => (n ?? 0) > 0);

function StandLabel({ r }: { r: Row }) {
  return (
    <>
      <div className="font-medium">
        {r.development} · Stand {r.standNumber}
      </div>
      {r.buyerName && <div className="text-xs text-text-muted">{r.buyerName}</div>}
    </>
  );
}

/** "Stand sales" on My commission: the agent's own share of the agency's commission on stand sales. */
export function MyStandCommissions() {
  const data = useQuery(api.dev.crm.listAgentCommissions, { mine: true });
  if (!data || data.rows.length === 0) return null;
  const rows = data.rows as Row[];
  const pending = pendingTotals(rows);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-h3">Stand sales</h2>
          <p className="text-sm text-text-muted">Your share of the agency&apos;s commission on SyncDev stand sales, as buyers pay.</p>
        </div>
        <p className="text-sm">
          <span className="text-text-muted">Still to be paid </span>
          <span className="font-semibold">{hasAny(pending) ? formatTotals(pending) : "Nothing"}</span>
        </p>
      </div>

      <div className="hidden md:block">
        <Table>
          <thead>
            <tr>
              <TableHead>Date</TableHead>
              <TableHead>Stand and buyer</TableHead>
              <TableHead className="text-right">Agency commission</TableHead>
              <TableHead className="text-right">Your split</TableHead>
              <TableHead className="text-right">Your share</TableHead>
              <TableHead>Status</TableHead>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <TableRow key={r._id}>
                <TableCell className="whitespace-nowrap">{dateLabel(r.date)}</TableCell>
                <TableCell>
                  <StandLabel r={r} />
                </TableCell>
                <TableCell className="text-right whitespace-nowrap">{money(r.agencyCommission, r.currency)}</TableCell>
                <TableCell className="text-right">{r.agentPct}%</TableCell>
                <TableCell className="text-right whitespace-nowrap font-medium">{money(r.amount, r.currency)}</TableCell>
                <TableCell>
                  <Badge variant={statusOf(r).variant}>{statusOf(r).label}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </tbody>
        </Table>
      </div>

      <div className="space-y-3 md:hidden">
        {rows.map((r) => (
          <div key={r._id} className="rounded-[20px] border border-border bg-card-bg shadow-[var(--shadow-card)] p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <StandLabel r={r} />
                <p className="text-xs text-text-muted">
                  {dateLabel(r.date)} · {r.takesBack ? `receipt ${r.reference}` : `${r.agentPct}% of ${money(r.agencyCommission, r.currency)}`}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="font-semibold">{money(r.amount, r.currency)}</p>
                <Badge variant={statusOf(r).variant}>{statusOf(r).label}</Badge>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** "Owed to agents on stand sales" on SyncFinance's commissions page: by agent, tick and mark paid (managers). */
export function AgentStandCommissions() {
  const data = useQuery(api.dev.crm.listAgentCommissions, {});
  const markPaid = useMutation(api.dev.crm.markAgentCommissionsPaid);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [showPaid, setShowPaid] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [date, setDate] = React.useState(() => new Date().toLocaleDateString("en-CA"));
  const [method, setMethod] = React.useState<"bank_transfer" | "cash" | "mobile_money" | "other">("bank_transfer");
  const [reference, setReference] = React.useState("");

  const rows = React.useMemo(() => ((data?.canManage ? data.rows : []) as Row[]), [data]);

  const groups = React.useMemo(() => {
    const by = new Map<string, Row[]>();
    for (const r of rows) {
      if (!showPaid && r.status !== "pending") continue;
      by.set(r.agentName, [...(by.get(r.agentName) ?? []), r]);
    }
    return Array.from(by.entries())
      .map(([agent, list]) => ({ agent, rows: list, pending: pendingTotals(list) }))
      .sort((a, b) => a.agent.localeCompare(b.agent));
  }, [rows, showPaid]);

  if (!data || !data.canManage || rows.length === 0) return null;
  const canPay = data.canPay;

  const allPending = pendingTotals(rows);
  const pendingIds = (list: Row[]) => list.filter((r) => r.status === "pending").map((r) => r._id as string);
  const selectedTotals: CurrencyTotals = {};
  for (const r of rows) if (selected.has(r._id)) addTo(selectedTotals, r.currency, r.amount);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAgent = (list: Row[]) => {
    const ids = pendingIds(list);
    const all = ids.length > 0 && ids.every((id) => selected.has(id));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (all) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const submit = async () => {
    const ids = rows.filter((r) => selected.has(r._id) && r.status === "pending").map((r) => r._id);
    if (!ids.length) return;
    setBusy(true);
    try {
      const res = await markPaid(data?.financeOn ? { ids, date, method, reference: reference.trim() || undefined } : { ids });
      animatedToast.success("Marked as paid", {
        description: res.payments.length
          ? `Recorded in SyncFinance as ${res.payments.join(", ")} (${formatTotals(selectedTotals)}).`
          : `${res.paid} stand commission ${res.paid === 1 ? "row" : "rows"} to agents (${formatTotals(selectedTotals)}).`,
      });
      setReference("");
      setSelected(new Set());
    } catch (e) {
      animatedToast.error("Could not mark as paid", { description: getErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-h3">Owed to agents on stand sales</h2>
          <p className="text-sm text-text-muted">
            Each agent&apos;s share of the agency&apos;s commission on SyncDev stand sales, earned as buyers pay. Still to pay{" "}
            <span className="font-medium text-text">{hasAny(allPending) ? formatTotals(allPending) : "nothing"}</span>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4" checked={showPaid} onChange={(e) => setShowPaid(e.target.checked)} />
            Show paid and reversed
          </label>
          {canPay && (
            <Button onClick={submit} disabled={busy || selected.size === 0}>
              {busy ? "Saving..." : selected.size > 0 ? `Mark paid (${formatTotals(selectedTotals)})` : "Mark paid"}
            </Button>
          )}
        </div>
      </div>
      {canPay && data.financeOn && selected.size > 0 && (
        <div className="flex flex-wrap items-end gap-3 rounded-[12px] border border-border p-3 text-sm">
          <label className="space-y-1">
            <span className="block text-text-muted">Paid on</span>
            <input type="date" className="h-9 rounded-md border border-border bg-transparent px-2" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="space-y-1">
            <span className="block text-text-muted">Paid by</span>
            <select className="h-9 rounded-md border border-border bg-transparent px-2" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
              <option value="bank_transfer">Bank transfer</option>
              <option value="cash">Cash</option>
              <option value="mobile_money">Mobile money</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="min-w-[160px] flex-1 space-y-1">
            <span className="block text-text-muted">Reference (optional)</span>
            <input className="h-9 w-full rounded-md border border-border bg-transparent px-2" value={reference} onChange={(e) => setReference(e.target.value)} />
          </label>
          <p className="w-full text-xs text-text-muted">Each agent gets one SyncFinance payment, out of the business account (or the cash float for cash). Take-backs you tick come off it.</p>
        </div>
      )}
      {!canPay && <p className="text-xs text-text-muted">Paying agents is recorded in SyncFinance, so a director or accounts marks it paid.</p>}

      {groups.length === 0 ? (
        <p className="rounded-[20px] border border-border bg-card-bg p-4 text-sm text-text-muted shadow-[var(--shadow-card)]">
          Nothing is owed to agents on stand sales.
        </p>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => {
            const ids = pendingIds(g.rows);
            const allTicked = ids.length > 0 && ids.every((id) => selected.has(id));
            return (
              <div key={g.agent} className="rounded-[20px] border border-border bg-card-bg shadow-[var(--shadow-card)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 font-semibold">
                    {canPay && ids.length > 0 && (
                      <input
                        type="checkbox"
                        className="h-4 w-4"
                        checked={allTicked}
                        onChange={() => toggleAgent(g.rows)}
                        aria-label={`Tick all of ${g.agent}'s stand commission`}
                      />
                    )}
                    {g.agent}
                  </label>
                  <span className="text-sm">
                    <span className="text-text-muted">Owed </span>
                    <span className="font-medium">{hasAny(g.pending) ? formatTotals(g.pending) : "nothing"}</span>
                  </span>
                </div>
                <div className="mt-3 divide-y divide-border rounded-[10px] border border-border">
                  {g.rows.map((r) => (
                    <div key={r._id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                      <label className="flex min-w-0 items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-1 h-4 w-4"
                          disabled={!canPay || r.status !== "pending"}
                          checked={selected.has(r._id)}
                          onChange={() => toggle(r._id)}
                          aria-label={`Tick ${r.development} stand ${r.standNumber}`}
                        />
                        <span className="min-w-0">
                          <Link href={`/app/dev/buyers/${r.saleId}`} className="font-medium hover:underline">
                            {r.development} · Stand {r.standNumber}
                          </Link>
                          <span className="block text-xs text-text-muted">
                            {dateLabel(r.date)}
                            {r.buyerName ? ` · ${r.buyerName}` : ""} · {r.takesBack ? `receipt ${r.reference}` : `${r.agentPct}% of ${money(r.agencyCommission, r.currency)}`}
                            {r.payoutNumber ? ` · Finance ${r.payoutNumber}` : ""}
                          </span>
                        </span>
                      </label>
                      <div className="flex items-center gap-3">
                        <span className="font-medium">{money(r.amount, r.currency)}</span>
                        <Badge variant={statusOf(r).variant}>{statusOf(r).label}</Badge>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
