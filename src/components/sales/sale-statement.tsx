"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { Ban, Download, FileText, Mail, Receipt, RotateCcw, Undo2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableCell, TableHead, TableRow } from "@/components/ui/table";
import { ListSkeleton } from "@/components/ui/list-skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { Facts, Section, StatTile, StayPageHeader } from "@/components/stay/page-header";
import { useFinancePdf } from "@/components/finance/use-pdf";
import { PLAN_STATUS_LABELS, dateLabel, methodLabel, money, type FinCurrency } from "@/lib/finance/format";
import { CancelSaleModal, ReverseInterestModal, ReversePaymentModal, StandMoneyModal } from "./modals";
import { ModuleHint, useSalesFinance } from "./shared";

const STATUS_VARIANT: Record<string, "success" | "warning" | "info" | "danger"> = {
  paid: "success",
  part_paid: "warning",
  due: "info",
  overdue: "danger",
};

/**
 * A buyer's statement: plan, payments and refunds. Shared by SyncFinance
 * (Instalments) and SyncDev (Buyers). The caller makes sure the user may use
 * sales before this renders; the role comes from the statement itself.
 */
export function SaleStatement({ saleId, basePath, backLabel, module }: { saleId: Id<"finStands">; basePath: string; backLabel: string; module: "finance" | "dev" }) {
  const d = useQuery(api.dev.sales.getStandStatement, { standId: saleId });
  const { canOpenFinance, accountsFor, loading } = useSalesFinance(d?.role.financeOn);
  const emailStatement = useMutation(api.dev.sales.emailStandStatement);
  const pdf = useFinancePdf();
  const [moneyMode, setMoneyMode] = React.useState<"receive" | "refund" | null>(null);
  const [cancelling, setCancelling] = React.useState(false);
  const [reversing, setReversing] = React.useState<{ _id: string; number: string; amount: number; date: string } | null>(null);
  const [emailing, setEmailing] = React.useState(false);
  const [takingOff, setTakingOff] = React.useState<PlanRowView | null>(null);

  if (d === undefined || (d && loading)) return <ListSkeleton />;
  if (!d) {
    return <EmptyState icon={FileText} title="Buyer not found" description="The sale may have been removed, or the link is wrong." />;
  }

  const c: FinCurrency = d.stand.currency;
  const { canManage, canReverse, financeOn } = d.role;
  const refundable = d.refundable;
  const title = `Stand ${d.stand.standNumber}, ${d.development.name}`;

  const sendStatement = async () => {
    setEmailing(true);
    try {
      await emailStatement({ standId: saleId });
      animatedToast.success("Statement emailed", { description: `To ${d.buyer.name}` });
    } catch (e) {
      animatedToast.error("Could not email the statement", { description: getErrorMessage(e) });
    } finally {
      setEmailing(false);
    }
  };

  const download = () =>
    pdf(() => ({
      agency: d.agency,
      title: "Statement",
      number: `Stand ${d.stand.standNumber}`,
      date: dateLabel(d.today),
      party: { label: "Buyer", name: d.buyer.name, lines: [d.buyer.phone, d.buyer.email].filter(Boolean) },
      facts: [
        ["Development", d.development.name],
        ["Stand", d.stand.standNumber],
        ...(d.plan ? ([["Plan", d.plan.name]] as Array<[string, string]>) : []),
        ...(d.agentName ? ([["Agent", d.agentName]] as Array<[string, string]>) : []),
        ["Price", money(d.stand.price, c)],
        ["Deposit", money(d.stand.deposit, c)],
        ...(d.planInterest > 0 ? ([["Plan interest", money(d.planInterest, c)]] as Array<[string, string]>) : []),
        ...(d.fees > 0 ? ([["Fees", money(d.fees, c)]] as Array<[string, string]>) : []),
        ...(d.interest > 0 ? ([["Interest charged", money(d.interest, c)]] as Array<[string, string]>) : []),
        ...(d.nextDueDate ? ([["Next payment", `${money(d.nextDueAmount ?? 0, c)} on ${dateLabel(d.nextDueDate)}`]] as Array<[string, string]>) : []),
      ],
      tables: [
        {
          title: "Payment plan",
          head: ["Due", "Item", "Amount", "Paid", "Status"],
          body: d.rows.map((r) => [
            dateLabel(r.dueDate),
            r.interest ? `${r.label} (capital ${money(r.amount - r.interest, c)}, interest ${money(r.interest, c)})` : r.kind === "fee" ? `${r.label} (fee)` : r.label,
            money(r.amount, c),
            money(r.paid, c),
            PLAN_STATUS_LABELS[r.status] ?? r.status,
          ]),
          alignRight: [2, 3],
        },
        {
          title: "Payments received",
          head: ["Date", "Receipt", "Method", "Reference", "Amount"],
          body: [
            ...(d.stand.openingPaid > 0 ? [["", "Paid before go-live", "", "", money(d.stand.openingPaid, c)]] : []),
            ...d.payments.map((p) => [dateLabel(p.date), p.number, methodLabel(p.method), p.reference, money(p.amount, c)]),
            ...d.refunds.map((p) => [dateLabel(p.date), p.number, "Refund", "", `-${money(p.amount, c)}`]),
          ],
          alignRight: [4],
        },
      ],
      totals: [
        ["Paid to date", money(d.paidToDate, c)],
        ["Overdue", money(d.overdue, c)],
        ["Balance", money(d.balance, c)],
      ],
      stamp: d.stand.status === "cancelled" ? "CANCELLED" : undefined,
      fileName: `Statement stand ${d.stand.standNumber} ${d.buyer.name}`,
    }));

  const reverseCell = (p: (typeof d.payments)[number]) => {
    if (p.reversed || p.isReversal || p.amount <= 0) return null;
    if (p.source === "dev") {
      return canReverse ? (
        <Button variant="ghost" size="sm" className="gap-1" onClick={() => setReversing(p)}>
          <RotateCcw className="h-3.5 w-3.5" />
          Reverse
        </Button>
      ) : null;
    }
    return canOpenFinance ? (
      <Link href="/app/finance/money" className="text-xs text-primary-ink hover:underline">
        Reverse in SyncFinance
      </Link>
    ) : (
      <span className="text-xs text-text-muted">Reverse in SyncFinance</span>
    );
  };
  const showReverseColumn = d.payments.some((p) => reverseCell(p) !== null);

  return (
    <div className="space-y-6">
      <StayPageHeader
        back={{ href: basePath, label: backLabel }}
        title={d.buyer.name}
        description={title}
        actions={
          <>
            {canManage && d.stand.status === "active" && (
              <Button className="gap-2" onClick={() => setMoneyMode("receive")}>
                <Receipt className="h-4 w-4" />
                Receive payment
              </Button>
            )}
            {canManage && d.stand.status === "cancelled" && refundable > 0 && (
              <Button variant="secondary" className="gap-2" onClick={() => setMoneyMode("refund")}>
                <Undo2 className="h-4 w-4" />
                Refund buyer
              </Button>
            )}
            <Button variant="secondary" className="gap-2" onClick={sendStatement} disabled={!d.buyer.email || emailing}>
              <Mail className="h-4 w-4" />
              {emailing ? "Sending..." : "Email statement"}
            </Button>
            <Button variant="secondary" className="gap-2" onClick={download}>
              <Download className="h-4 w-4" />
              Download PDF
            </Button>
            {canManage && d.stand.status !== "cancelled" && (
              <Button variant="ghost" className="gap-2" onClick={() => setCancelling(true)}>
                <Ban className="h-4 w-4" />
                Cancel sale
              </Button>
            )}
          </>
        }
      />

      {d.stand.status === "cancelled" && <Badge variant="neutral">This sale is cancelled</Badge>}
      {!d.buyer.email && <p className="text-sm text-text-muted">The buyer has no email address, so statements cannot be emailed.</p>}
      {financeOn && module === "dev" && (
        <ModuleHint>
          {d.development.moneyHeldBy === "agency_trust" ? "Payments go to the trust ledger in SyncFinance, held for the developer." : "Payments are recorded in SyncFinance."}
        </ModuleHint>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Paid to date" value={money(d.paidToDate, c)} tone="good" />
        <StatTile label="Balance" value={money(d.balance, c)} />
        <StatTile label="Overdue" value={money(d.overdue, c)} tone={d.overdue > 0 ? "danger" : "default"} />
        <StatTile label="Next due" value={d.nextDueDate ? money(d.nextDueAmount ?? 0, c) : "-"} hint={d.nextDueDate ? dateLabel(d.nextDueDate) : undefined} />
      </div>

      <Section title="Details">
        <Facts
          items={[
            { label: "Buyer", value: d.buyer.name },
            { label: "Phone", value: d.buyer.phone },
            { label: "Email", value: d.buyer.email },
            { label: "Development", value: d.development.name },
            { label: "Developer", value: d.development.developerName },
            { label: "Stand", value: d.stand.standNumber },
            { label: "Plan", value: d.plan ? d.plan.name : "No saved plan" },
            { label: "Agent", value: d.agentName },
            { label: "Price", value: money(d.stand.price, c) },
            { label: "Deposit", value: money(d.stand.deposit, c) },
            ...(d.planInterest > 0 ? [{ label: "Plan interest", value: money(d.planInterest, c) }] : []),
            ...(d.fees > 0 ? [{ label: "Fees", value: money(d.fees, c) }] : []),
            { label: "Late-payment interest", value: d.interest > 0 ? money(d.interest, c) : `None${d.development.interestPctPerMonth ? ` (${d.development.interestPctPerMonth}% a month on overdue)` : ""}` },
            { label: "Money held by", value: d.development.moneyHeldBy === "developer" ? "The developer" : "Us, in trust, for the developer" },
          ]}
        />
      </Section>

      <Section title="Payment plan">
        <PlanTable rows={d.rows} currency={c} onTakeOff={canManage && d.stand.status !== "cancelled" ? setTakingOff : undefined} />
      </Section>

      {d.milestones.length > 0 && (
        <Section title="Milestones">
          <ul className="space-y-2">
            {d.milestones.map((m) => (
              <li key={`${m.label}-${m.pct}`} className="flex items-center justify-between gap-3 text-sm">
                <span>
                  {m.label} <span className="text-text-muted">at {m.pct}% paid</span>
                </span>
                <Badge variant={m.reached ? "success" : "neutral"}>{m.reached ? "Reached" : "Not reached"}</Badge>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {d.interestReversals.length > 0 && (
        <Section title="Interest taken off">
          <ul className="space-y-2 text-sm">
            {d.interestReversals.map((r) => (
              <li key={`${r.at}-${r.label}`} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <div className="min-w-0">
                  <p>{r.label}</p>
                  <p className="text-xs text-text-muted">
                    Taken off on {dateLabel(new Date(r.at).toISOString().slice(0, 10))}: {r.reason}
                  </p>
                </div>
                <span className="whitespace-nowrap text-text-muted line-through">{money(r.amount, c)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Payments received">
        {d.payments.length === 0 && d.refunds.length === 0 && d.stand.openingPaid <= 0 ? (
          <p className="text-sm text-text-muted">No payments yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <thead>
                <tr>
                  <TableHead>Date</TableHead>
                  <TableHead>Receipt</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead>Reference</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  {showReverseColumn && <TableHead />}
                </tr>
              </thead>
              <tbody>
                {d.stand.openingPaid > 0 && (
                  <TableRow>
                    <TableCell>-</TableCell>
                    <TableCell colSpan={3} className="text-text-muted">
                      Paid before go-live
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">{money(d.stand.openingPaid, c)}</TableCell>
                    {showReverseColumn && <TableCell />}
                  </TableRow>
                )}
                {d.payments.map((p) => (
                  <TableRow key={p._id} className={p.reversed ? "opacity-60" : ""}>
                    <TableCell className="whitespace-nowrap">{dateLabel(p.date)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {p.number || "-"}
                      {p.reversed && (
                        <Badge variant="danger" className="ml-2">
                          Reversed
                        </Badge>
                      )}
                      {p.isReversal && (
                        <Badge variant="neutral" className="ml-2">
                          Reversal
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>{p.method ? methodLabel(p.method) : "-"}</TableCell>
                    <TableCell className="text-sm text-text-muted">{p.reference || "-"}</TableCell>
                    <TableCell className="text-right whitespace-nowrap font-medium">{money(p.amount, c)}</TableCell>
                    {showReverseColumn && <TableCell className="text-right whitespace-nowrap">{reverseCell(p)}</TableCell>}
                  </TableRow>
                ))}
                {d.refunds.map((p) => (
                  <TableRow key={p._id}>
                    <TableCell className="whitespace-nowrap">{dateLabel(p.date)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {p.number || "-"}
                      <Badge variant="warning" className="ml-2">
                        Refund
                      </Badge>
                    </TableCell>
                    <TableCell>-</TableCell>
                    <TableCell className="text-sm text-text-muted">Paid back to the buyer</TableCell>
                    <TableCell className="text-right whitespace-nowrap font-medium">-{money(p.amount, c)}</TableCell>
                    {showReverseColumn && <TableCell />}
                  </TableRow>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Section>

      {moneyMode && (
        <StandMoneyModal
          mode={moneyMode}
          sale={{ _id: saleId, standNumber: d.stand.standNumber, development: d.development.name, currency: c, buyerName: d.buyer.name, buyerEmail: d.buyer.email, balance: d.balance, overdue: d.overdue }}
          defaultAmount={moneyMode === "receive" ? (d.overdue > 0 ? d.overdue : d.nextDueAmount ?? 0) : refundable}
          today={d.today}
          accounts={accountsFor(c)}
          onClose={() => setMoneyMode(null)}
        />
      )}
      {cancelling && (
        <CancelSaleModal
          sale={{ _id: saleId, standNumber: d.stand.standNumber, buyerName: d.buyer.name, paidToDate: d.paidToDate, price: d.stand.price, currency: c }}
          onClose={() => setCancelling(false)}
        />
      )}
      {reversing && <ReversePaymentModal payment={reversing} currency={c} onClose={() => setReversing(null)} />}
      {takingOff && <ReverseInterestModal standId={saleId} row={takingOff} currency={c} onClose={() => setTakingOff(null)} />}
    </div>
  );
}

type PlanRowView = { dueDate: string; label: string; amount: number; paid: number; status: string; kind?: string; interest?: number };

/** The row's name, with what kind of row it is when that is not a plan instalment. */
function RowLabel({ r }: { r: PlanRowView }) {
  return (
    <>
      {r.label}
      {r.kind === "fee" && (
        <Badge variant="neutral" className="ml-2">
          Fee
        </Badge>
      )}
      {r.kind === "interest" && (
        <Badge variant="warning" className="ml-2">
          Late interest
        </Badge>
      )}
    </>
  );
}

function PlanTable({ rows, currency, onTakeOff }: { rows: PlanRowView[]; currency: FinCurrency; onTakeOff?: (r: PlanRowView) => void }) {
  if (!rows.length) return <p className="text-sm text-text-muted">No plan rows.</p>;
  const split = (r: PlanRowView) =>
    r.interest ? `Capital ${money(r.amount - r.interest, currency)} + interest ${money(r.interest, currency)}` : null;
  const takeOff = (r: PlanRowView) =>
    onTakeOff && r.kind === "interest" ? (
      <Button variant="ghost" size="sm" className="gap-1" onClick={() => onTakeOff(r)}>
        <Undo2 className="h-3.5 w-3.5" />
        Take off
      </Button>
    ) : null;
  const anyAction = rows.some((r) => takeOff(r) !== null);
  return (
    <>
      <div className="hidden md:block">
        <Table>
          <thead>
            <tr>
              <TableHead>Due</TableHead>
              <TableHead>Item</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead className="text-right">Paid</TableHead>
              <TableHead>Status</TableHead>
              {anyAction && <TableHead />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <TableRow key={i}>
                <TableCell className="whitespace-nowrap">{dateLabel(r.dueDate)}</TableCell>
                <TableCell>
                  <RowLabel r={r} />
                </TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  {money(r.amount, currency)}
                  {split(r) && <div className="text-xs text-text-muted">{split(r)}</div>}
                </TableCell>
                <TableCell className="text-right whitespace-nowrap">{money(r.paid, currency)}</TableCell>
                <TableCell>
                  <Badge variant={STATUS_VARIANT[r.status] ?? "info"}>{PLAN_STATUS_LABELS[r.status] ?? r.status}</Badge>
                </TableCell>
                {anyAction && <TableCell className="text-right whitespace-nowrap">{takeOff(r)}</TableCell>}
              </TableRow>
            ))}
          </tbody>
        </Table>
      </div>
      <div className="space-y-2 md:hidden">
        {rows.map((r, i) => (
          <div key={i} className="rounded-[10px] border border-border p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium">
                  <RowLabel r={r} />
                </p>
                <p className="text-xs text-text-muted">
                  {dateLabel(r.dueDate)} · paid {money(r.paid, currency)}
                </p>
                {split(r) && <p className="text-xs text-text-muted">{split(r)}</p>}
              </div>
              <div className="text-right">
                <p>{money(r.amount, currency)}</p>
                <Badge variant={STATUS_VARIANT[r.status] ?? "info"}>{PLAN_STATUS_LABELS[r.status] ?? r.status}</Badge>
              </div>
            </div>
            {takeOff(r) && <div className="mt-2 flex justify-end">{takeOff(r)}</div>}
          </div>
        ))}
      </div>
    </>
  );
}
