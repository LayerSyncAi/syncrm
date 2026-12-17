"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { dateLabel, money } from "@/lib/finance/format";

/**
 * Sales on other terms waiting for approval (Sync Dev 1.2). Managers approve
 * or decline each; an agent sees their own requests and can withdraw one.
 * Renders nothing when there is nothing to show.
 */
const STATUS: Record<string, { label: string; variant: "warning" | "success" | "danger" | "neutral" }> = {
  pending: { label: "Waiting", variant: "warning" },
  approved: { label: "Approved", variant: "success" },
  declined: { label: "Declined", variant: "danger" },
  withdrawn: { label: "Withdrawn", variant: "neutral" },
  closed: { label: "No longer needed", variant: "neutral" },
};

export function SaleApprovals() {
  const data = useQuery(api.dev.inventory.saleRequests, {});
  const approve = useMutation(api.dev.inventory.approveSaleRequest);
  const decline = useMutation(api.dev.inventory.declineSaleRequest);
  const withdraw = useMutation(api.dev.inventory.withdrawSaleRequest);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [notes, setNotes] = React.useState<Record<string, string>>({});

  if (!data || data.rows.length === 0) return null;

  const act = async (id: Id<"devSaleRequests">, fn: () => Promise<unknown>, done: string) => {
    setBusy(id);
    try {
      await fn();
      animatedToast.success(done);
    } catch (e) {
      animatedToast.error("That did not work", { description: getErrorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section id="approvals" className="space-y-3">
      <div>
        <h2 className="text-h3">{data.canManage ? "Sales waiting for approval" : "Your sales on other terms"}</h2>
        <p className="text-sm text-text-muted">
          {data.canManage
            ? "An agent asked to sell on numbers other than the plan's. Approving makes the sale exactly as asked; declining keeps the stand held for the buyer on the plan's terms."
            : "A sales manager approves these. The stand is held for your buyer meanwhile."}
        </p>
      </div>
      <div className="space-y-3">
        {data.rows.map((r) => {
          const st = STATUS[r.status] ?? STATUS.closed;
          const pending = r.status === "pending";
          return (
            <div key={r._id} className="rounded-[20px] border border-border bg-card-bg p-4 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link href={`/app/dev/developments/${r.developmentId}?stand=${r.standId}`} className="font-medium hover:underline">
                    {r.development} · Stand {r.standNumber}
                  </Link>
                  <p className="text-sm text-text-muted">
                    {r.buyerName} · asked by {r.agentName} on {dateLabel(new Date(r.createdAt).toLocaleDateString("en-CA"))}
                  </p>
                </div>
                <Badge variant={st.variant}>{st.label}</Badge>
              </div>
              <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm">
                {r.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <p className="mt-2 text-sm">
                <span className="text-text-muted">Sale price </span>
                <span className="font-medium">{money(r.requestedPrice, r.currency)}</span>
                {r.requestedPrice !== r.standardPrice && <span className="text-text-muted"> (plan price {money(r.standardPrice, r.currency)})</span>}
              </p>
              {r.rows && (
                <div className="mt-2 max-h-40 overflow-y-auto rounded-[10px] border border-border text-sm">
                  {r.rows.map((row, i) => (
                    <div key={i} className="flex justify-between gap-3 px-3 py-1">
                      <span>
                        {row.label} · {dateLabel(row.dueDate)}
                      </span>
                      <span className="font-medium">{money(row.amount, r.currency)}</span>
                    </div>
                  ))}
                </div>
              )}
              {r.note && <p className="mt-2 text-sm text-text-muted">&ldquo;{r.note}&rdquo;</p>}
              {!pending && r.decisionNote && (
                <p className="mt-2 text-sm text-text-muted">
                  {r.decidedBy ? `${r.decidedBy}: ` : ""}
                  {r.decisionNote}
                </p>
              )}
              {pending && data.canManage && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Input
                    className="min-w-[200px] flex-1"
                    placeholder="Note to the agent (optional)"
                    value={notes[r._id] ?? ""}
                    onChange={(e) => setNotes({ ...notes, [r._id]: e.target.value })}
                  />
                  <Button variant="secondary" disabled={busy === r._id} onClick={() => act(r._id, () => decline({ requestId: r._id, note: notes[r._id] || undefined }), "Declined. The agent has been told.")}>
                    Decline
                  </Button>
                  <Button disabled={busy === r._id} onClick={() => act(r._id, () => approve({ requestId: r._id, note: notes[r._id] || undefined }), `Stand ${r.standNumber} sold to ${r.buyerName}`)}>
                    {busy === r._id ? "Saving..." : "Approve and sell"}
                  </Button>
                </div>
              )}
              {pending && !data.canManage && r.mine && (
                <div className="mt-3">
                  <Button variant="ghost" size="sm" disabled={busy === r._id} onClick={() => act(r._id, () => withdraw({ requestId: r._id }), "Request withdrawn. The stand is still held for your buyer.")}>
                    Withdraw
                  </Button>
                </div>
              )}
              {r.status === "approved" && r.saleId && (
                <div className="mt-3">
                  <Link href={`/app/dev/buyers/${r.saleId}`} className="text-sm font-medium text-primary-ink hover:underline">
                    Open buyer account
                  </Link>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
